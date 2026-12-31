//! Organisation d'un appel : salle d'attente, tour de parole, petits groupes, passage de l'appel
//! sur un autre appareil. Tout reste en mémoire et disparaît quand le salon se vide.
//!
//! * Salle d'attente : la personne n'est pas dans le salon tant qu'elle n'est pas acceptée ; elle ne
//!   reçoit ni la liste des présents, ni aucun son.
//! * Petits groupes : le relais (`sfu.rs`) ne transmet rien d'un groupe à l'autre.

use std::time::Duration;

use axum::{
    extract::{Path, State},
    routing::{get, post, put},
    Json, Router,
};
use dashmap::DashMap;
use once_cell::sync::Lazy;
use rand::seq::SliceRandom;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use super::{current_room, now_ms, room_members};
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging::{self, ChannelCtx},
    notifications::event,
    servers::{self, perm},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/channels/{cid}/voice-options", put(save_options))
        .route("/me/call-devices", get(devices))
        .route("/me/call-devices/{session}", post(hand_off))
}

fn refuse(st: &AppState, uid: i64, msg: &str) {
    st.hub.send_user(uid, &event("VOICE_ERROR", json!({ "message": msg })));
}

// ------------------------------------------------------------------ Réglages d'un salon vocal

#[derive(Deserialize, Serialize, Default, Clone)]
#[serde(default)]
pub struct Options {
    /// Les autres voix baissent quand une personne de ce rôle parle (calculé sur chaque appareil).
    priority_role: Option<i64>,
    priority_level: u8,
    /// Chaque entrée doit être acceptée, sauf pour ces rôles.
    waiting: bool,
    direct: Vec<i64>,
}

async fn options(st: &AppState, ch: i64) -> Options {
    let v: Option<Value> = sqlx::query_scalar("SELECT voice_options FROM channels WHERE id = $1").bind(ch).fetch_optional(&st.db).await.ok().flatten();
    v.and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default()
}

async fn save_options(State(st): State<AppState>, u: AuthUser, Path((id, cid)): Path<(i64, i64)>, Json(mut r): Json<Options>) -> ApiResult<Json<Value>> {
    servers::require_channel_perm(&st, id, cid, u.id, perm::MANAGE_CHANNELS).await?;
    r.direct.sort_unstable();
    r.direct.dedup();
    if ![0, 10, 20, 35, 50].contains(&r.priority_level) || r.direct.len() > 25 {
        return Err(AppError::bad_request("Réglages du salon vocal invalides"));
    }
    let mut roles = r.direct.clone();
    roles.extend(r.priority_role);
    let bad: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM unnest($2::bigint[]) x WHERE NOT EXISTS(SELECT 1 FROM roles WHERE id = x AND server_id = $1))")
        .bind(id)
        .bind(&roles)
        .fetch_one(&st.db)
        .await?;
    if bad {
        return Err(AppError::bad_request("Choisissez des rôles de ce serveur"));
    }
    let n = sqlx::query("UPDATE channels SET voice_options = $3 WHERE id = $1 AND server_id = $2 AND kind = 'voice' AND NOT temp_creator").bind(cid).bind(id).bind(json!(r)).execute(&st.db).await?;
    if n.rows_affected() == 0 {
        return Err(AppError::bad_request("Ces réglages existent seulement pour un salon vocal"));
    }
    servers::audit(&st, id, u.id, "channel_update", "channel", Some(cid), json!({"voice_options": r})).await;
    servers::broadcast_server(&st, id, event("SERVER_UPDATE", json!({ "server_id": id }))).await;
    show_priority(&st, cid).await;
    // Salle d'attente retirée : les personnes qui attendaient entrent.
    if !r.waiting {
        for (uid, _, _) in WAIT.remove(&cid).map(|w| w.1).unwrap_or_default() {
            PASS.insert((cid, uid), ());
            st.hub.send_user(uid, &event("VOICE_ADMITTED", json!({ "channel_id": cid })));
        }
        waiters(&st, cid).await;
    }
    Ok(Json(json!(r)))
}

