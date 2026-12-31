//! Tournois d'un serveur : seul ou en équipe, élimination directe ou poules puis finale, de 4 à 64
//! participants. Les deux côtés donnent le score ; s'ils ne sont pas d'accord, l'équipe du serveur tranche.

use axum::{
    extract::{Path, State},
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, Duration, Utc};
use rand::seq::SliceRandom;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{PgConnection, Postgres, Transaction};

use super::{audit, broadcast_server, member_perms, perm, require_perm, top_role_position};
use crate::{
    auth::AuthUser,
    bots::ROLE_MENU_FORBIDDEN,
    error::{ApiResult, AppError},
    messaging::{self, ChannelCtx},
    notifications::{event, notify},
    social::clean,
    state::AppState,
    users::MINI_USER_SQL,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/tournaments", get(list).post(create))
        .route("/tournaments/{tid}", get(show).delete(cancel))
        .route("/tournaments/{tid}/start", post(start_now))
        .route("/tournaments/{tid}/join", post(join).delete(leave))
        .route("/tournament-matches/{mid}", get(show_match))
        .route("/tournament-matches/{mid}/score", post(score))
        .route("/tournament-matches/{mid}/decide", post(decide))
        .route("/tournament-matches/{mid}/thread", post(thread))
}

// ------------------------------------------------------------------ Calendrier des matchs (sans base de données)

/// Nombre de poules pour `n` participants : une puissance de deux, au moins trois personnes par poule.
fn pool_count(n: usize) -> usize {
    let mut p = 1;
    while n / (p * 2) >= 3 {
        p *= 2;
    }
    p
}

/// Ordre d'un tableau de `size` places : 1 rencontre le dernier, et 1 et 2 ne se croisent qu'en finale.
fn bracket_order(size: usize) -> Vec<usize> {
    let mut o = vec![0];
    while o.len() < size {
        let n = o.len() * 2;
        o = o.into_iter().flat_map(|s| [s, n - 1 - s]).collect();
    }
    o
}

/// Premier tour après les poules : le premier d'une poule rencontre le deuxième d'une autre.
fn cross(firsts: &[Option<i64>], seconds: &[Option<i64>]) -> Vec<(Option<i64>, Option<i64>)> {
    let p = firsts.len();
    if p == 1 {
        return vec![(firsts[0], seconds[0])];
    }
    // Poules prises par deux : A1-B2 dans la première moitié du tableau, B1-A2 dans la seconde.
    let mut top = vec![];
    let mut low = vec![];
    for i in (0..p).step_by(2) {
        top.push((firsts[i], seconds[i + 1]));
        low.push((firsts[i + 1], seconds[i]));
    }
    top.extend(low);
    top
}

#[derive(Clone, Copy, Default)]
struct Line {
    points: i64,
    diff: i64,
    scored: i64,
}

// ------------------------------------------------------------------ Lecture

#[derive(sqlx::FromRow, Clone)]
struct Cup {
    id: i64,
    server_id: i64,
    channel_id: i64,
    staff_channel_id: Option<i64>,
    creator_id: Option<i64>,
    name: String,
    format: String,
    team_size: i32,
    places: i32,
    role_id: Option<i64>,
    role_days: Option<i32>,
    status: String,
}
const CUP: &str = "SELECT id, server_id, channel_id, staff_channel_id, creator_id, name, format, team_size, places, role_id, role_days, status FROM tournaments WHERE id = $1";

async fn cup(st: &AppState, uid: i64, tid: i64) -> ApiResult<(Cup, ChannelCtx)> {
    let gone = || AppError::not_found("Ce tournoi n'existe plus");
    let c: Cup = sqlx::query_as(CUP).bind(tid).fetch_optional(&st.db).await?.ok_or_else(gone)?;
    let ctx = messaging::channel_ctx(st, uid, c.channel_id).await.map_err(|_| gone())?;
    Ok((c, ctx))
}

/// Qui gère le tournoi : la personne qui l'a créé tant qu'elle gère les événements, ou l'équipe.
fn manages(ctx: &ChannelCtx) -> bool {
    ctx.can(perm::MANAGE_EVENTS) || ctx.can(perm::MANAGE_SERVER)
}

const ENTRY: &str = "jsonb_build_object('id', e.id, 'name', coalesce(nullif(e.name, ''), (SELECT coalesce(nullif(u.display_name, ''), u.username) FROM users u WHERE u.id = e.captain_id)), 'captain_id', e.captain_id, 'pool', e.pool,
    'members', (SELECT coalesce(jsonb_agg(";

async fn view(st: &AppState, uid: i64, c: &Cup, ctx: &ChannelCtx) -> ApiResult<Value> {
    let mut v: Value = sqlx::query_scalar(&format!(
        "SELECT to_jsonb(t) || jsonb_build_object(
            'channel', (SELECT name FROM channels WHERE id = t.channel_id), 'role', (SELECT name FROM roles WHERE id = t.role_id),
            'entries', (SELECT coalesce(jsonb_agg({ENTRY}{MINI_USER_SQL} ORDER BY u.id), '[]') FROM tournament_members m JOIN users u ON u.id = m.user_id WHERE m.entry_id = e.id)) ORDER BY e.id), '[]') FROM tournament_entries e WHERE e.tournament_id = t.id),
            'matches', (SELECT coalesce(jsonb_agg(to_jsonb(x) - 'tournament_id' ORDER BY x.phase DESC, x.round, x.slot), '[]') FROM tournament_matches x WHERE x.tournament_id = t.id),
            'mine', (SELECT entry_id FROM tournament_members WHERE tournament_id = t.id AND user_id = $2))
         FROM tournaments t WHERE t.id = $1"
    ))
    .bind(c.id)
    .bind(uid)
    .fetch_one(&st.db)
    .await?;
    let manage = manages(ctx);
    v["manage"] = json!(manage);
    if !manage {
        v["staff_channel_id"] = Value::Null;
        // Le score proposé par l'adversaire se lit seulement par les deux côtés et l'équipe.
        let mine = v["mine"].clone();
        for m in v["matches"].as_array_mut().into_iter().flatten() {
            if mine.is_null() || (m["a_id"] != mine && m["b_id"] != mine) {
                m["a_says"] = Value::Null;
                m["b_says"] = Value::Null;
            }
        }
    }
    Ok(v)
}

