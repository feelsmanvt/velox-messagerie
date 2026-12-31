//! Passerelle temps réel (WebSocket) et distribution des événements / notifications.
//!
//! Protocole : voir `shared/protocol/gateway.md`.
//! Client → serveur : `{ "op": "IDENTIFY" | "PING" | "TYPING" | "PRESENCE" | "VOICE_JOIN" | ..., "d": {...} }`
//! Serveur → client : `{ "t": "READY" | "MESSAGE_CREATE" | ..., "d": {...} }`

use std::{
    sync::{
        atomic::{AtomicU64, AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, State,
    },
    response::Response,
    routing::{get, post},
    Json, Router,
};
use dashmap::DashMap;
use futures::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::{mpsc, watch};
use uuid::Uuid;

use crate::{
    auth::{self, AuthUser},
    error::ApiResult,
    state::AppState,
    users, voice,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/ws", get(ws_handler))
        .route("/me/notifications", get(list_notifications).post(mark_read))
        .route("/me/notifications/{id}/decline", post(decline))
}

// ------------------------------------------------------------------ Hub

enum Outgoing {
    Text(String),
    Close,
}

/// File d'envoi bornée d'une connexion : un client qui lit trop lentement est coupé au lieu de
/// faire grossir la mémoire du serveur.
#[derive(Clone)]
struct Out {
    tx: mpsc::Sender<Outgoing>,
    /// Octets en attente d'envoi.
    queued: Arc<AtomicUsize>,
    kill: Arc<watch::Sender<bool>>,
}

const MAX_QUEUED_EVENTS: usize = 2048;
const MAX_QUEUED_BYTES: usize = 32 * 1024 * 1024;
/// Connexions simultanées par compte (appareils, onglets, services d'arrière-plan).
const MAX_CONNS: usize = 20;

impl Out {
    fn push(&self, text: String) {
        let n = text.len();
        if self.queued.fetch_add(n, Ordering::Relaxed) + n > MAX_QUEUED_BYTES || self.tx.try_send(Outgoing::Text(text)).is_err() {
            self.kill.send_replace(true);
        }
    }
    fn close(&self) {
        if self.tx.try_send(Outgoing::Close).is_err() {
            self.kill.send_replace(true);
        }
    }
}

struct Conn {
    id: u64,
    session_id: Uuid,
    out: Out,
    /// Connexion d'arrière-plan (service Android) : n'influe pas sur la présence et ne reçoit
    /// que les événements utiles aux notifications.
    background: bool,
    /** Service Android 0.1.10+ : reçoit aussi les messages de serveur et les filtre selon les réglages. */
    server_messages: bool,
}

/// Événements transmis aux connexions d'arrière-plan.
fn background_wants(user_id: i64, ev: &Value, server_messages: bool) -> bool {
    match ev["t"].as_str().unwrap_or("") {
        "NOTIFICATION" | "CALL_RING" | "CALL_DECLINED" | "SETTINGS_UPDATE" | "INVALID_SESSION" => true,
        // Messages privés ; messages de serveur seulement pour les services qui les filtrent
        // (réglage « Tous les messages ») ; les mentions arrivent via NOTIFICATION.
        "MESSAGE_CREATE" => {
            (server_messages || ev["d"]["server_id"].is_null()) && ev["d"]["author_id"].as_i64() != Some(user_id)
        }
        "PRESENCE_UPDATE" => ev["d"]["user_id"].as_i64() == Some(user_id),
        _ => false,
    }
}

#[derive(Default)]
pub struct Hub {
    conns: DashMap<i64, Vec<Conn>>,
    next_id: AtomicU64,
    /// Statut de présence affiché (online / idle / dnd) des utilisateurs connectés et visibles.
    presence: DashMap<i64, String>,
}

impl Hub {
    /// `None` si le compte a déjà trop de connexions ouvertes.
    fn register(&self, user_id: i64, session_id: Uuid, out: Out, background: bool, server_messages: bool) -> Option<u64> {
        let mut list = self.conns.entry(user_id).or_default();
        if list.len() >= MAX_CONNS {
            return None;
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        list.push(Conn { id, session_id, out, background, server_messages });
        Some(id)
    }

    /// Retire une connexion ; renvoie true s'il ne reste plus aucune connexion de premier plan.
    fn unregister(&self, user_id: i64, conn_id: u64) -> bool {
        if let Some(mut e) = self.conns.get_mut(&user_id) {
            e.retain(|c| c.id != conn_id);
        }
        self.conns.remove_if(&user_id, |_, v| v.is_empty());
        !self.is_online(user_id)
    }

    fn deliver(&self, user_id: i64, conns: &[Conn], event: &Value, text: &str) {
        let mut bg: [Option<bool>; 2] = [None, None];
        for c in conns {
            if c.background
                && !*bg[c.server_messages as usize].get_or_insert_with(|| background_wants(user_id, event, c.server_messages))
            {
                continue;
            }
            c.out.push(text.to_string());
        }
    }

    pub fn send_user(&self, user_id: i64, event: &Value) {
        if let Some(e) = self.conns.get(&user_id) {
            self.deliver(user_id, &e, event, &event.to_string());
        }
    }

    pub fn send_users(&self, users: &[i64], event: &Value) {
        let text = event.to_string();
        for u in users {
            if let Some(e) = self.conns.get(u) {
                self.deliver(*u, &e, event, &text);
            }
        }
    }

    pub fn broadcast(&self, event: &Value) {
        let text = event.to_string();
        for e in self.conns.iter() {
            self.deliver(*e.key(), &e, event, &text);
        }
    }

    /// Vrai si l'utilisateur a au moins une connexion de premier plan (application ouverte).
    pub fn has_foreground(&self, user_id: i64) -> bool {
        self.conns.get(&user_id).map(|e| e.iter().any(|c| !c.background)).unwrap_or(false)
    }

    /// Une seule connexion du compte.
    pub fn send_conn(&self, user_id: i64, conn_id: u64, event: &Value) {
        if let Some(c) = self.conns.get(&user_id).and_then(|e| e.iter().find(|c| c.id == conn_id).map(|c| c.out.clone())) {
            c.push(event.to_string());
        }
    }

    /// Zouplin est-il ouvert sur cet appareil ?
    pub fn session_open(&self, user_id: i64, session_id: Uuid) -> bool {
        self.conns.get(&user_id).is_some_and(|e| e.iter().any(|c| c.session_id == session_id && !c.background))
    }

    /// Un seul appareil du compte. Faux s'il n'est pas ouvert.
    pub fn send_session(&self, user_id: i64, session_id: Uuid, event: &Value) -> bool {
        let Some(e) = self.conns.get(&user_id) else { return false };
        let open: Vec<&Conn> = e.iter().filter(|c| c.session_id == session_id && !c.background).collect();
        open.iter().for_each(|c| c.out.push(event.to_string()));
        !open.is_empty()
    }

    pub fn disconnect_session(&self, user_id: i64, session_id: Uuid) {
        if let Some(e) = self.conns.get(&user_id) {
            for c in e.iter().filter(|c| c.session_id == session_id) {
                c.out.close();
            }
        }
    }

    pub fn disconnect_user(&self, user_id: i64) {
        if let Some(e) = self.conns.get(&user_id) {
            for c in e.iter() {
                c.out.close();
            }
        }
    }

    pub fn is_online(&self, user_id: i64) -> bool {
        self.has_foreground(user_id)
    }

    /// Présence visible par les autres (`offline` si déconnecté ou invisible).
    pub fn presence_of(&self, user_id: i64) -> String {
        self.presence.get(&user_id).map(|s| s.clone()).unwrap_or_else(|| "offline".into())
    }

    pub fn online_users(&self) -> usize {
        self.conns.iter().filter(|e| e.iter().any(|c| !c.background)).count()
    }

    pub fn connection_count(&self) -> usize {
        self.conns.iter().map(|e| e.len()).sum()
    }

    pub fn presences(&self) -> Value {
        let map: serde_json::Map<String, Value> =
            self.presence.iter().map(|e| (e.key().to_string(), Value::String(e.value().clone()))).collect();
        Value::Object(map)
    }

    /// Met à jour la présence et la diffuse si elle change. `status` = statut choisi par l'utilisateur.
    pub fn set_presence(&self, user_id: i64, status: &str) {
        let visible = if !self.is_online(user_id) || status == "invisible" || status == "offline" {
            "offline"
        } else {
            status
        };
        let prev = self.presence_of(user_id);
        if visible == "offline" {
            self.presence.remove(&user_id);
        } else {
            self.presence.insert(user_id, visible.to_string());
        }
        if prev != visible {
            self.broadcast(&json!({"t": "PRESENCE_UPDATE", "d": {"user_id": user_id, "status": visible}}));
        }
    }
}

pub fn event(t: &str, d: Value) -> Value {
    json!({ "t": t, "d": d })
}

/// Crée une notification persistante et la pousse en temps réel.
/// Crée une notification persistante, la pousse en temps réel et, si l'utilisateur n'a aucune
/// application ouverte, l'envoie en Web Push.
pub async fn notify(st: &AppState, user_id: i64, kind: &str, data: Value) {
    let row: Result<(i64,), _> =
        sqlx::query_as("INSERT INTO notifications (user_id, kind, data) VALUES ($1,$2,$3) RETURNING id")
            .bind(user_id)
            .bind(kind)
            .bind(&data)
            .fetch_one(&st.db)
            .await;
    if let Ok((id,)) = row {
        // Auteur de la notification (demande d'ami, mention, réponse…) : sa photo l'accompagne.
        let actor: Option<Value> = match actor_id(&data) {
            Some(aid) => sqlx::query_scalar(&format!("SELECT {} FROM users u WHERE u.id = $1", crate::users::MINI_USER_SQL))
                .bind(aid)
                .fetch_optional(&st.db)
                .await
                .ok()
                .flatten(),
            None => None,
        };
        st.hub.send_user(
            user_id,
            &event("NOTIFICATION", json!({"id": id, "kind": kind, "data": data, "actor": actor, "read": false, "created_at": chrono::Utc::now()})),
        );
        let mut payload = crate::push::notification_payload(kind, &data);
        if let Some(url) = actor.as_ref().and_then(|a| a["avatar_url"].as_str()) {
            payload["icon"] = json!(url);
        }
        crate::push::push_users(st, &[user_id], payload);
    }
}

/// Utilisateur à l'origine d'une notification, selon les champs de ses données.
fn actor_id(data: &Value) -> Option<i64> {
    data["from"].as_i64().or_else(|| data["author_id"].as_i64())
}

// ------------------------------------------------------------------ WebSocket

async fn ws_handler(ws: WebSocketUpgrade, State(st): State<AppState>) -> Response {
    ws.max_message_size(256 * 1024).on_upgrade(move |socket| handle_socket(st, socket))
}

#[derive(Deserialize)]
struct ClientFrame {
    op: String,
    #[serde(default)]
    d: Value,
}

async fn handle_socket(st: AppState, socket: WebSocket) {
    let (mut sink, mut stream) = socket.split();

    // 1. Identification (jeton envoyé dans la première trame, jamais dans l'URL).
    let first = tokio::time::timeout(Duration::from_secs(10), stream.next()).await;
    let ident = match first {
        Ok(Some(Ok(Message::Text(t)))) => serde_json::from_str::<ClientFrame>(&t)
            .ok()
            .filter(|f| f.op == "IDENTIFY")
            .and_then(|f| {
                f.d["token"].as_str().map(|tok| {
                    (tok.to_string(), f.d["background"].as_bool().unwrap_or(false), f.d["server_messages"].as_bool().unwrap_or(false))
                })
            }),
        _ => None,
    };
    let Some((token, background, server_messages)) = ident else {
        let _ = sink.send(Message::Close(None)).await;
        return;
    };
    let user = match auth::authenticate_token(&st, &token).await {
        Ok(u) => u,
        Err(e) => {
            let _ = sink
                .send(Message::Text(event("INVALID_SESSION", json!({"message": e.message, "code": e.code})).to_string().into()))
                .await;
            let _ = sink.send(Message::Close(None)).await;
            return;
        }
    };

    let (tx, mut rx) = mpsc::channel::<Outgoing>(MAX_QUEUED_EVENTS);
    let (kill, mut killed) = watch::channel(false);
    let mut killed_writer = killed.clone();
    let out = Out { tx, queued: Arc::new(AtomicUsize::new(0)), kill: Arc::new(kill) };
    let queued = out.queued.clone();
    let Some(conn_id) = st.hub.register(user.id, user.session_id, out.clone(), background, server_messages) else {
        let _ = sink.send(Message::Close(None)).await;
        return;
    };

    // Statut de présence choisi par l'utilisateur (les connexions d'arrière-plan n'en changent pas).
    if !background {
        let status: String = sqlx::query_scalar("SELECT status FROM users WHERE id = $1")
            .bind(user.id)
            .fetch_one(&st.db)
            .await
            .unwrap_or_else(|_| "online".into());
        st.hub.set_presence(user.id, &status);
    }

    // 2. READY (allégé pour les connexions d'arrière-plan)
    let me = users::load_me(&st, user.id).await.unwrap_or(Value::Null);
    // Bots : la liste de leurs serveurs arrive directement (id, nom) pour démarrer sans autre requête.
    let bot_servers: Option<Value> = if me["bot"].as_bool() == Some(true) {
        sqlx::query_scalar(
            "SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'owner_id', s.owner_id) ORDER BY s.id), '[]')
             FROM server_members m JOIN servers s ON s.id = m.server_id WHERE m.user_id = $1",
        )
        .bind(user.id)
        .fetch_one(&st.db)
        .await
        .ok()
    } else {
        None
    };
    let ready = if background {
        event("READY", json!({ "user": me, "session_id": user.session_id, "background": true }))
    } else {
        event(
            "READY",
            json!({
                "user": me,
                "session_id": user.session_id,
                "presences": st.hub.presences(),
                "voice_states": st.voice.snapshot_for(&st, user.id).await,
                "maintenance": st.maintenance.load(Ordering::Relaxed),
            }),
        )
    };
    let ready = match bot_servers {
        Some(list) => {
            let mut r = ready;
            r["d"]["servers"] = list;
            r
        }
        None => ready,
    };
    out.push(ready.to_string());

    // Tâche d'écriture.
    let writer = tokio::spawn(async move {
        loop {
            let msg = tokio::select! {
                m = rx.recv() => m,
                _ = killed_writer.wait_for(|k| *k) => None,
            };
            let Some(msg) = msg else { break };
            match msg {
                Outgoing::Text(t) => {
                    queued.fetch_sub(t.len(), Ordering::Relaxed);
                    // Un client qui ne lit plus est déconnecté au bout de 30 s : sa file d'attente
                    // est alors libérée au lieu de grossir sans fin.
                    match tokio::time::timeout(Duration::from_secs(30), sink.send(Message::Text(t.into()))).await {
                        Ok(Ok(())) => {}
                        _ => break,
                    }
                }
                Outgoing::Close => {
                    let _ = sink.send(Message::Close(None)).await;
                    break;
                }
            }
        }
    });

    // 3. Boucle de lecture. Débit limité : 60 trames hors vocal et 400 trames de vocal (signalisation
    // WebRTC, en rafales) par tranche de 10 s ; au-delà, déconnexion.
    let mut window_start = std::time::Instant::now();
    let mut frames_in_window: u32 = 0;
    let mut voice_in_window: u32 = 0;
    loop {
        let next = tokio::select! {
            n = tokio::time::timeout(Duration::from_secs(180), stream.next()) => n,
            // File d'envoi pleine : connexion abandonnée (le client se reconnectera).
            _ = killed.wait_for(|k| *k) => break,
        };
        let msg = match next {
            Ok(Some(Ok(m))) => m,
            _ => break, // délai dépassé, erreur ou fermeture
        };
        match msg {
            Message::Text(t) => {
                if window_start.elapsed() > Duration::from_secs(10) {
                    window_start = std::time::Instant::now();
                    frames_in_window = 0;
                    voice_in_window = 0;
                }
                let parsed = serde_json::from_str::<ClientFrame>(&t);
                let is_voice = parsed.as_ref().is_ok_and(|f| f.op.starts_with("VOICE_") || f.op.starts_with("STAGE_"));
                if is_voice {
                    voice_in_window += 1;
                } else {
                    frames_in_window += 1;
                }
                if frames_in_window > 60 || voice_in_window > 400 {
                    out.close();
                    break;
                }
                if let Ok(frame) = parsed {
                    // Une connexion d'arrière-plan ne peut que maintenir la liaison.
                    if !background || frame.op == "PING" {
                        handle_op(&st, &user, conn_id, &out, frame).await;
                    }
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
        if writer.is_finished() {
            break;
        }
    }

    writer.abort();
    let no_foreground = st.hub.unregister(user.id, conn_id);
    if !background {
        voice::leave_conn(&st, user.id, conn_id).await;
    }
    if no_foreground && !background {
        st.hub.set_presence(user.id, "offline");
        // Le vocal n'est pas quitté ici : leave_conn applique un délai de grâce.
    }
}

/// Changements de statut par compte, tous appareils confondus : 20 par minute.
fn allow_presence(user_id: i64) -> bool {
    static HITS: once_cell::sync::Lazy<DashMap<i64, (std::time::Instant, u32)>> = once_cell::sync::Lazy::new(DashMap::new);
    let minute = Duration::from_secs(60);
    if HITS.len() > 5000 {
        HITS.retain(|_, (t, _)| t.elapsed() < minute);
    }
    let mut e = HITS.entry(user_id).or_insert((std::time::Instant::now(), 0));
    if e.0.elapsed() >= minute {
        *e = (std::time::Instant::now(), 0);
    }
    e.1 += 1;
    e.1 <= 20
}

async fn handle_op(st: &AppState, user: &AuthUser, conn_id: u64, out: &Out, f: ClientFrame) {
    match f.op.as_str() {
        "PING" => {
            // Seul un nombre est renvoyé (pas de données arbitraires du client).
            out.push(event("PONG", json!({"ts": f.d["ts"].as_f64(), "server_time": chrono::Utc::now().timestamp_millis()})).to_string());
        }
        "PRESENCE" => {
            if let Some(s) = f.d["status"].as_str() {
                // Statut inchangé : ni écriture ni diffusion.
                if matches!(s, "online" | "idle" | "dnd" | "invisible") && st.hub.presence_of(user.id) != s && allow_presence(user.id) {
                    let _ = sqlx::query("UPDATE users SET status = $2 WHERE id = $1")
                        .bind(user.id)
                        .bind(s)
                        .execute(&st.db)
                        .await;
                    st.hub.set_presence(user.id, s);
                    crate::social::clock::by_hand(st, user.id).await;
                }
            }
        }
        "TYPING" => {
            if let Some(ch) = f.d["channel_id"].as_i64() {
                let _ = crate::messaging::broadcast_typing(st, user, ch).await;
            }
        }
        op if op.starts_with("VOICE_") || op.starts_with("STAGE_") || op == "CALL_DECLINE" => {
            voice::handle_op(st, user, conn_id, op, &f.d).await;
        }
        _ => {}
    }
}

// ------------------------------------------------------------------ Notifications REST

async fn list_notifications(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let rows: Option<Value> = sqlx::query_scalar(
        &format!(
            // state : où en est une demande d'ami ou une invitation (en attente, acceptée, refusée ou expirée).
            "SELECT jsonb_agg(to_jsonb(n) || jsonb_build_object('actor',
                 (SELECT {} FROM users u WHERE u.id = coalesce((n.data->>'from')::bigint, (n.data->>'author_id')::bigint)))
               || CASE n.kind
                 WHEN 'friend_request' THEN jsonb_build_object(
                    'state', coalesce((SELECT CASE r.status WHEN 'incoming' THEN 'pending' WHEN 'friend' THEN 'accepted' ELSE 'closed' END
                                       FROM relationships r WHERE r.user_id = $1 AND r.other_id = (n.data->>'from')::bigint), 'closed'),
                    'common', (SELECT count(*) FROM server_members a JOIN server_members b ON b.server_id = a.server_id
                               WHERE a.user_id = $1 AND b.user_id = (n.data->>'from')::bigint))
                 WHEN 'server_invite' THEN coalesce((SELECT jsonb_build_object(
                    'state', CASE WHEN EXISTS(SELECT 1 FROM server_members m WHERE m.server_id = i.server_id AND m.user_id = $1) THEN 'accepted'
                                  WHEN n.data ? 'declined' THEN 'declined'
                                  WHEN i.expires_at > now() AND (i.max_uses IS NULL OR i.uses < i.max_uses) THEN 'pending' ELSE 'closed' END,
                    'members', (SELECT count(*) FROM server_members m WHERE m.server_id = i.server_id))
                    FROM invites i WHERE i.code = n.data->>'code'), '{{\"state\":\"closed\"}}'::jsonb)
                 ELSE '{{}}'::jsonb END ORDER BY n.id DESC)
             FROM (SELECT id, kind, data, read, created_at FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 100) n",
            crate::users::MINI_USER_SQL
        ),
    )
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(rows.unwrap_or(json!([]))))
}

#[derive(Deserialize, Default)]
struct ReadReq {
    /// Notifications à marquer comme lues ; absent = toutes.
    ids: Option<Vec<i64>>,
}

async fn mark_read(State(st): State<AppState>, u: AuthUser, body: axum::body::Bytes) -> ApiResult<Json<Value>> {
    // Corps vide accepté : les anciennes applications n'envoient rien.
    let ids = if body.is_empty() { None } else { serde_json::from_slice::<ReadReq>(&body).map_err(|_| crate::error::AppError::bad_request("Demande invalide"))?.ids };
    sqlx::query("UPDATE notifications SET read = TRUE WHERE user_id = $1 AND NOT read AND ($2::bigint[] IS NULL OR id = ANY($2))")
        .bind(u.id)
        .bind(ids)
        .execute(&st.db)
        .await?;
    Ok(Json(json!({"ok": true})))
}

/// Refuse une invitation reçue sur un serveur (l'expéditeur n'est pas prévenu).
async fn decline(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    sqlx::query("UPDATE notifications SET read = TRUE, data = data || '{\"declined\":true}'::jsonb WHERE id = $1 AND user_id = $2 AND kind = 'server_invite'")
        .bind(id)
        .bind(u.id)
        .execute(&st.db)
        .await?;
    Ok(Json(json!({"ok": true})))
}