/// Voix prioritaires présentes dans le salon : chaque appareil baisse les autres quand l'une parle.
async fn show_priority(st: &AppState, ch: i64) {
    let o = options(st, ch).await;
    let members = room_members(st, ch);
    let users: Vec<i64> = match o.priority_role {
        Some(r) => sqlx::query_scalar("SELECT mr.user_id FROM member_roles mr JOIN channels c ON c.server_id = mr.server_id WHERE c.id = $1 AND mr.role_id = $2 AND mr.user_id = ANY($3)")
            .bind(ch)
            .bind(r)
            .bind(&members)
            .fetch_all(&st.db)
            .await
            .unwrap_or_default(),
        None => vec![],
    };
    st.hub.send_users(&members, &event("VOICE_PRIORITY", json!({"channel_id": ch, "users": users, "level": o.priority_level})));
}

// ------------------------------------------------------------------ Salle d'attente

/// Salon → (personne, connexion, depuis).
static WAIT: Lazy<DashMap<i64, Vec<(i64, u64, u64)>>> = Lazy::new(DashMap::new);
/// Entrées acceptées, valables jusqu'à ce que le salon se vide (un réseau coupé ne refait pas attendre).
static PASS: Lazy<DashMap<(i64, i64), ()>> = Lazy::new(DashMap::new);

/// Entre sans attendre, et peut accepter les autres : gestion des salons, ou un des rôles choisis.
async fn direct(st: &AppState, uid: i64, ctx: &ChannelCtx, o: &Options) -> bool {
    if ctx.can(perm::MANAGE_CHANNELS) {
        return true;
    }
    let Some(sid) = ctx.server_id else { return true };
    sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM member_roles WHERE server_id = $1 AND user_id = $2 AND role_id = ANY($3))").bind(sid).bind(uid).bind(&o.direct).fetch_one(&st.db).await.unwrap_or(false)
}

async fn may_admit(st: &AppState, uid: i64, ch: i64) -> bool {
    let o = options(st, ch).await;
    match messaging::channel_ctx(st, uid, ch).await {
        Ok(c) => c.server_id.is_some() && o.waiting && direct(st, uid, &c, &o).await,
        Err(_) => false,
    }
}

/// Vrai : la personne doit attendre, l'entrée s'arrête là.
pub async fn hold(st: &AppState, user: &AuthUser, conn: u64, ch: i64, ctx: &ChannelCtx) -> bool {
    drop_waiting(st, user.id, None).await;
    if ctx.kind != "voice" || PASS.contains_key(&(ch, user.id)) {
        return false;
    }
    let o = options(st, ch).await;
    if !o.waiting || user.is_owner() || direct(st, user.id, ctx, &o).await {
        return false;
    }
    if let Err(e) = st.actions.check(&st.db, user.id, "voice_wait") {
        refuse(st, user.id, &e.message);
        return true;
    }
    WAIT.entry(ch).or_default().push((user.id, conn, now_ms()));
    waiters(st, ch).await;
    true
}

/// Prévient les personnes qui peuvent accepter, et celles qui attendent.
async fn waiters(st: &AppState, ch: i64) {
    let list: Vec<(i64, u64, u64)> = WAIT.get(&ch).map(|w| w.clone()).unwrap_or_default();
    let mut hosts = vec![];
    for m in room_members(st, ch) {
        if may_admit(st, m, ch).await {
            hosts.push(m);
        }
    }
    let users: Vec<Value> = list.iter().map(|w| json!({"user_id": w.0, "since": w.2})).collect();
    st.hub.send_users(&hosts, &event("VOICE_WAITERS", json!({"channel_id": ch, "users": users, "now": now_ms()})));
    for (uid, _, since) in list {
        st.hub.send_user(uid, &event("VOICE_WAITING", json!({"channel_id": ch, "since": since, "now": now_ms(), "someone": !hosts.is_empty()})));
    }
}

