//! Temps réel audio/vidéo : salons vocaux, appels privés et de groupe, caméra, partage d'écran.
//!
//! Le serveur assure la **signalisation WebRTC** (offres/réponses SDP, candidats ICE) via la
//! passerelle WebSocket. Deux modes média :
//! * `sfu` — salons vocaux de serveurs : relais média intégré (voir `sfu.rs`), adapté aux grands salons ;
//! * `mesh` — appels privés (DM / groupes) : pair-à-pair, le média n'est jamais déchiffré par le serveur.
//! Des identifiants TURN temporaires (HMAC-SHA1, « TURN REST API ») sont fournis si `TURN_SECRET` est défini.
//!
//! Contient aussi l'IA « locale » : traduction (LibreTranslate) et transcription (whisper.cpp).

pub mod absence;
pub mod activity;
mod annotate;
pub mod floor;
mod games;
pub mod meetings;

use std::time::{SystemTime, UNIX_EPOCH};

use axum::{
    extract::{Multipart, Path, State},
    routing::{get, post},
    Json, Router,
};
use dashmap::DashMap;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    notifications::event,
    servers::{self, perm},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/voice/ice", get(ice_servers))
        .route("/channels/{id}/voice", get(channel_voice))
        .route("/ai/translate", post(translate))
        .route("/ai/transcribe", post(transcribe).layer(crate::config::upload_body_limit()))
        .route("/ai/status", get(ai_status))
        .merge(activity::routes())
        .merge(absence::routes())
        .merge(meetings::routes())
        .merge(floor::routes())
}

#[derive(Clone, Serialize, Default)]
pub struct VoiceState {
    pub muted: bool,
    pub deafened: bool,
    pub video: bool,
    pub screen: bool,
    pub joined_at: u64,
    /// Salon scène : orateur (peut parler) ou auditeur, et main levée.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub stage: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub speaker: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub hand: bool,
}

#[derive(Default)]
pub struct VoiceRooms {
    rooms: DashMap<i64, DashMap<i64, VoiceState>>,
    user_room: DashMap<i64, i64>,
    /// Connexion WebSocket qui porte la présence vocale de chaque utilisateur : quand elle se
    /// ferme (onglet rechargé, réseau coupé), l'utilisateur quitte le vocal, même si une autre
    /// connexion du même compte est déjà ouverte.
    conn: DashMap<i64, u64>,
    /// Utilisateurs dont la connexion est coupée mais encore dans le délai de grâce :
    /// ils restent affichés dans l'appel, mais ne comptent plus comme « présents »
    /// (un nouvel appel les fait sonner normalement).
    offline: DashMap<i64, ()>,
    /// Message « … a commencé un appel » de chaque appel privé en cours : (id du message, auteur, début en ms).
    call_msg: DashMap<i64, (i64, i64, u64)>,
    /// Salons scène actuellement occupés.
    stage_rooms: DashMap<i64, ()>,
}

/// Salon vocal où se trouve l'utilisateur.
pub fn current_room(st: &AppState, user_id: i64) -> Option<i64> {
    st.voice.user_room.get(&user_id).map(|r| *r)
}

/// Personnes présentes dans un salon vocal.
pub fn room_members(st: &AppState, channel_id: i64) -> Vec<i64> {
    st.voice.rooms.get(&channel_id).map(|r| r.iter().map(|e| *e.key()).collect()).unwrap_or_default()
}

/// Présences vocales commencées avant `t` (millisecondes) : `(salon, personne)`.
pub fn present_since(st: &AppState, t: u64) -> Vec<(i64, i64)> {
    st.voice.rooms.iter().flat_map(|r| r.iter().filter(|e| e.joined_at <= t).map(|e| (*r.key(), *e.key())).collect::<Vec<_>>()).collect()
}

/// La personne partage-t-elle son écran ou sa caméra dans ce salon ?
fn sharing(st: &AppState, channel_id: i64, user_id: i64) -> (bool, bool) {
    st.voice.rooms.get(&channel_id).and_then(|r| r.get(&user_id).map(|s| (s.screen, s.video))).unwrap_or((false, false))
}