async fn show(State(st): State<AppState>, u: AuthUser, Path(tid): Path<i64>) -> ApiResult<Json<Value>> {
    let (c, ctx) = cup(&st, u.id, tid).await?;
    Ok(Json(view(&st, u.id, &c, &ctx).await?))
}

/// Carte « à trancher » : le tournoi, vu par la personne qui la lit.
async fn show_match(State(st): State<AppState>, u: AuthUser, Path(mid): Path<i64>) -> ApiResult<Json<Value>> {
    let (_, c, ctx) = of_match(&st, u.id, mid).await?;
    Ok(Json(view(&st, u.id, &c, &ctx).await?))
}

async fn list(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Non membre"))?;
    Ok(Json(
        sqlx::query_scalar(
            "SELECT coalesce(jsonb_agg(x.v), '[]') FROM (SELECT jsonb_build_object('id', t.id, 'name', t.name, 'game', t.game, 'status', t.status, 'starts_at', t.starts_at, 'places', t.places, 'team_size', t.team_size,
                'entries', (SELECT count(*) FROM tournament_entries e WHERE e.tournament_id = t.id)) AS v
               FROM tournaments t WHERE t.server_id = $1 AND t.status <> 'cancelled' AND channel_perms($1, t.channel_id, $2) & 1 <> 0 ORDER BY (t.status = 'done'), t.starts_at DESC LIMIT 30) x",
        )
        .bind(id)
        .bind(u.id)
        .fetch_one(&st.db)
        .await?,
    ))
}

async fn changed(st: &AppState, c: &Cup) {
    // Un tournoi reste visible de ceux qui voient son salon.
    if let Ok(ids) = super::channel_audience(st, c.server_id, Some(c.channel_id)).await {
        st.hub.send_users(&ids, &event("CARD_UPDATE", json!({"kind": "tournament", "id": c.id})));
    }
}

// ------------------------------------------------------------------ Création et inscriptions

#[derive(Deserialize)]
struct Create {
    name: String,
    #[serde(default)]
    game: String,
    format: String,
    team_size: i32,
    places: i32,
    closes_at: DateTime<Utc>,
    starts_at: DateTime<Utc>,
    channel_id: i64,
    staff_channel_id: Option<i64>,
    role_id: Option<i64>,
    role_days: Option<i32>,
}

async fn create(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Create>) -> ApiResult<Json<Value>> {
    let p = require_perm(&st, id, u.id, perm::MANAGE_EVENTS).await?;
    let ctx = messaging::channel_ctx(&st, u.id, r.channel_id).await?;
    if ctx.server_id != Some(id) || ctx.kind != "text" || ctx.ticket_owner.is_some() || !manages(&ctx) {
        return Err(AppError::bad_request("Choisissez un salon texte de ce serveur"));
    }
    let (name, game) = (clean(&r.name, 60), clean(&r.game, 60));
    if name.is_empty() || !matches!(r.format.as_str(), "direct" | "pools") || !(1..=6).contains(&r.team_size) || !(4..=64).contains(&r.places) {
        return Err(AppError::bad_request("Donnez un nom, un format et de 4 à 64 places"));
    }
    let now = Utc::now();
    if r.closes_at < now + Duration::minutes(4) || r.starts_at < r.closes_at || r.starts_at > now + Duration::days(180) {
        return Err(AppError::bad_request("Les inscriptions se terminent avant le début, dans les 180 prochains jours"));
    }
    if let Some(sc) = r.staff_channel_id {
        if messaging::announce_channel(&st, id, Some(sc), u.id).await.is_none() {
            return Err(AppError::forbidden("Vous ne pouvez pas écrire dans le salon de l'équipe choisi"));
        }
    }
    if let Some(rid) = r.role_id {
        // Même droit que pour donner ce rôle à la main, et jamais un rôle qui donne du pouvoir.
        if p & perm::MANAGE_ROLES == 0 {
            return Err(AppError::forbidden("Il faut la permission « Gérer les rôles » pour offrir un rôle"));
        }
        let top = top_role_position(&st, id, u.id).await?;
        let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM roles WHERE id = $1 AND server_id = $2 AND NOT is_default AND position < $3 AND permissions & $4 = 0)")
            .bind(rid)
            .bind(id)
            .bind(top)
            .bind(ROLE_MENU_FORBIDDEN)
            .fetch_one(&st.db)
            .await?;
        if !ok {
            return Err(AppError::forbidden("Ce rôle ne peut pas être offert : il donne des droits, ou il est au-dessus du vôtre"));
        }
    }
    if r.role_days.is_some_and(|d| !(1..=365).contains(&d)) {
        return Err(AppError::bad_request("Durée du rôle : de 1 à 365 jours"));
    }
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM tournaments WHERE server_id = $1 AND status IN ('open', 'running')").bind(id).fetch_one(&st.db).await?;
    if n >= 10 {
        return Err(AppError::bad_request("10 tournois en cours au maximum"));
    }
    crate::features::automod::check(&st, &u, &ctx, &format!("{name}\n{game}")).await?;
    let tid: i64 = sqlx::query_scalar(
        "INSERT INTO tournaments (server_id, channel_id, staff_channel_id, creator_id, name, game, format, team_size, places, closes_at, starts_at, role_id, role_days)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id",
    )
    .bind(id)
    .bind(r.channel_id)
    .bind(r.staff_channel_id)
    .bind(u.id)
    .bind(&name)
    .bind(&game)
    .bind(&r.format)
    .bind(r.team_size)
    .bind(r.places)
    .bind(r.closes_at)
    .bind(r.starts_at)
    .bind(r.role_id)
    .bind(r.role_days)
    .fetch_one(&st.db)
    .await?;
    if let Err(e) = crate::social::post_card(&st, &u, &ctx, "tournament", format!("[[tournament:{tid}]]")).await {
        let _ = sqlx::query("DELETE FROM tournaments WHERE id = $1").bind(tid).execute(&st.db).await;
        return Err(e);
    }
    audit(&st, id, u.id, "tournament_create", "tournament", Some(tid), json!({"name": name})).await;
    show(State(st), u, Path(tid)).await
}

