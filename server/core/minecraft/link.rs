//! Connexion ouverte par le plugin. Rien de ce qu'il envoie n'est cru sur parole : chaque valeur est
//! recopiée après contrôle, car la personne qui tient le serveur Minecraft peut modifier le plugin.

use std::{
    collections::VecDeque,
    net::SocketAddr,
    sync::{atomic::{AtomicU64, Ordering}, Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    extract::{ws::{Message, WebSocket, WebSocketUpgrade}, ConnectInfo, State},
    http::HeaderMap,
    response::Response,
};
use dashmap::DashMap;
use futures::{SinkExt, StreamExt};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot};

use super::{Mc, PLUGIN_VERSION};
use crate::{error::{ApiResult, AppError}, messaging, security::{client_ip, crypto}, state::AppState, webhooks};

pub const CODE_SECS: u64 = 600;
const MAX_PLAYERS: usize = 500;
const MAX_TILES: i64 = 1500;
const LOG_LINES: usize = 400;

/// Codes de liaison en attente : code → (serveur Zouplin, personne, heure).
static PAIRING: Lazy<DashMap<String, (i64, i64, Instant)>> = Lazy::new(DashMap::new);
/// Codes de compte affichés dans le jeu : code → (lien, uuid, pseudo, heure).
static ACCOUNTS: Lazy<DashMap<String, (i64, String, String, Instant)>> = Lazy::new(DashMap::new);
static LIVE: Lazy<DashMap<i64, Arc<Live>>> = Lazy::new(DashMap::new);
static NEXT: AtomicU64 = AtomicU64::new(1);

pub struct Live {
    conn: u64,
    tx: mpsc::Sender<Message>,
    /// La console est permise dans les réglages du plugin.
    pub console: bool,
    state: Mutex<Value>,
    log: Mutex<(u64, VecDeque<Value>)>,
    slow: Mutex<u32>,
    pending: DashMap<u64, oneshot::Sender<Value>>,
}

pub fn live(mc: i64) -> Option<Arc<Live>> {
    LIVE.get(&mc).map(|l| l.clone())
}

pub fn nobody() -> bool {
    LIVE.is_empty()
}

pub fn offline() -> AppError {
    AppError::conflict("Le serveur Minecraft est éteint ou ne répond pas")
}

impl Live {
    /// Une file pleine veut dire que le serveur de jeu ne lit plus : le message est abandonné.
    pub fn send(&self, v: Value) -> bool {
        self.tx.try_send(Message::Text(v.to_string().into())).is_ok()
    }
    pub fn state(&self) -> Value {
        self.state.lock().unwrap().clone()
    }
    pub fn log(&self, level: &str, text: &str) {
        let mut g = self.log.lock().unwrap();
        g.0 += 1;
        let n = g.0;
        g.1.push_back(json!({ "n": n, "at": chrono::Utc::now(), "level": level, "text": text }));
        while g.1.len() > LOG_LINES {
            g.1.pop_front();
        }
    }
    pub fn log_after(&self, after: u64) -> Vec<Value> {
        let g = self.log.lock().unwrap();
        // Numéro plus grand que le dernier : le lien a été refait, on renvoie tout.
        let after = if after > g.0 { 0 } else { after };
        g.1.iter().filter(|l| l["n"].as_u64().unwrap_or(0) > after).cloned().collect()
    }
    /// Minutes de suite sous 15 TPS.
    pub fn slow_minutes(&self, tps: Option<f64>) -> u32 {
        let mut n = self.slow.lock().unwrap();
        *n = if tps.is_some_and(|t| t < 15.0) { n.saturating_add(1) } else { 0 };
        *n
    }
}