/// Dans une scène, seuls les orateurs parlent (vrai pour tout autre salon).
pub fn can_speak_on_stage(st: &AppState, channel_id: i64, user_id: i64) -> bool {
    if !st.voice.stage_rooms.contains_key(&channel_id) {
        return true;
    }
    st.voice.rooms.get(&channel_id).and_then(|r| r.get(&user_id).map(|s| s.speaker)).unwrap_or(false)
}

impl VoiceRooms {
    fn participants(&self, channel_id: i64) -> Vec<Value> {
        self.rooms
            .get(&channel_id)
            .map(|r| r.iter().map(|e| json!({"user_id": *e.key(), "state": e.value().clone()})).collect())
            .unwrap_or_default()
    }

    pub fn total_participants(&self) -> usize {
        self.user_room.len()
    }

    /// États vocaux visibles par un utilisateur (salons auxquels il a accès).
    pub async fn snapshot_for(&self, st: &AppState, user_id: i64) -> Value {
        let ids: Vec<i64> = self.rooms.iter().filter(|r| !r.is_empty()).map(|r| *r.key()).collect();
        let mut out = serde_json::Map::new();
        for ch in ids {
            if messaging::channel_ctx(st, user_id, ch).await.is_ok() {
                out.insert(ch.to_string(), Value::Array(self.participants(ch)));
            }
        }
        Value::Object(out)
    }
}

async fn audience(st: &AppState, channel_id: i64) -> Vec<i64> {
    let row: Option<(Option<i64>, Option<i64>)> = sqlx::query_as("SELECT server_id, parent_channel_id FROM channels WHERE id = $1")
        .bind(channel_id)
        .fetch_optional(&st.db)
        .await
        .ok()
        .flatten();
    match row {
        // Salon de serveur : seulement les membres qui voient le salon (dérogations comprises).
        Some((Some(sid), parent)) => servers::channel_audience(st, sid, Some(parent.unwrap_or(channel_id))).await.unwrap_or_default(),
        Some((None, parent)) => sqlx::query_scalar("SELECT user_id FROM channel_members WHERE channel_id = $1")
            .bind(parent.unwrap_or(channel_id))
            .fetch_all(&st.db)
            .await.unwrap_or_default(),
        None => vec![],
    }
}

async fn emit_state(st: &AppState, channel_id: i64, user_id: i64, state: Option<VoiceState>) {
    let ids = audience(st, channel_id).await;
    st.hub.send_users(
        &ids,
        &event("VOICE_STATE_UPDATE", json!({"channel_id": channel_id, "user_id": user_id, "state": state, "joined": state.is_some()})),
    );
}

/// Serveurs ICE pour un utilisateur : STUN configurés + TURN avec identifiants valables 12 h.
pub fn ice_for(st: &AppState, user_id: i64) -> Value {
    use base64::Engine;
    use hmac::{Hmac, Mac};
    let mut list = st.cfg.ice_servers.as_array().cloned().unwrap_or_default();
    if let (Some(secret), false) = (&st.cfg.turn_secret, st.cfg.turn_urls.is_empty()) {
        let expiry = chrono::Utc::now().timestamp() + 12 * 3600;
        let username = format!("{expiry}:{user_id}");
        if let Ok(mut mac) = Hmac::<sha1::Sha1>::new_from_slice(secret.as_bytes()) {
            mac.update(username.as_bytes());
            let credential = base64::engine::general_purpose::STANDARD.encode(mac.finalize().into_bytes());
            list.push(json!({ "urls": st.cfg.turn_urls, "username": username, "credential": credential }));
        }
    }
    Value::Array(list)
}