#[derive(Deserialize)]
struct Join {
    /// Créer une équipe (ou jouer seul), ou en rejoindre une.
    entry_id: Option<i64>,
    #[serde(default)]
    name: String,
}

async fn join(State(st): State<AppState>, u: AuthUser, Path(tid): Path<i64>, Json(r): Json<Join>) -> ApiResult<Json<Value>> {
    let (c, ctx) = cup(&st, u.id, tid).await?;
    messaging::server_write_guard(&st, c.server_id, u.id).await?;
    st.actions.check(&st.db, u.id, "tournament")?;
    let name = if c.team_size > 1 { clean(&r.name, 32) } else { String::new() };
    if c.team_size > 1 && r.entry_id.is_none() {
        if name.len() < 2 {
            return Err(AppError::bad_request("Donnez un nom à votre équipe"));
        }
        crate::features::automod::check(&st, &u, &ctx, &name).await?;
    }
    let mut tx = st.db.begin().await?;
    // Verrou : la dernière place n'est prise qu'une fois.
    let (status, open): (String, bool) = sqlx::query_as("SELECT status, closes_at > now() FROM tournaments WHERE id = $1 FOR UPDATE").bind(tid).fetch_one(&mut *tx).await?;
    if status != "open" || !open {
        return Err(AppError::bad_request("Les inscriptions sont terminées"));
    }
    let already: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM tournament_members WHERE tournament_id = $1 AND user_id = $2)").bind(tid).bind(u.id).fetch_one(&mut *tx).await?;
    if already {
        return Err(AppError::conflict("Vous êtes déjà inscrit"));
    }
    let eid: i64 = match r.entry_id {
        Some(e) => {
            let n: Option<i64> = sqlx::query_scalar("SELECT (SELECT count(*) FROM tournament_members WHERE entry_id = e.id) FROM tournament_entries e WHERE e.id = $1 AND e.tournament_id = $2").bind(e).bind(tid).fetch_optional(&mut *tx).await?;
            if n.ok_or_else(|| AppError::not_found("Cette équipe n'existe plus"))? >= c.team_size as i64 {
                return Err(AppError::conflict("Cette équipe est complète"));
            }
            e
        }
        None => {
            let n: i64 = sqlx::query_scalar("SELECT count(*) FROM tournament_entries WHERE tournament_id = $1").bind(tid).fetch_one(&mut *tx).await?;
            if n >= c.places as i64 {
                return Err(AppError::conflict("Il n'y a plus de place"));
            }
            sqlx::query_scalar("INSERT INTO tournament_entries (tournament_id, name, captain_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id")
                .bind(tid)
                .bind(&name)
                .bind(u.id)
                .fetch_optional(&mut *tx)
                .await?
                .ok_or_else(|| AppError::conflict("Une équipe porte déjà ce nom"))?
        }
    };
    sqlx::query("INSERT INTO tournament_members (tournament_id, user_id, entry_id) VALUES ($1,$2,$3)").bind(tid).bind(u.id).bind(eid).execute(&mut *tx).await?;
    tx.commit().await?;
    changed(&st, &c).await;
    Ok(Json(view(&st, u.id, &c, &ctx).await?))
}