/// Pose une question au plugin et attend sa réponse.
pub async fn ask(mc: i64, mut v: Value) -> ApiResult<Value> {
    let l = live(mc).ok_or_else(offline)?;
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = oneshot::channel();
    l.pending.insert(id, tx);
    v["op"] = json!("REQ");
    v["id"] = json!(id);
    let sent = l.send(v);
    let res = if sent { tokio::time::timeout(Duration::from_secs(8), rx).await.ok().and_then(|r| r.ok()) } else { None };
    l.pending.remove(&id);
    let res = res.ok_or_else(|| AppError::conflict("Le serveur Minecraft n'a pas répondu à temps"))?;
    if res["ok"].as_bool() == Some(true) {
        Ok(res["data"].clone())
    } else {
        let why = line(res["error"].as_str().unwrap_or(""), 200);
        Err(AppError::bad_request(if why.is_empty() { "Le serveur Minecraft a refusé".to_string() } else { format!("Minecraft : {why}") }))
    }
}

pub fn drop_link(mc: i64, why: &str) {
    if let Some((_, l)) = LIVE.remove(&mc) {
        l.send(json!({ "op": "UNLINKED", "message": why }));
        let _ = l.tx.try_send(Message::Close(None));
    }
}

// ------------------------------------------------------------------ Codes

fn fold_code(c: &str) -> String {
    c.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_lowercase()
}

pub fn new_pairing(sid: i64, uid: i64) -> String {
    PAIRING.retain(|_, v| v.0 != sid && v.2.elapsed().as_secs() < CODE_SECS);
    let code = crypto::random_code(8);
    PAIRING.insert(code.clone(), (sid, uid, Instant::now()));
    format!("{}-{}", &code[..4], &code[4..]).to_uppercase()
}

fn new_account_code(mc: i64, uuid: &str, name: &str) -> String {
    ACCOUNTS.retain(|_, v| !(v.0 == mc && v.1 == uuid) && v.3.elapsed().as_secs() < CODE_SECS);
    let code = crypto::random_code(6);
    ACCOUNTS.insert(code.clone(), (mc, uuid.into(), name.into(), Instant::now()));
    code.to_uppercase()
}

pub fn account_code(code: &str) -> Option<(i64, String, String)> {
    ACCOUNTS.get(&fold_code(code)).filter(|v| v.3.elapsed().as_secs() < CODE_SECS).map(|v| (v.0, v.1.clone(), v.2.clone()))
}

pub fn forget_account_code(code: &str) {
    ACCOUNTS.remove(&fold_code(code));
}

pub fn sweep() {
    PAIRING.retain(|_, v| v.2.elapsed().as_secs() < CODE_SECS);
    ACCOUNTS.retain(|_, v| v.3.elapsed().as_secs() < CODE_SECS);
}

// ------------------------------------------------------------------ Nettoyage

/// Une ligne de texte sûre : ni retour à la ligne, ni caractère de contrôle, ni code couleur de Minecraft.
pub fn line(s: &str, max: usize) -> String {
    let mut out = String::new();
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '§' {
            chars.next();
        } else if c.is_whitespace() || c.is_control() {
            out.push(' ');
        // Sens d'écriture forcé : il pourrait faire lire autre chose que ce qui est écrit.
        } else if !matches!(c, '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}') {
            out.push(c);
        }
    }
    out.trim().chars().take(max).collect()
}

/// Pseudo Minecraft ; un point au début vient de Geyser (joueurs Bedrock).
pub fn clean_name(n: &str) -> Option<String> {
    let n = n.trim();
    (!n.is_empty() && n.len() <= 20 && n.chars().enumerate().all(|(i, c)| c.is_ascii_alphanumeric() || c == '_' || (c == '.' && i == 0))).then(|| n.to_string())
}

pub fn clean_uuid(u: &str) -> Option<String> {
    uuid::Uuid::parse_str(u).ok().map(|u| u.to_string())
}

fn clean_id(s: &str, max: usize) -> Option<String> {
    (!s.is_empty() && s.len() <= max && s.chars().all(|c| c.is_ascii_alphanumeric() || "_-.".contains(c))).then(|| s.to_string())
}

static IPS: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"\b(?:\d{1,3}\.){3}\d{1,3}\b|(?i)\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{0,4}\b|(?:[0-9a-f]{1,4}:)+:[0-9a-f:]*").unwrap()
});