/// Revérifie l'accès de chaque personne en vocal (salons du serveur donné, ou tous) et retire celles
/// qui n'ont plus le droit d'y être : expulsion, bannissement, retrait d'un groupe, rôle ou dérogation modifiés.
pub async fn revalidate(st: &AppState, server_id: Option<i64>) {
    let entries: Vec<(i64, i64)> = st.voice.user_room.iter().map(|e| (*e.key(), *e.value())).collect();
    for (uid, ch) in entries {
        if let Some(sid) = server_id {
            let in_server: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM channels WHERE id = $1 AND server_id = $2)")
                .bind(ch)
                .bind(sid)
                .fetch_one(&st.db)
                .await
                .unwrap_or(false);
            if !in_server {
                continue;
            }
        }
        let allowed = match messaging::channel_ctx(st, uid, ch).await {
            Ok(ctx) => ctx.can(perm::CONNECT) && !matches!(ctx.server_id, Some(sid) if messaging::timed_out(st, sid, uid).await),
            Err(_) => false,
        };
        if !allowed {
            leave(st, uid).await;
            st.hub.send_user(uid, &event("VOICE_STATE_UPDATE", json!({"channel_id": ch, "user_id": uid, "state": null, "joined": false})));
            st.hub.send_user(uid, &event("VOICE_ERROR", json!({"message": "Vous n'avez plus accès à ce salon vocal"})));
        }
    }
}

pub async fn leave(st: &AppState, user_id: i64) -> Option<i64> {
    let (_, ch) = st.voice.user_room.remove(&user_id)?;
    st.voice.conn.remove(&user_id);
    st.voice.offline.remove(&user_id);
    absence::forget(user_id);
    if let Some(sfu) = st.sfu.get() {
        sfu.leave(st, ch, user_id).await;
    }
    let empty = st
        .voice
        .rooms
        .get(&ch)
        .map(|r| {
            r.remove(&user_id);
            r.is_empty()
        })
        .unwrap_or(true);
    if empty {
        st.voice.rooms.remove_if(&ch, |_, r| r.is_empty());
        st.voice.stage_rooms.remove(&ch);
        crate::features::botaudio::on_empty(st, ch);
        // Appel privé terminé : après un court délai (une reconnexion ne doit pas clore l'appel),
        // le message d'appel passe en « Appel terminé » avec sa durée.
        if st.voice.call_msg.contains_key(&ch) {
            let st2 = st.clone();
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                if st2.voice.rooms.get(&ch).is_some_and(|r| !r.is_empty()) {
                    return;
                }
                if let Some((_, (mid, by, started))) = st2.voice.call_msg.remove(&ch) {
                    end_call_message(&st2, ch, mid, by, started).await;
                }
            });
        }
    }
    activity::on_leave(st, ch, user_id);
    floor::on_leave(st, ch, user_id, empty);
    annotate::on_leave(st, ch, user_id);
    emit_state(st, ch, user_id, None).await;
    Some(ch)
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Publie dans la conversation le message « … a commencé un appel » (carte avec bouton Rejoindre).
async fn start_call_message(st: &AppState, ch: i64, by: i64) {
    if st.voice.call_msg.contains_key(&ch) {
        return;
    }
    let started = now_ms();
    match messaging::post_system_message_id(st, ch, &format!("[[call:{by}:{started}]]"), vec![]).await {
        Ok(mid) => {
            st.voice.call_msg.insert(ch, (mid, by, started));
        }
        Err(e) => tracing::warn!("message d'appel : {}", e.message),
    }
}

async fn end_call_message(st: &AppState, ch: i64, mid: i64, by: i64, started: u64) {
    let content = format!("[[call:{by}:{started}:{}]]", now_ms());
    if sqlx::query("UPDATE messages SET content = $1 WHERE id = $2").bind(&content).bind(mid).execute(&st.db).await.is_ok() {
        let ids = audience(st, ch).await;
        st.hub.send_users(&ids, &event("MESSAGE_UPDATE", json!({"id": mid, "channel_id": ch, "content": content})));
    }
}