/// Retire une personne des salles d'attente (`conn` : seulement si c'est cette connexion qui attend).
async fn drop_waiting(st: &AppState, uid: i64, conn: Option<u64>) {
    let from: Vec<i64> = WAIT
        .iter_mut()
        .filter_map(|mut w| {
            let n = w.len();
            w.retain(|x| x.0 != uid || conn.is_some_and(|c| c != x.1));
            (w.len() != n).then(|| *w.key())
        })
        .collect();
    for ch in from {
        WAIT.remove_if(&ch, |_, w| w.is_empty());
        waiters(st, ch).await;
    }
}

pub async fn on_disconnect(st: &AppState, uid: i64, conn: u64) {
    drop_waiting(st, uid, Some(conn)).await;
}

async fn admit(st: &AppState, uid: i64, d: &Value) {
    let Some(ch) = current_room(st, uid) else { return };
    if !may_admit(st, uid, ch).await {
        return refuse(st, uid, "Vous ne pouvez pas accepter les entrées de ce salon");
    }
    // 0 : tout le monde.
    let (who, ok) = (d["user_id"].as_i64().unwrap_or(-1), d["ok"].as_bool().unwrap_or(false));
    let mut out = vec![];
    if let Some(mut w) = WAIT.get_mut(&ch) {
        w.retain(|x| {
            let hit = who == 0 || x.0 == who;
            if hit {
                out.push(x.0);
            }
            !hit
        });
    }
    WAIT.remove_if(&ch, |_, w| w.is_empty());
    for u in out {
        if ok {
            PASS.insert((ch, u), ());
        }
        st.hub.send_user(u, &event(if ok { "VOICE_ADMITTED" } else { "VOICE_REFUSED" }, json!({ "channel_id": ch })));
    }
    waiters(st, ch).await;
}

// ------------------------------------------------------------------ Tour de parole

struct Turn {
    host: i64,
    secs: u64,
    /// Micro coupé à la fin du temps ; sinon, un signal prévient seulement.
    cut: bool,
    now: Option<i64>,
    until: u64,
    queue: Vec<i64>,
    gen: u64,
}

static TURNS: Lazy<DashMap<i64, Turn>> = Lazy::new(DashMap::new);

impl Turn {
    fn next(&mut self) {
        self.now = (!self.queue.is_empty()).then(|| self.queue.remove(0));
        self.until = now_ms() + self.secs * 1000;
        self.gen += 1;
    }
    fn view(&self) -> Value {
        json!({"host": self.host, "secs": self.secs, "cut": self.cut, "current": self.now, "until": self.until, "queue": self.queue})
    }
}

fn show_turn(st: &AppState, ch: i64, to: &[i64]) {
    let v = TURNS.get(&ch).map(|t| t.view());
    st.hub.send_users(to, &event("VOICE_TURN", json!({"channel_id": ch, "turn": v, "now": now_ms()})));
}

/// Fin du temps de la personne qui parle.
fn arm_turn(st: &AppState, ch: i64) {
    let Some((gen, wait)) = TURNS.get(&ch).filter(|t| t.cut && t.now.is_some()).map(|t| (t.gen, t.until.saturating_sub(now_ms()))) else { return };
    let st = st.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(wait)).await;
        let done = {
            let Some(mut t) = TURNS.get_mut(&ch) else { return };
            if t.gen != gen || !t.cut {
                return;
            }
            let done = t.now;
            t.next();
            done
        };
        if let Some(u) = done {
            st.hub.send_user(u, &event("VOICE_TURN_CUT", json!({ "channel_id": ch })));
        }
        show_turn(&st, ch, &room_members(&st, ch));
        arm_turn(&st, ch);
    });
}

/// Dirige l'appel : la personne qui a lancé l'outil, celles qui gèrent les salons, ou tout le monde
/// si elle est partie.
fn leads(uid: i64, host: i64, ctx: &ChannelCtx, members: &[i64]) -> bool {
    uid == host || !members.contains(&host) || (ctx.server_id.is_some() && ctx.can(perm::MANAGE_CHANNELS))
}