async fn leave(State(st): State<AppState>, u: AuthUser, Path(tid): Path<i64>) -> ApiResult<Json<Value>> {
    let (c, ctx) = cup(&st, u.id, tid).await?;
    let mut tx = st.db.begin().await?;
    let status: String = sqlx::query_scalar("SELECT status FROM tournaments WHERE id = $1 FOR UPDATE").bind(tid).fetch_one(&mut *tx).await?;
    if status != "open" {
        return Err(AppError::bad_request("Le tournoi a commencé : prévenez l'équipe du serveur"));
    }
    let eid: Option<i64> = sqlx::query_scalar("DELETE FROM tournament_members WHERE tournament_id = $1 AND user_id = $2 RETURNING entry_id").bind(tid).bind(u.id).fetch_optional(&mut *tx).await?;
    if let Some(e) = eid {
        // Équipe vide : supprimée. Sinon, une autre personne en devient responsable.
        sqlx::query("DELETE FROM tournament_entries e WHERE e.id = $1 AND NOT EXISTS(SELECT 1 FROM tournament_members WHERE entry_id = e.id)").bind(e).execute(&mut *tx).await?;
        sqlx::query("UPDATE tournament_entries e SET captain_id = (SELECT min(user_id) FROM tournament_members WHERE entry_id = e.id) WHERE e.id = $1 AND e.captain_id = $2").bind(e).bind(u.id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    changed(&st, &c).await;
    Ok(Json(view(&st, u.id, &c, &ctx).await?))
}

async fn cancel(State(st): State<AppState>, u: AuthUser, Path(tid): Path<i64>) -> ApiResult<Json<Value>> {
    let (c, ctx) = cup(&st, u.id, tid).await?;
    if !manages(&ctx) {
        return Err(AppError::forbidden("Seule l'équipe du serveur peut annuler un tournoi"));
    }
    sqlx::query("UPDATE tournaments SET status = 'cancelled', finished_at = now() WHERE id = $1 AND status IN ('open', 'running')").bind(tid).execute(&st.db).await?;
    audit(&st, c.server_id, u.id, "tournament_cancel", "tournament", Some(tid), json!({"name": c.name})).await;
    changed(&st, &c).await;
    Ok(Json(json!({"ok": true})))
}

// ------------------------------------------------------------------ Déroulement

async fn start_now(State(st): State<AppState>, u: AuthUser, Path(tid): Path<i64>) -> ApiResult<Json<Value>> {
    let (c, ctx) = cup(&st, u.id, tid).await?;
    if !manages(&ctx) {
        return Err(AppError::forbidden("Seule l'équipe du serveur peut lancer le tournoi"));
    }
    begin(&st, &c).await?;
    let (c, ctx) = cup(&st, u.id, tid).await?;
    Ok(Json(view(&st, u.id, &c, &ctx).await?))
}

async fn add_match(tx: &mut PgConnection, tid: i64, phase: &str, round: usize, slot: usize, a: Option<i64>, b: Option<i64>) -> ApiResult<()> {
    sqlx::query("INSERT INTO tournament_matches (tournament_id, phase, round, slot, a_id, b_id, status) VALUES ($1,$2,$3,$4,$5,$6, CASE WHEN $5::bigint IS NOT NULL AND $6::bigint IS NOT NULL THEN 'ready' ELSE 'waiting' END)")
        .bind(tid)
        .bind(phase)
        .bind(round as i32)
        .bind(slot as i32)
        .bind(a)
        .bind(b)
        .execute(&mut *tx)
        .await?;
    Ok(())
}

/// Tableau final : tous les tours sont créés, puis les places sans adversaire passent au tour suivant.
async fn bracket(tx: &mut Transaction<'_, Postgres>, tid: i64, first: Vec<(Option<i64>, Option<i64>)>) -> ApiResult<()> {
    let mut n = first.len();
    for (slot, (a, b)) in first.iter().enumerate() {
        add_match(tx, tid, "final", 0, slot, *a, *b).await?;
    }
    let mut round = 1;
    while n > 1 {
        n /= 2;
        for slot in 0..n {
            add_match(tx, tid, "final", round, slot, None, None).await?;
        }
        round += 1;
    }
    for (slot, (a, b)) in first.into_iter().enumerate() {
        if let (Some(w), None) | (None, Some(w)) = (a, b) {
            sqlx::query("UPDATE tournament_matches SET status = 'done', winner_id = $3 WHERE tournament_id = $1 AND phase = 'final' AND round = 0 AND slot = $2").bind(tid).bind(slot as i32).bind(w).execute(&mut **tx).await?;
            advance(tx, tid, 0, slot as i32, w).await?;
        }
    }
    Ok(())
}

/// Place le gagnant d'un match au tour suivant. Renvoie `true` si c'était la finale.
async fn advance(tx: &mut PgConnection, tid: i64, round: i32, slot: i32, winner: i64) -> ApiResult<bool> {
    let col = if slot % 2 == 0 { "a_id" } else { "b_id" };
    let n = sqlx::query(&format!(
        "UPDATE tournament_matches SET {col} = $4, status = CASE WHEN (CASE WHEN $5 THEN b_id ELSE a_id END) IS NOT NULL THEN 'ready' ELSE 'waiting' END
          WHERE tournament_id = $1 AND phase = 'final' AND round = $2 AND slot = $3"
    ))
    .bind(tid)
    .bind(round + 1)
    .bind(slot / 2)
    .bind(winner)
    .bind(slot % 2 == 0)
    .execute(&mut *tx)
    .await?;
    Ok(n.rows_affected() == 0)
}

async fn begin(st: &AppState, c: &Cup) -> ApiResult<()> {
    let mut tx = st.db.begin().await?;
    let status: String = sqlx::query_scalar("SELECT status FROM tournaments WHERE id = $1 FOR UPDATE").bind(c.id).fetch_one(&mut *tx).await?;
    if status != "open" {
        return Err(AppError::conflict("Ce tournoi a déjà commencé"));
    }
    // Les personnes parties du serveur entre-temps ne jouent pas.
    sqlx::query("DELETE FROM tournament_members m WHERE m.tournament_id = $1 AND NOT EXISTS(SELECT 1 FROM server_members s WHERE s.server_id = $2 AND s.user_id = m.user_id)").bind(c.id).bind(c.server_id).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM tournament_entries e WHERE e.tournament_id = $1 AND NOT EXISTS(SELECT 1 FROM tournament_members WHERE entry_id = e.id)").bind(c.id).execute(&mut *tx).await?;
    let mut ids: Vec<i64> = sqlx::query_scalar("SELECT id FROM tournament_entries WHERE tournament_id = $1").bind(c.id).fetch_all(&mut *tx).await?;
    if ids.len() < 4 {
        return Err(AppError::bad_request("Il faut au moins 4 participants pour commencer"));
    }
    ids.shuffle(&mut rand::thread_rng());
    if c.format == "pools" {
        let p = pool_count(ids.len());
        let mut pools: Vec<Vec<i64>> = vec![vec![]; p];
        for (i, e) in ids.iter().enumerate() {
            pools[i % p].push(*e);
        }
        for (i, pool) in pools.iter().enumerate() {
            sqlx::query("UPDATE tournament_entries SET pool = $2 WHERE id = ANY($1)").bind(pool).bind(i as i32).execute(&mut *tx).await?;
            let mut slot = 0;
            for a in 0..pool.len() {
                for b in a + 1..pool.len() {
                    add_match(&mut tx, c.id, "pool", i, slot, Some(pool[a]), Some(pool[b])).await?;
                    slot += 1;
                }
            }
        }
    } else {
        let size = ids.len().next_power_of_two();
        let o = bracket_order(size);
        let first = o.chunks(2).map(|x| (ids.get(x[0]).copied(), ids.get(x[1]).copied())).collect();
        bracket(&mut tx, c.id, first).await?;
    }
    sqlx::query("UPDATE tournaments SET status = 'running', closes_at = least(closes_at, now()) WHERE id = $1").bind(c.id).execute(&mut *tx).await?;
    tx.commit().await?;
    changed(st, c).await;
    let players: Vec<i64> = sqlx::query_scalar("SELECT user_id FROM tournament_members WHERE tournament_id = $1").bind(c.id).fetch_all(&st.db).await?;
    tell(st, c, &players, &format!("« {} » commence : votre premier match vous attend.", c.name)).await;
    Ok(())
}

async fn tell(st: &AppState, c: &Cup, who: &[i64], text: &str) {
    let name: String = sqlx::query_scalar("SELECT name FROM servers WHERE id = $1").bind(c.server_id).fetch_one(&st.db).await.unwrap_or_default();
    // Seulement les personnes qui voient encore le salon du tournoi.
    let ok = super::channel_audience(st, c.server_id, Some(c.channel_id)).await.unwrap_or_default();
    for uid in who.iter().filter(|u| ok.contains(u)) {
        notify(st, *uid, "server_notice", json!({"server_id": c.server_id, "server_name": name, "channel_id": c.channel_id, "tournament_id": c.id, "text": text})).await;
    }
}

#[derive(sqlx::FromRow)]
struct Match {
    id: i64,
    tournament_id: i64,
    phase: String,
    round: i32,
    slot: i32,
    a_id: Option<i64>,
    b_id: Option<i64>,
    a_says: Option<Vec<i32>>,
    b_says: Option<Vec<i32>>,
    status: String,
    thread_id: Option<i64>,
}
const MATCH: &str = "SELECT id, tournament_id, phase, round, slot, a_id, b_id, a_says, b_says, status, thread_id FROM tournament_matches WHERE id = $1";

async fn of_match(st: &AppState, uid: i64, mid: i64) -> ApiResult<(Match, Cup, ChannelCtx)> {
    let m: Match = sqlx::query_as(MATCH).bind(mid).fetch_optional(&st.db).await?.ok_or_else(|| AppError::not_found("Ce match n'existe plus"))?;
    let (c, ctx) = cup(st, uid, m.tournament_id).await?;
    Ok((m, c, ctx))
}

async fn entry_of(st: &AppState, tid: i64, uid: i64) -> ApiResult<Option<i64>> {
    Ok(sqlx::query_scalar("SELECT entry_id FROM tournament_members WHERE tournament_id = $1 AND user_id = $2").bind(tid).bind(uid).fetch_optional(&st.db).await?)
}

async fn names(st: &AppState, m: &Match) -> ApiResult<(String, String)> {
    let q = "SELECT coalesce(nullif(e.name, ''), nullif(u.display_name, ''), u.username) FROM tournament_entries e JOIN users u ON u.id = e.captain_id WHERE e.id = $1";
    let a: Option<String> = sqlx::query_scalar(q).bind(m.a_id).fetch_optional(&st.db).await?;
    let b: Option<String> = sqlx::query_scalar(q).bind(m.b_id).fetch_optional(&st.db).await?;
    Ok((a.unwrap_or_default(), b.unwrap_or_default()))
}

#[derive(Deserialize)]
struct Score {
    a: i32,
    b: i32,
}

async fn score(State(st): State<AppState>, u: AuthUser, Path(mid): Path<i64>, Json(r): Json<Score>) -> ApiResult<Json<Value>> {
    let (m, c, ctx) = of_match(&st, u.id, mid).await?;
    messaging::server_write_guard(&st, c.server_id, u.id).await?;
    st.actions.check(&st.db, u.id, "tournament")?;
    let mine = entry_of(&st, c.id, u.id).await?;
    let side_a = mine.is_some() && mine == m.a_id;
    if !side_a && (mine.is_none() || mine != m.b_id) {
        return Err(AppError::forbidden("Seules les personnes de ce match donnent son score"));
    }
    if !(0..=999).contains(&r.a) || !(0..=999).contains(&r.b) || (r.a == r.b && m.phase == "final") {
        return Err(AppError::bad_request("Score invalide : il faut un gagnant dans le tableau final"));
    }
    let mut tx = st.db.begin().await?;
    let running: bool = sqlx::query_scalar("SELECT status = 'running' FROM tournaments WHERE id = $1 FOR UPDATE").bind(c.id).fetch_one(&mut *tx).await?;
    let m: Match = sqlx::query_as(MATCH).bind(mid).fetch_one(&mut *tx).await?;
    if !running || m.status != "ready" {
        return Err(AppError::conflict("Le score de ce match ne peut plus changer"));
    }
    let said = vec![r.a, r.b];
    let other = if side_a { m.b_says.clone() } else { m.a_says.clone() };
    sqlx::query(&format!("UPDATE tournament_matches SET {} = $2, said_at = coalesce(said_at, now()) WHERE id = $1", if side_a { "a_says" } else { "b_says" })).bind(mid).bind(&said).execute(&mut *tx).await?;
    let mut after = None;
    let mut fight = false;
    match other {
        Some(o) if o == said => after = Some(close(&mut tx, &c, &m, r.a, r.b, None).await?),
        Some(_) => {
            sqlx::query("UPDATE tournament_matches SET status = 'dispute' WHERE id = $1").bind(mid).execute(&mut *tx).await?;
            fight = true;
        }
        None => {}
    }
    tx.commit().await?;
    if fight {
        dispute(&st, &c, &m).await;
    }
    if let Some(e) = after {
        follow(&st, &c, e).await;
    }
    changed(&st, &c).await;
    Ok(Json(view(&st, u.id, &c, &ctx).await?))
}

/// Scores différents, ou sans réponse de l'autre côté : l'équipe du serveur est prévenue.
async fn dispute(st: &AppState, c: &Cup, m: &Match) {
    let (a, b) = names(st, m).await.unwrap_or_default();
    let _ = crate::moderation::reports::alert_team(st, c.server_id, &format!("« {} » : le score de {a} contre {b} est à trancher.", c.name), "tournaments", &[]).await;
    if let Some(ch) = c.staff_channel_id {
        let _ = messaging::post_system_message(st, ch, &format!("[[match:{}]]", m.id), vec![]).await;
    }
}

/// Ce qui arrive après un match terminé.
enum After {
    Next(Vec<i64>),
    Won(i64),
    Nothing,
}

async fn close(tx: &mut Transaction<'_, Postgres>, c: &Cup, m: &Match, a: i32, b: i32, winner: Option<i64>) -> ApiResult<After> {
    let w = winner.or(match a.cmp(&b) {
        std::cmp::Ordering::Greater => m.a_id,
        std::cmp::Ordering::Less => m.b_id,
        _ => None,
    });
    sqlx::query("UPDATE tournament_matches SET status = 'done', a_score = $2, b_score = $3, winner_id = $4 WHERE id = $1").bind(m.id).bind(a).bind(b).bind(w).execute(&mut **tx).await?;
    if m.phase == "final" {
        let w = w.ok_or_else(|| AppError::bad_request("Il faut un gagnant"))?;
        if advance(tx, c.id, m.round, m.slot, w).await? {
            sqlx::query("UPDATE tournaments SET status = 'done', winner_id = $2, finished_at = now() WHERE id = $1").bind(c.id).bind(w).execute(&mut **tx).await?;
            return Ok(After::Won(w));
        }
        let next: Option<(Option<i64>, Option<i64>)> = sqlx::query_as("SELECT a_id, b_id FROM tournament_matches WHERE tournament_id = $1 AND phase = 'final' AND round = $2 AND slot = $3 AND status = 'ready'")
            .bind(c.id)
            .bind(m.round + 1)
            .bind(m.slot / 2)
            .fetch_optional(&mut **tx)
            .await?;
        return Ok(next.map_or(After::Nothing, |(a, b)| After::Next([a, b].into_iter().flatten().collect())));
    }
    // Poules : le tableau final se crée après le dernier match.
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM tournament_matches WHERE tournament_id = $1 AND phase = 'pool' AND status <> 'done'").bind(c.id).fetch_one(&mut **tx).await?;
    if left > 0 {
        return Ok(After::Nothing);
    }
    let ranked = standings(tx, c.id).await?;
    let get = |i: usize| ranked.iter().map(|p| p.get(i).copied()).collect::<Vec<_>>();
    let first = cross(&get(0), &get(1));
    let who = first.iter().flat_map(|(a, b)| [*a, *b]).flatten().collect();
    bracket(tx, c.id, first).await?;
    Ok(After::Next(who))
}

/// Classement de chaque poule : 3 points par victoire, 1 par égalité, puis l'écart et les points marqués.
async fn standings(tx: &mut PgConnection, tid: i64) -> ApiResult<Vec<Vec<i64>>> {
    let entries: Vec<(i64, i32)> = sqlx::query_as("SELECT id, pool FROM tournament_entries WHERE tournament_id = $1 AND pool IS NOT NULL ORDER BY id").bind(tid).fetch_all(&mut *tx).await?;
    type Played = (Option<i64>, Option<i64>, Option<i32>, Option<i32>, Option<i64>);
    let played: Vec<Played> = sqlx::query_as("SELECT a_id, b_id, a_score, b_score, winner_id FROM tournament_matches WHERE tournament_id = $1 AND phase = 'pool' AND status = 'done'").bind(tid).fetch_all(&mut *tx).await?;
    let mut lines: std::collections::HashMap<i64, Line> = entries.iter().map(|e| (e.0, Line::default())).collect();
    for (a, b, sa, sb, w) in played {
        let (sa, sb) = (sa.unwrap_or(0) as i64, sb.unwrap_or(0) as i64);
        for (who, us, them) in [(a, sa, sb), (b, sb, sa)] {
            if let Some(l) = who.and_then(|w| lines.get_mut(&w)) {
                l.points += if w.is_none() { 1 } else if w == who { 3 } else { 0 };
                l.diff += us - them;
                l.scored += us;
            }
        }
    }
    let n = entries.iter().map(|e| e.1).max().unwrap_or(0) as usize + 1;
    let mut pools = vec![vec![]; n];
    for (e, p) in entries {
        pools[p as usize].push(e);
    }
    for p in &mut pools {
        p.sort_by_key(|e| {
            let l = lines[e];
            (-l.points, -l.diff, -l.scored, *e)
        });
    }
    Ok(pools)
}

async fn follow(st: &AppState, c: &Cup, a: After) {
    let players = |ids: Vec<i64>| async move { sqlx::query_scalar::<_, i64>("SELECT user_id FROM tournament_members WHERE entry_id = ANY($1)").bind(ids).fetch_all(&st.db).await.unwrap_or_default() };
    match a {
        After::Nothing => {}
        After::Next(ids) => tell(st, c, &players(ids).await, &format!("« {} » : votre prochain match est prêt.", c.name)).await,
        After::Won(w) => {
            let who = players(vec![w]).await;
            if let Err(e) = prize(st, c, &who).await {
                tracing::warn!("récompense du tournoi {} : {e:?}", c.id);
            }
            tell(st, c, &who, &format!("Vous gagnez « {} ». Félicitations !", c.name)).await;
        }
    }
}

/// Rôle du gagnant. Les droits sont revérifiés : le rôle a pu changer depuis la création.
async fn prize(st: &AppState, c: &Cup, who: &[i64]) -> ApiResult<()> {
    let (Some(rid), Some(by)) = (c.role_id, c.creator_id) else { return Ok(()) };
    if member_perms(st, c.server_id, by).await?.unwrap_or(0) & perm::MANAGE_ROLES == 0 {
        return Ok(());
    }
    let top = top_role_position(st, c.server_id, by).await?;
    let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM roles WHERE id = $1 AND server_id = $2 AND NOT is_default AND position < $3 AND permissions & $4 = 0)").bind(rid).bind(c.server_id).bind(top).bind(ROLE_MENU_FORBIDDEN).fetch_one(&st.db).await?;
    if !ok {
        return Ok(());
    }
    for uid in who {
        let n = sqlx::query("INSERT INTO member_roles (server_id, user_id, role_id) SELECT $1,$2,$3 WHERE EXISTS(SELECT 1 FROM server_members WHERE server_id = $1 AND user_id = $2) ON CONFLICT DO NOTHING")
            .bind(c.server_id)
            .bind(uid)
            .bind(rid)
            .execute(&st.db)
            .await?
            .rows_affected();
        if n == 0 {
            continue;
        }
        if let Some(d) = c.role_days {
            sqlx::query("INSERT INTO role_expiries (server_id, user_id, role_id, expires_at) VALUES ($1,$2,$3, now() + make_interval(days => $4)) ON CONFLICT (server_id, user_id, role_id) DO UPDATE SET expires_at = EXCLUDED.expires_at")
                .bind(c.server_id)
                .bind(uid)
                .bind(rid)
                .bind(d)
                .execute(&st.db)
                .await?;
        }
        audit(st, c.server_id, by, "role_give", "user", Some(*uid), json!({"role_id": rid, "tournament": c.name})).await;
        broadcast_server(st, c.server_id, event("MEMBER_UPDATE", json!({"server_id": c.server_id, "user_id": uid}))).await;
    }
    Ok(())
}

#[derive(Deserialize)]
struct Decide {
    /// `a`, `b` ou `replay`.
    result: String,
}

async fn decide(State(st): State<AppState>, u: AuthUser, Path(mid): Path<i64>, Json(r): Json<Decide>) -> ApiResult<Json<Value>> {
    let (_, c, ctx) = of_match(&st, u.id, mid).await?;
    if !manages(&ctx) {
        return Err(AppError::forbidden("Seule l'équipe du serveur peut trancher"));
    }
    let mut tx = st.db.begin().await?;
    let running: bool = sqlx::query_scalar("SELECT status = 'running' FROM tournaments WHERE id = $1 FOR UPDATE").bind(c.id).fetch_one(&mut *tx).await?;
    let m: Match = sqlx::query_as(MATCH).bind(mid).fetch_one(&mut *tx).await?;
    if !running || !matches!(m.status.as_str(), "ready" | "dispute") {
        return Err(AppError::conflict("Ce match est déjà terminé"));
    }
    let after = match r.result.as_str() {
        "replay" => {
            sqlx::query("UPDATE tournament_matches SET status = 'ready', a_says = NULL, b_says = NULL, said_at = NULL WHERE id = $1").bind(mid).execute(&mut *tx).await?;
            After::Next([m.a_id, m.b_id].into_iter().flatten().collect())
        }
        s @ ("a" | "b") => {
            let (own, other, w) = if s == "a" { (&m.a_says, &m.b_says, m.a_id) } else { (&m.b_says, &m.a_says, m.b_id) };
            // Score du côté retenu s'il en donne bien la victoire, sinon 1 à 0.
            let wins = |v: &&Vec<i32>| if s == "a" { v[0] > v[1] } else { v[1] > v[0] };
            let pair = own.as_ref().filter(wins).or(other.as_ref().filter(wins)).map(|v| (v[0], v[1])).unwrap_or(if s == "a" { (1, 0) } else { (0, 1) });
            close(&mut tx, &c, &m, pair.0, pair.1, w).await?
        }
        _ => return Err(AppError::bad_request("Décision inconnue")),
    };
    tx.commit().await?;
    audit(&st, c.server_id, u.id, "tournament_decide", "tournament", Some(c.id), json!({"match": mid, "result": r.result})).await;
    follow(&st, &c, after).await;
    changed(&st, &c).await;
    Ok(Json(view(&st, u.id, &c, &ctx).await?))
}

/// Fil de discussion d'un match, créé à la première demande.
async fn thread(State(st): State<AppState>, u: AuthUser, Path(mid): Path<i64>) -> ApiResult<Json<Value>> {
    let (m, c, ctx) = of_match(&st, u.id, mid).await?;
    if let Some(t) = m.thread_id {
        return Ok(Json(json!({"thread_id": t, "channel_id": c.channel_id})));
    }
    let mine = entry_of(&st, c.id, u.id).await?;
    if !manages(&ctx) && (mine.is_none() || (mine != m.a_id && mine != m.b_id)) {
        return Err(AppError::forbidden("Ce fil n'est pas encore ouvert"));
    }
    messaging::server_write_guard(&st, c.server_id, u.id).await?;
    st.actions.check(&st.db, u.id, "tournament")?;
    if m.a_id.is_none() || m.b_id.is_none() || c.status != "running" {
        return Err(AppError::bad_request("Ce match n'est pas encore prêt"));
    }
    // Une seule personne crée le fil, même si les deux appuient en même temps.
    let mut tx = st.db.begin().await?;
    let t: Option<i64> = sqlx::query_scalar("SELECT thread_id FROM tournament_matches WHERE id = $1 FOR UPDATE").bind(mid).fetch_one(&mut *tx).await?;
    let tid = match t {
        Some(t) => t,
        None => {
            let (a, b) = names(&st, &m).await?;
            let title = format!("{a} contre {b}");
            let msg = messaging::post_system_message_id(&st, c.channel_id, &format!("{} : {}", c.name, crate::webhooks::neutralize_tokens(&title)), vec![]).await?;
            let th = messaging::make_thread(&st, &ctx, msg, u.id, &title.chars().take(80).collect::<String>(), Some(168)).await?;
            let t = th["id"].as_i64().unwrap_or_default();
            sqlx::query("UPDATE tournament_matches SET thread_id = $2 WHERE id = $1").bind(mid).bind(t).execute(&mut *tx).await?;
            t
        }
    };
    tx.commit().await?;
    changed(&st, &c).await;
    Ok(Json(json!({"thread_id": tid, "channel_id": c.channel_id})))
}

/// Toutes les minutes : départs, et scores restés sans réponse pendant 24 heures.
pub async fn tick(st: &AppState) {
    let due: Vec<Cup> = sqlx::query_as(&CUP.replace("WHERE id = $1", "WHERE status = 'open' AND starts_at <= now() LIMIT 20")).fetch_all(&st.db).await.unwrap_or_default();
    for c in due {
        if begin(st, &c).await.is_err() {
            // Pas assez de monde : annulé, et les personnes inscrites sont prévenues.
            let _ = sqlx::query("UPDATE tournaments SET status = 'cancelled', finished_at = now() WHERE id = $1 AND status = 'open'").bind(c.id).execute(&st.db).await;
            let who: Vec<i64> = sqlx::query_scalar("SELECT user_id FROM tournament_members WHERE tournament_id = $1").bind(c.id).fetch_all(&st.db).await.unwrap_or_default();
            tell(st, &c, &who, &format!("« {} » est annulé : il faut au moins 4 participants.", c.name)).await;
            changed(st, &c).await;
        }
    }
    let late: Vec<i64> = sqlx::query_scalar(
        "UPDATE tournament_matches m SET status = 'dispute' FROM tournaments t WHERE t.id = m.tournament_id AND t.status = 'running' AND m.status = 'ready' AND m.said_at < now() - interval '24 hours' RETURNING m.id",
    )
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    for mid in late {
        let Ok(m) = sqlx::query_as::<_, Match>(MATCH).bind(mid).fetch_one(&st.db).await else { continue };
        let Ok(c) = sqlx::query_as::<_, Cup>(CUP).bind(m.tournament_id).fetch_one(&st.db).await else { continue };
        dispute(st, &c, &m).await;
        changed(st, &c).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn poules_et_tableau() {
        assert_eq!([4, 5, 6, 11, 12, 16, 24, 64].map(pool_count), [1, 1, 2, 2, 4, 4, 8, 16]);
        assert_eq!(bracket_order(8), vec![0, 7, 3, 4, 1, 6, 2, 5]);
        // Chaque place apparaît une fois, et deux places vides ne se rencontrent jamais au premier tour.
        for n in 4..=64usize {
            let size = n.next_power_of_two();
            let o = bracket_order(size);
            assert_eq!(o.iter().collect::<std::collections::HashSet<_>>().len(), size);
            assert!(o.chunks(2).all(|x| x[0] < n || x[1] < n), "{n} participants");
        }
    }

    #[test]
    fn apres_les_poules_on_ne_rejoue_pas_sa_poule() {
        let f: Vec<_> = (0..4).map(|i| Some(i * 10)).collect();
        let s: Vec<_> = (0..4).map(|i| Some(i * 10 + 1)).collect();
        let x = cross(&f, &s);
        assert_eq!(x.len(), 4);
        assert!(x.iter().all(|(a, b)| a.unwrap() / 10 != b.unwrap() / 10));
        assert_eq!(cross(&f[..1], &s[..1]), vec![(Some(0), Some(1))]);
    }
}