/// Fermeture d'une connexion : quitte le vocal si c'est elle qui l'avait rejoint.
///
/// Délai de grâce : une connexion coupée (téléphone en veille, réseau mobile, onglet en
/// arrière-plan) ne fait pas raccrocher tout de suite. Le client rejoint l'appel en se
/// reconnectant ; sans retour dans le délai, il est retiré. Appel privé : 1 h, salon : 2 min.
pub async fn leave_conn(st: &AppState, user_id: i64, conn_id: u64) {
    floor::on_disconnect(st, user_id, conn_id).await;
    if st.voice.conn.get(&user_id).map(|c| *c) != Some(conn_id) {
        return;
    }
    let room = st.voice.user_room.get(&user_id).map(|r| *r);
    let private = match room {
        Some(ch) => sqlx::query_scalar::<_, String>("SELECT kind FROM channels WHERE id = $1")
            .bind(ch)
            .fetch_optional(&st.db)
            .await
            .ok()
            .flatten()
            .is_some_and(|k| k == "dm" || k == "group"),
        None => return,
    };
    // Court délai pour se reconnecter (veille, réseau mobile) ; au-delà, on quitte l'appel.
    // Rester seul dans un appel connecté, lui, n'a pas de limite de temps.
    let grace = std::time::Duration::from_secs(if private { 90 } else { 60 });
    st.voice.offline.insert(user_id, ());
    let st = st.clone();
    tokio::spawn(async move {
        tokio::time::sleep(grace).await;
        if st.voice.conn.get(&user_id).map(|c| *c) == Some(conn_id) {
            leave(&st, user_id).await;
        }
    });
}