/// Le plugin les masque déjà ; second passage ici, au cas où.
pub fn mask_ips(s: &str) -> String {
    IPS.replace_all(s, "[adresse masquée]").into_owned()
}

/// Texte d'un message Zouplin tel qu'on peut le lire dans le jeu : mentions et emojis en clair.
pub async fn readable(st: &AppState, text: &str) -> String {
    static USER: Lazy<Regex> = Lazy::new(|| Regex::new(r"<@!?(\d+)>").unwrap());
    static OTHER: Lazy<Regex> = Lazy::new(|| Regex::new(r"<(?:@&|#)\d+>").unwrap());
    static EMOJI: Lazy<Regex> = Lazy::new(|| Regex::new(r"<a?:(\w+):\d+>").unwrap());
    if text.trim_start().starts_with("[[") {
        return String::new(); // carte de Zouplin : rien à lire dans le jeu
    }
    let mut out = text.to_string();
    for id in USER.captures_iter(text).filter_map(|c| c[1].parse::<i64>().ok()).take(5) {
        let name: Option<String> = sqlx::query_scalar("SELECT COALESCE(NULLIF(display_name, ''), username) FROM users WHERE id = $1").bind(id).fetch_optional(&st.db).await.ok().flatten();
        let name = format!("@{}", name.unwrap_or_else(|| "quelqu'un".into()));
        out = out.replace(&format!("<@{id}>"), &name).replace(&format!("<@!{id}>"), &name);
    }
    let out = OTHER.replace_all(&out, "@salon");
    EMOJI.replace_all(&out, ":$1:").into_owned()
}

/// Texte du jeu publié dans Zouplin : jamais une mention.
fn harmless(s: &str) -> String {
    s.replace('<', "<\u{200B}").replace("@everyone", "@\u{200B}everyone").replace("@here", "@\u{200B}here")
}

pub fn names(v: &Value) -> Value {
    let list: Vec<String> = v["names"].as_array().into_iter().flatten().filter_map(|n| clean_name(n.as_str()?)).take(1000).collect();
    json!({ "on": v["on"].as_bool().unwrap_or(false), "names": list })
}

/// Cases d'un inventaire : numéro, objet, nombre, nom donné, usure.
pub fn items(v: &Value) -> Value {
    let list: Vec<Value> = v["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|i| {
            Some(json!({
                "slot": i["slot"].as_i64().filter(|s| (0..=40).contains(s))?, "id": clean_id(i["id"].as_str()?, 60)?, "count": i["count"].as_i64()?.clamp(1, 999),
                "name": i["name"].as_str().map(|n| line(n, 60)).filter(|n| !n.is_empty()), "wear": i["wear"].as_f64().map(|w| w.clamp(0.0, 1.0)), "magic": i["magic"].as_bool().unwrap_or(false),
            }))
        })
        .take(41)
        .collect();
    json!({ "items": list })
}

fn number(v: &Value, min: f64, max: f64) -> Value {
    v.as_f64().filter(|n| n.is_finite()).map(|n| json!((n.clamp(min, max) * 100.0).round() / 100.0)).unwrap_or(Value::Null)
}

fn clean_state(v: &Value) -> Value {
    let players: Vec<Value> = v["players"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| {
            Some(json!({
                "uuid": clean_uuid(p["uuid"].as_str()?)?, "name": clean_name(p["name"].as_str()?)?,
                "world": p["world"].as_str().and_then(|w| clean_id(w, 60)), "env": env(&p["env"]),
                "x": number(&p["x"], -3.0e7, 3.0e7), "z": number(&p["z"], -3.0e7, 3.0e7),
                "hp": number(&p["hp"], 0.0, 1000.0), "food": number(&p["food"], 0.0, 20.0), "since": number(&p["since"], 0.0, 4.0e9),
            }))
        })
        .take(MAX_PLAYERS)
        .collect();
    let worlds: Vec<Value> = v["worlds"].as_array().into_iter().flatten().filter_map(|w| Some(json!({ "id": clean_id(w["id"].as_str()?, 60)?, "env": env(&w["env"]) }))).take(20).collect();
    json!({
        "players": players, "worlds": worlds, "max": number(&v["max"], 0.0, 100000.0), "tps": number(&v["tps"], 0.0, 20.0),
        "mem": number(&v["mem"], 0.0, 1.0e7), "mem_max": number(&v["mem_max"], 0.0, 1.0e7), "cpu": number(&v["cpu"], 0.0, 100.0),
        "day": number(&v["day"], 0.0, 1.0e9), "time": number(&v["time"], 0.0, 24000.0), "uptime": number(&v["uptime"], 0.0, 4.0e9),
        "weather": (["clear", "rain", "thunder"].into_iter().find(|w| v["weather"] == *w)),
        "mode": (["survival", "creative", "adventure", "spectator"].into_iter().find(|w| v["mode"] == *w)),
        "difficulty": (["peaceful", "easy", "normal", "hard"].into_iter().find(|w| v["difficulty"] == *w)),
        "whitelist": v["whitelist"].as_bool().unwrap_or(false),
    })
}