fn turn(st: &AppState, uid: i64, ch: i64, ctx: &ChannelCtx, d: &Value) {
    let a = d["a"].as_str().unwrap_or("");
    let members = room_members(st, ch);
    if a == "open" {
        TURNS.entry(ch).or_insert(Turn { host: uid, secs: 120, cut: false, now: None, until: 0, queue: vec![], gen: 0 });
        return show_turn(st, ch, &members);
    }
    {
        let Some(mut t) = TURNS.get_mut(&ch) else { return };
        let lead = leads(uid, t.host, ctx, &members);
        match a {
            "join" if t.now != Some(uid) && !t.queue.contains(&uid) => {
                t.queue.push(uid);
                if t.now.is_none() {
                    t.next();
                }
            }
            "quit" => {
                t.queue.retain(|q| *q != uid);
                if t.now == Some(uid) {
                    t.next();
                }
            }
            // `user_id` : personne affichée au moment du clic, pour ne pas en passer deux.
            "next" if lead && t.now.is_some() && t.now == d["user_id"].as_i64() => t.next(),
            "more" if lead && t.now.is_some() => {
                // Temps déjà écoulé : la minute part de maintenant.
                t.until = (t.until.max(now_ms()) + 60_000).min(now_ms() + 3_600_000);
                t.gen += 1;
            }
            "set" if lead => {
                if let Some(s) = d["secs"].as_u64().filter(|s| [30, 60, 120, 180, 300, 600].contains(s)) {
                    t.secs = s;
                }
                if let Some(c) = d["cut"].as_bool() {
                    t.cut = c;
                    t.gen += 1;
                    if t.until < now_ms() {
                        t.until = now_ms() + 5_000;
                    }
                }
            }
            "close" if lead => {
                drop(t);
                TURNS.remove(&ch);
                return show_turn(st, ch, &members);
            }
            _ => return,
        }
    }
    show_turn(st, ch, &members);
    arm_turn(st, ch);
}

// ------------------------------------------------------------------ Petits groupes

struct Groups {
    host: i64,
    sets: Vec<Vec<i64>>,
    /// 0 : pas de fin prévue.
    until: u64,
    gen: u64,
}

static GROUPS: Lazy<DashMap<i64, Groups>> = Lazy::new(DashMap::new);

/// Ces deux personnes s'entendent-elles ? Vrai sans petits groupes.
pub fn together(ch: i64, a: i64, b: i64) -> bool {
    GROUPS.get(&ch).is_none_or(|g| {
        let of = |u: i64| g.sets.iter().position(|s| s.contains(&u));
        of(a) == of(b)
    })
}

fn deal(mut who: Vec<i64>, n: usize) -> Vec<Vec<i64>> {
    who.shuffle(&mut rand::thread_rng());
    let mut sets = vec![vec![]; n];
    for (i, u) in who.into_iter().enumerate() {
        sets[i % n].push(u);
    }
    sets
}

fn show_groups(st: &AppState, ch: i64, to: &[i64]) {
    let v = GROUPS.get(&ch).map(|g| json!({"host": g.host, "sets": g.sets, "until": g.until}));
    st.hub.send_users(to, &event("VOICE_GROUPS", json!({"channel_id": ch, "groups": v, "now": now_ms()})));
}

async fn regroup(st: &AppState, ch: i64) {
    if let Some(sfu) = st.sfu.get() {
        sfu.regroup(st, ch).await;
    }
    show_groups(st, ch, &room_members(st, ch));
}