pub async fn handle_op(st: &AppState, user: &AuthUser, conn_id: u64, op: &str, d: &Value) {
    match op {
        "VOICE_JOIN" => {
            let Some(ch) = d["channel_id"].as_i64() else { return };
            let ctx = match messaging::channel_ctx(st, user.id, ch).await {
                Ok(c) => c,
                Err(e) => {
                    st.hub.send_user(user.id, &event("VOICE_ERROR", json!({"message": e.message})));
                    return;
                }
            };
            // Salon « Créer un salon » : crée un salon vocal temporaire et y place l'utilisateur.
            let (ch, ctx) = match crate::features::tempvoice::redirect(st, user, ch, &ctx).await {
                Some(new_ch) => match messaging::channel_ctx(st, user.id, new_ch).await {
                    Ok(c) => (new_ch, c),
                    Err(_) => return,
                },
                None => (ch, ctx),
            };
            let stage = ctx.kind == "stage";
            let callable = ctx.kind == "voice" || stage || matches!(ctx.kind.as_str(), "dm" | "group");
            if !callable || !ctx.can(perm::CONNECT) {
                st.hub.send_user(user.id, &event("VOICE_ERROR", json!({"message": "Connexion vocale non autorisée"})));
                return;
            }
            if let Some(sid) = ctx.server_id {
                // Exclusion temporaire en cours ou règlement non accepté : pas de vocal.
                if let Err(e) = messaging::server_write_guard(st, sid, user.id).await {
                    st.hub.send_user(user.id, &event("VOICE_ERROR", json!({"message": e.message})));
                    return;
                }
                // Serveur fermé par le mode calme (l'équipe peut toujours entrer).
                if !ctx.can(perm::MANAGE_MESSAGES) {
                    if let Err(e) = crate::servers::calm::entry_guard(st, sid, Some(ch)).await {
                        st.hub.send_user(user.id, &event("VOICE_ERROR", json!({"message": e.message})));
                        return;
                    }
                }
            }
            if ctx.is_private() && ctx.locked_until.is_some_and(|l| l > chrono::Utc::now()) && !user.is_owner() {
                st.hub.send_user(user.id, &event("VOICE_ERROR", json!({"message": "Conversation gelée (flamme perdue)"})));
                return;
            }
            // Blocage entre les deux personnes : ni appel, ni sonnerie.
            if ctx.kind == "dm" {
                let other: Option<i64> = sqlx::query_scalar("SELECT user_id FROM channel_members WHERE channel_id = $1 AND user_id <> $2")
                    .bind(ch)
                    .bind(user.id)
                    .fetch_optional(&st.db)
                    .await
                    .ok()
                    .flatten();
                if let Some(o) = other {
                    // En cas d'erreur de lecture, on refuse.
                    if crate::users::is_blocked(st, user.id, o).await.unwrap_or(true) {
                        st.hub.send_user(user.id, &event("VOICE_ERROR", json!({"message": "Impossible d'appeler cet utilisateur"})));
                        return;
                    }
                }
            }
            // Salle d'attente : rien du salon n'est envoyé tant que la personne n'est pas acceptée.
            let inside = current_room(st, user.id) == Some(ch);
            if !inside && floor::hold(st, user, conn_id, ch, &ctx).await {
                return;
            }
            // Appel repris depuis un autre appareil ou un autre onglet : l'ancien raccroche sans bruit.
            if let Some(old) = st.voice.conn.get(&user.id).map(|c| *c).filter(|c| *c != conn_id) {
                st.hub.send_conn(user.id, old, &event("VOICE_TAKEN", json!({"channel_id": ch, "client": d["client"].as_str().filter(|c| c.len() <= 40)})));
            }
            // Retour dans le même appel après une reconnexion : on ne refait pas sonner les autres.
            let rejoin = st.voice.user_room.get(&user.id).map(|r| *r) == Some(ch);
            if rejoin {
                if st.voice.conn.get(&user.id).map(|c| *c) == Some(conn_id) {
                    return;
                }
                // Même salon depuis une autre connexion (onglet rechargé) : on repart de zéro.
                leave(st, user.id).await;
            }
            leave(st, user.id).await;
            st.voice.offline.remove(&user.id);
            // Personnes réellement présentes (connexion active) : les « fantômes » en délai de grâce ne comptent pas.
            let live_in_room: Vec<i64> = st
                .voice
                .rooms
                .get(&ch)
                .map(|r| r.iter().map(|e| *e.key()).filter(|id| *id != user.id && !st.voice.offline.contains_key(id)).collect())
                .unwrap_or_default();
            let was_empty = live_in_room.is_empty();
            // Scène : l'équipe (Gérer les salons ou les événements) arrive orateur, les autres auditeurs (micro coupé).
            let stage_mod = stage && (ctx.can(perm::MANAGE_CHANNELS) || ctx.can(perm::MANAGE_EVENTS) || user.is_owner());
            let state = VoiceState {
                joined_at: SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0),
                stage,
                speaker: stage_mod,
                muted: stage && !stage_mod,
                ..Default::default()
            };
            if stage {
                st.voice.stage_rooms.insert(ch, ());
            }
            // Salons de serveur → SFU ; appels privés → pair-à-pair (chiffrement DTLS de bout en bout).
            let mut mode = "mesh";
            if ctx.kind == "voice" || stage {
                if let Some(sfu) = st.sfu.get() {
                    match sfu.join(st, ch, user.id).await {
                        Ok(()) => mode = "sfu",
                        Err(e) => tracing::warn!("SFU : connexion impossible ({e}), repli en pair-à-pair"),
                    }
                }
                // En pair-à-pair, le serveur ne peut pas filtrer les pistes : sans Parler/Vidéo, pas de repli.
                if mode == "mesh" && (stage || !(ctx.can(perm::SPEAK) && ctx.can(perm::VIDEO))) {
                    st.hub.send_user(user.id, &event("VOICE_ERROR", json!({"message": "Salon vocal momentanément indisponible"})));
                    return;
                }
            }
            st.voice.rooms.entry(ch).or_default().insert(user.id, state.clone());
            st.voice.user_room.insert(user.id, ch);
            st.voice.conn.insert(user.id, conn_id);
            st.hub.send_user(
                user.id,
                &event(
                    "VOICE_JOINED",
                    json!({"channel_id": ch, "participants": st.voice.participants(ch), "ice_servers": ice_for(st, user.id), "mode": mode}),
                ),
            );
            emit_state(st, ch, user.id, Some(state)).await;
            crate::features::botaudio::on_join(st, ch, user.id);
            activity::on_join(st, ch, user.id);
            meetings::on_join(st, ch, user.id);
            floor::on_join(st, ch, user.id).await;
            if let Some(sid) = ctx.server_id {
                crate::bots::automations::fire(st, sid, crate::bots::automations::Happened { kind: "voice", user_id: user.id, channel_id: Some(ch), ..Default::default() });
            }
            annotate::on_join(st, ch, user.id);
            crate::users::unlock_achievement(st, user.id, "first_voice").await;
            // Trop d'appels lancés en peu de temps : on rejoint, mais sans faire sonner ni publier de message.
            if was_empty && !rejoin && ctx.is_private() && st.actions.check(&st.db, user.id, "call_ring").is_ok() {
                start_call_message(st, ch, user.id).await;
                let mut ids = audience(st, ch).await;
                ids.retain(|i| *i != user.id && !live_in_room.contains(i));
                // Groupe : ceux qui ont bloqué l'appelant ne sont pas dérangés.
                if crate::users::drop_blockers(st, user.id, &mut ids).await.is_err() {
                    ids.clear();
                }
                st.hub.send_users(
                    &ids,
                    &event("CALL_RING", json!({"channel_id": ch, "from": user.id, "username": user.username, "video": d["video"].as_bool().unwrap_or(false)})),
                );
                crate::push::push_users(
                    st,
                    &ids,
                    json!({"title": "📞 Appel entrant", "body": format!("{} vous appelle", user.username), "kind": "call",
                           "channel_id": ch, "server_id": Value::Null, "tag": format!("velox-call-{ch}"), "require_interaction": true}),
                );
            }
        }
        "STAGE_HAND" | "STAGE_SPEAKER" => {
            stage_op(st, user, op, d).await;
        }
        "VOICE_UNWAIT" | "VOICE_ADMIT" | "VOICE_TURN" | "VOICE_GROUPS" => floor::handle(st, user, op, d).await,
        "VOICE_LEAVE" => {
            leave(st, user.id).await;
        }
        "VOICE_STATE" => {
            let Some(ch) = st.voice.user_room.get(&user.id).map(|r| *r) else { return };
            let state = st.voice.rooms.get(&ch).and_then(|r| {
                r.get_mut(&user.id).map(|mut s| {
                    if let Some(v) = d["muted"].as_bool() {
                        // Auditeur d'une scène : le micro reste coupé.
                        s.muted = v || (s.stage && !s.speaker);
                    }
                    if let Some(v) = d["deafened"].as_bool() {
                        s.deafened = v;
                    }
                    if let Some(v) = d["video"].as_bool() {
                        s.video = v;
                    }
                    if let Some(v) = d["screen"].as_bool() {
                        s.screen = v;
                    }
                    s.clone()
                })
            });
            if let Some(s) = state {
                if !s.screen {
                    annotate::close(st, ch, user.id);
                }
                emit_state(st, ch, user.id, Some(s)).await;
            }
        }
        "VOICE_ACT" => activity::handle(st, user, d).await,
        "VOICE_ANNOT" => annotate::handle(st, user, d),
        "VOICE_ALIVE" => absence::alive(st, user.id),
        "VOICE_SIGNAL" => {
            let (Some(to), data) = (d["to"].as_i64(), &d["data"]) else { return };
            if data.to_string().len() > 64 * 1024 {
                return;
            }
            let mine = st.voice.user_room.get(&user.id).map(|r| *r);
            if to == 0 {
                // Destinataire 0 = le SFU du serveur.
                if let (Some(ch), Some(sfu)) = (mine, st.sfu.get()) {
                    sfu.signal(st, ch, user.id, data).await;
                }
                return;
            }
            // Participants reliés au SFU : pas de connexion directe entre eux (elle révélerait leur IP).
            // Un participant en repli pair-à-pair (connexion au SFU impossible) reste joignable.
            if let (Some(ch), Some(sfu)) = (mine, st.sfu.get()) {
                if sfu.has_peer(ch, user.id).await || sfu.has_peer(ch, to).await {
                    return;
                }
            }
            let theirs = st.voice.user_room.get(&to).map(|r| *r);
            if mine.is_some() && mine == theirs {
                st.hub.send_user(to, &event("VOICE_SIGNAL", json!({"from": user.id, "channel_id": mine, "data": data})));
            }
        }
        "CALL_DECLINE" => {
            if let Some(ch) = d["channel_id"].as_i64() {
                // Seulement pour un appel privé en cours, par quelqu'un qui n'y participe pas.
                let ringing = {
                    let inside = room_members(st, ch);
                    !inside.is_empty() && !inside.contains(&user.id)
                };
                if ringing && messaging::channel_ctx(st, user.id, ch).await.is_ok_and(|c| c.server_id.is_none()) {
                    let ids = audience(st, ch).await;
                    st.hub.send_users(&ids, &event("CALL_DECLINED", json!({"channel_id": ch, "user_id": user.id})));
                }
            }
        }
        _ => {}
    }
}