fn env(v: &Value) -> &'static str {
    match v.as_str() {
        Some("nether") => "nether",
        Some("end") => "end",
        _ => "normal",
    }
}

// ------------------------------------------------------------------ Connexion

pub async fn ws_handler(ws: WebSocketUpgrade, State(st): State<AppState>, ConnectInfo(addr): ConnectInfo<SocketAddr>, headers: HeaderMap) -> Response {
    let ip = client_ip(&st, &headers, Some(addr));
    ws.max_message_size(256 * 1024).on_upgrade(move |s| run(st, s, ip))
}

async fn refuse(mut socket: WebSocket, op: &str, why: &str) {
    let _ = socket.send(Message::Text(json!({ "op": op, "message": why }).to_string().into())).await;
    let _ = socket.send(Message::Close(None)).await;
}

async fn run(st: AppState, mut socket: WebSocket, ip: String) {
    let first = match tokio::time::timeout(Duration::from_secs(10), socket.recv()).await {
        Ok(Some(Ok(Message::Text(t)))) => serde_json::from_str::<Value>(&t).unwrap_or(Value::Null),
        _ => return,
    };
    let software = line(first["software"].as_str().unwrap_or(""), 60);
    let version = clean_id(first["version"].as_str().unwrap_or(""), 20).unwrap_or_default();
    let (mc, welcome) = match first["op"].as_str() {
        Some("LINK") => {
            // Le code ne se devine pas (8 signes, 10 minutes) ; cette limite évite qu'on essaie quand même.
            let guard = format!("mc:{ip}");
            if st.login_guard.locked(&guard).is_some() {
                return refuse(socket, "ERROR", "Trop d'essais : attendez quelques minutes").await;
            }
            let found = PAIRING.remove(&fold_code(first["code"].as_str().unwrap_or(""))).filter(|(_, v)| v.2.elapsed().as_secs() < CODE_SECS);
            let Some((_, (sid, uid, _))) = found else {
                st.login_guard.fail(&guard);
                return refuse(socket, "ERROR", "Code inconnu ou expiré : demandez-en un nouveau dans Zouplin").await;
            };
            match super::create_link(&st, sid, uid, &software, &version).await {
                Ok((mc, token)) => (mc, json!({ "op": "LINKED", "token": token })),
                Err(e) => return refuse(socket, "ERROR", &e.message).await,
            }
        }
        Some("HELLO") => {
            let hash = crypto::sha256_hex(first["token"].as_str().unwrap_or(""));
            let mc: Result<Option<Mc>, _> = sqlx::query_as("UPDATE mc_servers SET software = $2, plugin_version = $3, last_seen = now() WHERE token_hash = $1 RETURNING *").bind(hash).bind(&software).bind(&version).fetch_optional(&st.db).await;
            match mc {
                Ok(Some(mc)) => (mc, json!({ "op": "READY" })),
                // « UNLINKED » fait oublier le jeton : seulement quand le lien n'existe vraiment plus.
                Ok(None) => return refuse(socket, "UNLINKED", "Ce serveur n'est plus relié à Zouplin").await,
                Err(_) => return refuse(socket, "ERROR", "Zouplin est indisponible, nouvel essai bientôt").await,
            }
        }
        _ => return,
    };
    let server: String = sqlx::query_scalar("SELECT name FROM servers WHERE id = $1").bind(mc.server_id).fetch_one(&st.db).await.unwrap_or_default();
    let (tx, mut rx) = mpsc::channel::<Message>(256);
    let conn = NEXT.fetch_add(1, Ordering::Relaxed);
    let l = Arc::new(Live {
        conn,
        tx,
        console: first["console"].as_bool().unwrap_or(false),
        state: Mutex::new(Value::Null),
        log: Mutex::new((0, VecDeque::new())),
        slow: Mutex::new(0),
        pending: DashMap::new(),
    });
    let mut welcome = welcome;
    welcome["server"] = json!(line(&server, 60));
    welcome["latest"] = json!(PLUGIN_VERSION);
    l.send(welcome);
    // Une seule connexion par lien : la nouvelle remplace l'ancienne.
    if let Some(old) = LIVE.insert(mc.id, l.clone()) {
        let _ = old.tx.try_send(Message::Close(None));
    }

    let (mut sink, mut stream) = socket.split();
    let writer = tokio::spawn(async move {
        let mut ping = tokio::time::interval(Duration::from_secs(25));
        loop {
            let m = tokio::select! {
                m = rx.recv() => m,
                _ = ping.tick() => Some(Message::Ping(Default::default())),
            };
            let Some(m) = m else { break };
            let close = matches!(m, Message::Close(_));
            if !matches!(tokio::time::timeout(Duration::from_secs(20), sink.send(m)).await, Ok(Ok(()))) || close {
                break;
            }
        }
    });
    let mut pace = Pace::default();
    while let Ok(Some(Ok(m))) = tokio::time::timeout(Duration::from_secs(80), stream.next()).await {
        // Lien coupé ou remplacé pendant ce temps : on n'écoute plus cette connexion.
        if live(mc.id).is_none_or(|x| x.conn != conn) {
            break;
        }
        match m {
            Message::Text(t) => {
                if !pace.take("all", 1200, 60) {
                    continue;
                }
                if let Ok(v) = serde_json::from_str::<Value>(&t) {
                    receive(&st, mc.id, &l, v, &mut pace).await;
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }
    LIVE.remove_if(&mc.id, |_, x| x.conn == conn);
    writer.abort();
}

/// Nombre de messages de chaque sorte acceptés par période.
#[derive(Default)]
struct Pace(std::collections::HashMap<&'static str, (Option<Instant>, u32)>);

impl Pace {
    fn take(&mut self, kind: &'static str, max: u32, secs: u64) -> bool {
        let e = self.0.entry(kind).or_default();
        if e.0.is_none_or(|t| t.elapsed().as_secs() >= secs) {
            *e = (Some(Instant::now()), 0);
        }
        e.1 += 1;
        e.1 <= max
    }
}

async fn receive(st: &AppState, mc: i64, l: &Arc<Live>, v: Value, pace: &mut Pace) {
    match v["op"].as_str().unwrap_or("") {
        "STATE" if pace.take("state", 40, 60) => {
            let s = clean_state(&v);
            remember_players(st, mc, &s, &v).await;
            *l.state.lock().unwrap() = s;
        }
        "LOG" if l.console => {
            for x in v["lines"].as_array().into_iter().flatten().take(100) {
                let level = match x["level"].as_str() {
                    Some("WARN") => "WARN",
                    Some("ERROR") => "ERROR",
                    _ => "INFO",
                };
                l.log(level, &mask_ips(&line(x["text"].as_str().unwrap_or(""), 500)));
            }
        }
        "RES" => {
            if let Some((_, tx)) = v["id"].as_u64().and_then(|id| l.pending.remove(&id)) {
                let _ = tx.send(v);
            }
        }
        "CODE" if pace.take("code", 30, 60) => {
            if let (Some(u), Some(n)) = (v["uuid"].as_str().and_then(clean_uuid), v["name"].as_str().and_then(clean_name)) {
                l.send(json!({ "op": "CODE", "uuid": u, "code": new_account_code(mc, &u, &n) }));
            }
        }
        "CHAT" | "EVENT" if pace.take("chat", 60, 30) => {
            if let Err(e) = publish(st, mc, &v).await {
                tracing::debug!("chat Minecraft : {}", e.message);
            }
        }
        "TILE" if pace.take("tile", 90, 60) => {
            if let Err(e) = save_tile(st, mc, &v).await {
                tracing::debug!("carte Minecraft : {}", e.message);
            }
        }
        _ => {}
    }
}

/// Chat et événements du jeu, publiés comme un webhook : jamais au nom d'un compte Zouplin.
async fn publish(st: &AppState, mc_id: i64, v: &Value) -> ApiResult<()> {
    let Some(mc) = super::by_id(st, mc_id).await? else { return Ok(()) };
    let Some(channel) = mc.chat_channel else { return Ok(()) };
    let kind = if v["op"] == "CHAT" { "chat" } else { v["kind"].as_str().unwrap_or("") };
    let kind = ["chat", "join", "leave", "death", "advancement"].into_iter().find(|k| *k == kind).ok_or_else(|| AppError::bad_request("type"))?;
    let setting = if kind == "leave" { "join" } else { kind };
    if !mc.chat_events.iter().any(|e| e == setting) {
        return Ok(());
    }
    let name = v["name"].as_str().and_then(clean_name).ok_or_else(|| AppError::bad_request("pseudo"))?;
    let uuid = v["uuid"].as_str().and_then(clean_uuid).ok_or_else(|| AppError::bad_request("uuid"))?;
    let said = line(v["text"].as_str().unwrap_or(""), 300);
    let text = match kind {
        "join" => "arrive dans la partie".to_string(),
        "leave" => "quitte la partie".to_string(),
        "advancement" => format!("a obtenu le succès « {} »", said),
        _ => said,
    };
    if text.is_empty() || !webhooks::take_server_slot(mc.server_id) {
        return Ok(());
    }
    // Le filtre de mots du serveur Zouplin s'applique aussi au jeu.
    if crate::features::automod::blocked(st, mc.server_id, channel, &format!("{name} {text}")).await {
        return Ok(());
    }
    let shown: Option<String> = sqlx::query_scalar(
        "SELECT COALESCE(NULLIF(u.display_name, ''), u.username) FROM mc_accounts a JOIN users u ON u.id = a.user_id JOIN server_members m ON m.server_id = $3 AND m.user_id = u.id
          WHERE a.mc_id = $1 AND a.uuid = $2 AND a.use_name",
    )
    .bind(mc.id)
    .bind(&uuid)
    .bind(mc.server_id)
    .fetch_optional(&st.db)
    .await?;
    let hook = json!({ "id": mc.id, "name": shown.unwrap_or_else(|| name.clone()), "avatar_url": null, "source": "minecraft", "mc": { "kind": kind, "uuid": uuid, "player": name } });
    messaging::post_webhook_message(st, channel, &harmless(&text), hook).await.map(|_| ())
}

// ------------------------------------------------------------------ Têtes et carte

static SKIN: Lazy<Regex> = Lazy::new(|| Regex::new(r"^https?://textures\.minecraft\.net/texture/([0-9a-f]{32,80})$").unwrap());

/// Joueurs vus, et leur tête quand leur skin a changé (3 au plus à chaque fois).
async fn remember_players(st: &AppState, mc: i64, clean: &Value, raw: &Value) {
    let list: Vec<(&str, &str)> = clean["players"].as_array().into_iter().flatten().filter_map(|p| Some((p["uuid"].as_str()?, p["name"].as_str()?))).collect();
    if list.is_empty() {
        return;
    }
    let (uuids, names): (Vec<&str>, Vec<&str>) = list.iter().copied().unzip();
    let known: Vec<(String, Option<String>)> = sqlx::query_as(
        "INSERT INTO mc_players (mc_id, uuid, name) SELECT DISTINCT ON (u) $1, u, n FROM unnest($2::text[], $3::text[]) AS t(u, n)
         ON CONFLICT (mc_id, uuid) DO UPDATE SET name = EXCLUDED.name, last_seen = now() RETURNING uuid, skin_url",
    )
    .bind(mc)
    .bind(&uuids)
    .bind(&names)
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    let mut left = 3;
    for p in raw["players"].as_array().into_iter().flatten().take(MAX_PLAYERS) {
        let (Some(uuid), Some(hash)) = (p["uuid"].as_str().and_then(clean_uuid), p["skin"].as_str().and_then(|s| SKIN.captures(s)).map(|c| c[1].to_string())) else { continue };
        if left == 0 || known.iter().any(|k| k.0 == uuid && k.1.as_deref() == Some(hash.as_str())) || !known.iter().any(|k| k.0 == uuid) {
            continue;
        }
        left -= 1;
        // Notée tout de suite : une image en panne n'est pas redemandée à chaque état.
        let _ = sqlx::query("UPDATE mc_players SET skin_url = $3 WHERE mc_id = $1 AND uuid = $2").bind(mc).bind(&uuid).bind(&hash).execute(&st.db).await;
        let st = st.clone();
        tokio::spawn(async move {
            if let Some(png) = fetch_head(&st, &hash).await {
                let _ = sqlx::query("UPDATE mc_players SET head = $3 WHERE mc_id = $1 AND uuid = $2").bind(mc).bind(&uuid).bind(png).execute(&st.db).await;
            }
        });
    }
}

/// L'adresse est toujours celle de Mojang : seule l'empreinte du skin vient du plugin.
async fn fetch_head(st: &AppState, hash: &str) -> Option<Vec<u8>> {
    let res = st.http.get(format!("https://textures.minecraft.net/texture/{hash}")).timeout(Duration::from_secs(10)).send().await.ok()?;
    if !res.status().is_success() {
        return None;
    }
    head_of(&webhooks::read_limited(res, 128 * 1024).await.ok()?)
}

fn decode(data: &[u8], max: u32) -> Option<image::DynamicImage> {
    let mut r = image::ImageReader::with_format(std::io::Cursor::new(data), image::ImageFormat::Png);
    let mut lim = image::Limits::default();
    lim.max_image_width = Some(max);
    lim.max_image_height = Some(max);
    lim.max_alloc = Some(4 * 1024 * 1024);
    r.limits(lim);
    r.decode().ok()
}

fn encode(img: image::RgbaImage) -> Option<Vec<u8>> {
    let mut out = std::io::Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).ok()?;
    Some(out.into_inner())
}

/// Visage (8 × 8) et couche du chapeau par-dessus.
fn head_of(skin: &[u8]) -> Option<Vec<u8>> {
    let s = decode(skin, 128)?.to_rgba8();
    if s.width() < 64 || s.height() < 32 {
        return None;
    }
    let k = s.width() / 64;
    let mut out = image::RgbaImage::new(8 * k, 8 * k);
    for (x, y, p) in out.enumerate_pixels_mut() {
        let hat = *s.get_pixel(40 * k + x, 8 * k + y);
        *p = if hat[3] > 127 { hat } else { *s.get_pixel(8 * k + x, 8 * k + y) };
        p[3] = 255;
    }
    encode(out)
}

/// Zone de carte de 128 × 128 blocs. L'image est relue puis réécrite : aucun autre contenu ne peut passer.
async fn save_tile(st: &AppState, mc: i64, v: &Value) -> ApiResult<()> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let bad = || AppError::bad_request("zone");
    let world = v["world"].as_str().and_then(|w| clean_id(w, 60)).ok_or_else(bad)?;
    let coord = |k: &str| v[k].as_i64().filter(|n| n.abs() <= 234_375).map(|n| n as i32).ok_or_else(bad);
    let (x, z) = (coord("x")?, coord("z")?);
    let raw = STANDARD.decode(v["png"].as_str().unwrap_or("")).map_err(|_| bad())?;
    let png = tokio::task::spawn_blocking(move || {
        let img = decode(&raw, 128)?.to_rgba8();
        (img.dimensions() == (128, 128)).then(|| encode(img)).flatten()
    })
    .await
    .ok()
    .flatten()
    .ok_or_else(bad)?;
    sqlx::query("INSERT INTO mc_tiles (mc_id, world, x, z, png) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (mc_id, world, x, z) DO UPDATE SET png = EXCLUDED.png, at = now()")
        .bind(mc)
        .bind(world)
        .bind(x)
        .bind(z)
        .bind(png)
        .execute(&st.db)
        .await?;
    // Place limitée par serveur : les zones les plus anciennes partent d'abord.
    sqlx::query("DELETE FROM mc_tiles WHERE mc_id = $1 AND ctid IN (SELECT ctid FROM mc_tiles WHERE mc_id = $1 ORDER BY at DESC OFFSET $2)").bind(mc).bind(MAX_TILES).execute(&st.db).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn texte_du_jeu() {
        assert_eq!(line("§cRouge\n§lgras\u{202E}x", 50), "Rouge grasx");
        assert_eq!(line("abcdef", 3), "abc");
        assert_eq!(harmless("<@5> @everyone"), "<\u{200B}@5> @\u{200B}everyone");
    }

    #[test]
    fn pseudos_et_identifiants() {
        assert_eq!(clean_name("Noisette_87").as_deref(), Some("Noisette_87"));
        assert_eq!(clean_name(".Bedrock1").as_deref(), Some(".Bedrock1"));
        for bad in ["", "a b", "x\nop moi", "@a", "pseudo_beaucoup_trop_long", "a.b"] {
            assert!(clean_name(bad).is_none(), "{bad}");
        }
        assert!(clean_uuid("../../x").is_none());
        assert!(clean_id("../world", 60).is_none());
    }

    #[test]
    fn adresses_masquees() {
        assert_eq!(mask_ips("Ottilie[/192.168.1.20:51234] logged in"), "Ottilie[/[adresse masquée]:51234] logged in");
        assert!(!mask_ips("x[/[2001:db8:0:0:8a2e:370:7334:1]:5000]").contains("2001"));
        assert!(!mask_ips("x 2001:db8::7334 y").contains("2001"));
        assert_eq!(mask_ips("[14:02:11 INFO]: Paper 1.21.4, 12:30:45"), "[14:02:11 INFO]: Paper 1.21.4, 12:30:45");
    }

    #[test]
    fn etat_recopie() {
        let s = clean_state(&json!({ "tps": 99, "cpu": "x", "weather": "<b>", "secret": 1, "players": [
            { "uuid": "069a79f4-44e9-4726-a5be-fca90e38aaf5", "name": "Notch", "x": 1e99, "env": "nether" }, { "uuid": "non", "name": "Faux" }] }));
        assert_eq!(s["tps"], 20.0);
        assert!(s["cpu"].is_null() && s["weather"].is_null() && s["secret"].is_null());
        assert_eq!(s["players"].as_array().unwrap().len(), 1);
        assert_eq!(s["players"][0]["x"], 3.0e7);
    }

    #[test]
    fn skins_de_mojang_seulement() {
        assert!(SKIN.is_match(&format!("http://textures.minecraft.net/texture/{}", "a".repeat(64))));
        for bad in ["http://evil.example/texture/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "http://textures.minecraft.net.evil.example/texture/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "http://textures.minecraft.net/texture/../../x"] {
            assert!(!SKIN.is_match(bad));
        }
    }

    #[test]
    fn codes() {
        let c = new_pairing(-1, 1);
        assert_eq!(c.len(), 9);
        assert!(PAIRING.contains_key(&fold_code(&c)));
        let again = new_pairing(-1, 1);
        assert!(!PAIRING.contains_key(&fold_code(&c)) && PAIRING.contains_key(&fold_code(&again)));
        let a = new_account_code(7, "u", "Nom");
        assert_eq!(account_code(&a).unwrap().2, "Nom");
        forget_account_code(&a);
        assert!(account_code(&a).is_none());
    }
}