async fn groups(st: &AppState, uid: i64, ch: i64, ctx: &ChannelCtx, d: &Value) {
    let a = d["a"].as_str().unwrap_or("");
    let members = room_members(st, ch);
    if a == "open" {
        // Sans relais, les appareils se parlent directement : rien ne pourrait séparer les groupes.
        let relayed = match st.sfu.get() {
            Some(s) => s.has_peer(ch, uid).await,
            None => false,
        };
        if !relayed || ctx.kind != "voice" {
            return refuse(st, uid, "Les petits groupes demandent un salon vocal de serveur");
        }
        let n = d["n"].as_u64().unwrap_or(2).clamp(2, 8) as usize;
        let mins = d["minutes"].as_u64().filter(|m| [0, 5, 10, 15, 30, 60].contains(m)).unwrap_or(15);
        if members.len() < n {
            return refuse(st, uid, "Il faut au moins une personne par groupe");
        }
        let until = if mins == 0 { 0 } else { now_ms() + mins * 60_000 };
        // Une création par-dessus d'autres groupes : seulement par la personne qui les dirige.
        if GROUPS.get(&ch).is_some_and(|g| !leads(uid, g.host, ctx, &members)) || (!ctx.can(perm::MANAGE_CHANNELS) && !ctx.can(perm::SPEAK)) {
            return;
        }
        let gen = now_ms();
        GROUPS.insert(ch, Groups { host: uid, sets: deal(members, n), until, gen });
        regroup(st, ch).await;
        if mins > 0 {
            let st = st.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(mins * 60)).await;
                if GROUPS.remove_if(&ch, |_, g| g.gen == gen).is_some() {
                    regroup(&st, ch).await;
                }
            });
        }
        return;
    }
    let lead = GROUPS.get(&ch).is_some_and(|g| leads(uid, g.host, ctx, &members));
    if !lead {
        return;
    }
    match a {
        "close" => drop(GROUPS.remove(&ch)),
        "say" => {
            let t: String = d["text"].as_str().unwrap_or("").trim().chars().filter(|c| !c.is_control()).take(200).collect();
            if t.is_empty() {
                return;
            }
            if let Err(e) = st.actions.check(&st.db, uid, "activity_chat") {
                return refuse(st, uid, &e.message);
            }
            return st.hub.send_users(&members, &event("VOICE_GROUPS_SAY", json!({"channel_id": ch, "from": uid, "text": t})));
        }
        _ => {
            let Some(mut g) = GROUPS.get_mut(&ch) else { return };
            match a {
                "shuffle" => {
                    let n = g.sets.len();
                    g.sets = deal(members, n);
                }
                "move" => {
                    let who = d["user_id"].as_i64().unwrap_or(uid);
                    let Some(i) = d["i"].as_u64().map(|i| i as usize).filter(|i| *i < g.sets.len()) else { return };
                    if !members.contains(&who) {
                        return;
                    }
                    g.sets.iter_mut().for_each(|s| s.retain(|u| *u != who));
                    g.sets[i].push(who);
                }
                _ => return,
            }
        }
    }
    regroup(st, ch).await;
}

// ------------------------------------------------------------------ Passer l'appel sur un autre appareil

/// Autres appareils du compte ; « en ligne » : Zouplin y est ouvert en ce moment.
async fn devices(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let rows: Vec<(Uuid, Option<String>, Option<String>, chrono::DateTime<chrono::Utc>, bool)> = sqlx::query_as(
        "SELECT s.id, s.client, s.device, s.last_seen, s.ip IS NOT DISTINCT FROM (SELECT ip FROM sessions WHERE id = $2) FROM sessions s
         WHERE s.user_id = $1 AND s.id <> $2 AND NOT s.revoked AND (s.expires_at IS NULL OR s.expires_at > now()) ORDER BY s.last_seen DESC LIMIT 20",
    )
    .bind(u.id)
    .bind(u.session_id)
    .fetch_all(&st.db)
    .await?;
    let mut list: Vec<Value> =
        rows.into_iter().map(|(id, client, device, seen, near)| json!({"id": id, "client": client, "device": device, "last_seen": seen, "same_network": near, "online": st.hub.session_open(u.id, id)})).collect();
    list.sort_by_key(|d| d["online"] != true);
    Ok(Json(json!(list)))
}