/// Scène : lever/baisser la main (auditeur), inviter à parler ou renvoyer parmi les auditeurs (équipe),
/// redevenir auditeur (soi-même).
async fn stage_op(st: &AppState, user: &AuthUser, op: &str, d: &Value) {
    let Some(ch) = current_room(st, user.id) else { return };
    if !st.voice.stage_rooms.contains_key(&ch) {
        return;
    }
    let target = if op == "STAGE_HAND" { user.id } else { d["user_id"].as_i64().unwrap_or(user.id) };
    if op == "STAGE_SPEAKER" {
        let want = d["speaker"].as_bool().unwrap_or(false);
        let is_mod = messaging::channel_ctx(st, user.id, ch)
            .await
            .is_ok_and(|c| c.can(perm::MANAGE_CHANNELS) || c.can(perm::MANAGE_EVENTS))
            || user.is_owner();
        // Sans être de l'équipe : seulement redevenir auditeur soi-même.
        if !is_mod && (target != user.id || want) {
            st.hub.send_user(user.id, &event("VOICE_ERROR", json!({"message": "Seule l'équipe peut inviter à parler"})));
            return;
        }
    }
    let state = st.voice.rooms.get(&ch).and_then(|r| {
        r.get_mut(&target).map(|mut s| {
            if op == "STAGE_HAND" {
                s.hand = d["raised"].as_bool().unwrap_or(false) && !s.speaker;
            } else {
                s.speaker = d["speaker"].as_bool().unwrap_or(false);
                s.hand = false;
                if !s.speaker {
                    s.muted = true;
                }
            }
            s.clone()
        })
    });
    if let Some(s) = state {
        emit_state(st, ch, target, Some(s)).await;
    }
}

async fn ice_servers(State(st): State<AppState>, u: AuthUser) -> Json<Value> {
    Json(json!({ "ice_servers": ice_for(&st, u.id), "sfu": st.sfu.get().is_some() }))
}

async fn channel_voice(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    messaging::channel_ctx(&st, u.id, id).await?;
    Ok(Json(Value::Array(st.voice.participants(id))))
}

// ------------------------------------------------------------------ IA locale

async fn ai_status(State(st): State<AppState>, _u: AuthUser) -> Json<Value> {
    Json(json!({ "translate": st.cfg.translate_url.is_some(), "transcribe": st.cfg.transcribe_url.is_some() }))
}

#[derive(Deserialize)]
struct TranslateReq {
    text: String,
    target: String,
    #[serde(default = "auto")]
    source: String,
}
fn auto() -> String {
    "auto".into()
}

/// Appels simultanés au service d'IA de l'opérateur (au-delà : « occupé », pas de file d'attente).
/// Une seule demande d'IA (traduction ou transcription) à la fois par compte.
static AI_BUSY: once_cell::sync::Lazy<dashmap::DashSet<i64>> = once_cell::sync::Lazy::new(dashmap::DashSet::new);
struct AiSlot(i64);
impl Drop for AiSlot {
    fn drop(&mut self) {
        AI_BUSY.remove(&self.0);
    }
}
fn ai_slot(user_id: i64) -> ApiResult<AiSlot> {
    if AI_BUSY.insert(user_id) {
        Ok(AiSlot(user_id))
    } else {
        Err(AppError::too_many("Une traduction ou une transcription est déjà en cours"))
    }
}
static AI_TRANSLATE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(8);
static AI_TRANSCRIBE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