async fn hand_off(State(st): State<AppState>, u: AuthUser, Path(session): Path<Uuid>, Json(d): Json<Value>) -> ApiResult<Json<Value>> {
    let ch = current_room(&st, u.id).ok_or_else(|| AppError::bad_request("Vous n'êtes pas dans un appel"))?;
    st.actions.check(&st.db, u.id, "voice_wait")?;
    let ev = event("VOICE_HANDOFF", json!({"channel_id": ch, "muted": d["muted"] == true, "video": d["video"] == true, "users": room_members(&st, ch)}));
    // Seulement un appareil de ce compte : la recherche se fait dans ses propres connexions.
    if session == u.session_id || !st.hub.send_session(u.id, session, &ev) {
        return Err(AppError::conflict("Zouplin n'est pas ouvert sur cet appareil"));
    }
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Arrivées, départs, commandes

pub async fn on_join(st: &AppState, ch: i64, uid: i64) {
    show_priority(st, ch).await;
    if TURNS.contains_key(&ch) {
        show_turn(st, ch, &[uid]);
    }
    let moved = GROUPS.get_mut(&ch).is_some_and(|mut g| {
        if g.sets.iter().any(|s| s.contains(&uid)) {
            return false;
        }
        // En cours de route : dans le groupe le moins rempli.
        if let Some(s) = g.sets.iter_mut().min_by_key(|s| s.len()) {
            s.push(uid);
        }
        true
    });
    if moved {
        regroup(st, ch).await;
    }
    if WAIT.contains_key(&ch) {
        waiters(st, ch).await;
    }
}

pub fn on_leave(st: &AppState, ch: i64, uid: i64, empty: bool) {
    if empty {
        PASS.retain(|k, _| k.0 != ch);
        TURNS.remove(&ch);
        GROUPS.remove(&ch);
    }
    if !TURNS.contains_key(&ch) && !GROUPS.contains_key(&ch) && !WAIT.contains_key(&ch) {
        return;
    }
    // Court délai : une page rechargée ne fait perdre ni sa place ni son groupe.
    let st = st.clone();
    tokio::spawn(async move {
        if !empty {
            tokio::time::sleep(Duration::from_secs(8)).await;
        }
        let members = room_members(&st, ch);
        if members.contains(&uid) {
            return;
        }
        let turn = TURNS.get_mut(&ch).is_some_and(|mut t| {
            let n = t.queue.len();
            t.queue.retain(|q| *q != uid);
            if t.now == Some(uid) {
                t.next();
                return true;
            }
            t.queue.len() != n || t.host == uid
        });
        if turn {
            show_turn(&st, ch, &members);
            arm_turn(&st, ch);
        }
        if let Some(mut g) = GROUPS.get_mut(&ch) {
            g.sets.iter_mut().for_each(|s| s.retain(|u| *u != uid));
        }
        show_groups(&st, ch, &members);
        waiters(&st, ch).await;
    });
}

pub async fn handle(st: &AppState, user: &AuthUser, op: &str, d: &Value) {
    match op {
        "VOICE_UNWAIT" => return drop_waiting(st, user.id, None).await,
        "VOICE_ADMIT" => return admit(st, user.id, d).await,
        _ => {}
    }
    let Some(ch) = current_room(st, user.id) else { return };
    let Ok(ctx) = messaging::channel_ctx(st, user.id, ch).await else { return };
    if op == "VOICE_TURN" {
        turn(st, user.id, ch, &ctx, d);
    } else {
        groups(st, user.id, ch, &ctx, d).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groupes_separes() {
        let ch = -7;
        assert!(together(ch, 1, 2));
        GROUPS.insert(ch, Groups { host: 1, sets: vec![vec![1, 2], vec![3]], until: 0, gen: 0 });
        assert!(together(ch, 1, 2) && !together(ch, 1, 3) && !together(ch, 3, 9));
        GROUPS.remove(&ch);
        let s = deal((1..=8).collect(), 3);
        let mut n: Vec<usize> = s.iter().map(|x| x.len()).collect();
        n.sort();
        assert_eq!(n, vec![2, 3, 3]);
    }

    #[test]
    fn tour_de_parole_suivant() {
        let mut t = Turn { host: 1, secs: 60, cut: true, now: None, until: 0, queue: vec![4, 5], gen: 0 };
        t.next();
        assert_eq!((t.now, t.queue.clone(), t.gen), (Some(4), vec![5], 1));
        t.next();
        t.next();
        assert_eq!((t.now, t.queue.len()), (None, 0));
    }
}