async fn translate(State(st): State<AppState>, u: AuthUser, Json(r): Json<TranslateReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "ai_translate")?;
    let _slot = ai_slot(u.id)?;
    let _permit = AI_TRANSLATE.try_acquire().map_err(|_| AppError::unavailable("Traduction occupée, réessayez dans un instant"))?;
    let base = st
        .cfg
        .translate_url
        .clone()
        .ok_or_else(|| AppError::unavailable("Traduction non configurée sur ce serveur (TRANSLATE_URL)"))?;
    if r.text.chars().count() > 5000 || r.target.len() > 8 {
        return Err(AppError::bad_request("Texte trop long"));
    }
    let mut body = json!({"q": r.text, "source": r.source, "target": r.target, "format": "text"});
    if let Some(k) = &st.cfg.translate_api_key {
        body["api_key"] = json!(k);
    }
    let res: Value = st.http.post(format!("{}/translate", base.trim_end_matches('/'))).json(&body).send().await?.json().await?;
    let text = res["translatedText"].as_str().ok_or_else(|| AppError::unavailable("Réponse de traduction invalide"))?;
    Ok(Json(json!({
        "text": text,
        "detected": res["detectedLanguage"]["language"],
    })))
}

async fn transcribe(State(st): State<AppState>, u: AuthUser, mut mp: Multipart) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "ai_transcribe")?;
    let _slot = ai_slot(u.id)?;
    let url = st
        .cfg
        .transcribe_url
        .clone()
        .ok_or_else(|| AppError::unavailable("Transcription non configurée sur ce serveur (TRANSCRIBE_URL)"))?;
    let mut audio: Option<(Vec<u8>, String, String)> = None;
    // « auto » : le service reconnaît la langue parlée.
    let mut language = "auto".to_string();
    while let Some(field) = mp.next_field().await.map_err(|_| AppError::bad_request("Envoi invalide"))? {
        match field.name() {
            Some("file") => {
                let name = field.file_name().unwrap_or("audio.webm").to_string();
                let mime = field.content_type().unwrap_or("audio/webm").to_string();
                let bytes = field.bytes().await.map_err(|_| AppError::bad_request("Fichier invalide"))?;
                if bytes.len() > 25 * 1024 * 1024 {
                    return Err(AppError::bad_request("Audio trop volumineux (25 Mo max)"));
                }
                audio = Some((bytes.to_vec(), name, mime));
            }
            Some("language") => {
                language = field.text().await.unwrap_or_default().chars().take(8).collect();
            }
            _ => {}
        }
    }
    let (bytes, name, mime) = audio.ok_or_else(|| AppError::bad_request("Fichier audio manquant"))?;
    // Créneau commun pris une fois le fichier reçu : un envoi lent ne bloque pas les autres.
    let _permit = AI_TRANSCRIBE.try_acquire().map_err(|_| AppError::unavailable("Transcription occupée, réessayez dans un instant"))?;
    let part = reqwest::multipart::Part::bytes(bytes).file_name(name).mime_str(&mime).map_err(|_| AppError::bad_request("Type audio invalide"))?;
    let form = reqwest::multipart::Form::new().part("file", part).text("response_format", "verbose_json").text("language", language);
    let res: Value = st.http.post(url).timeout(std::time::Duration::from_secs(95)).multipart(form).send().await?.json().await?;
    let text = res["text"].as_str().ok_or_else(|| AppError::unavailable("Le service de transcription n'a pas pu lire ce message"))?.trim().to_string();
    // Phrases avec leur position (en secondes), pour les écouter une par une.
    let segments: Vec<Value> = res["segments"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| {
            let t = s["text"].as_str()?.trim();
            (!t.is_empty()).then(|| json!({ "start": s["start"].as_f64().unwrap_or(0.0), "end": s["end"].as_f64().unwrap_or(0.0), "text": t }))
        })
        .take(2000)
        .collect();
    Ok(Json(json!({ "text": text, "segments": segments })))
}
