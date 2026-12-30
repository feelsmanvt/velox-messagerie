//! Rôles donnés pour une durée, et rôles automatiques (ancienneté ou jours actifs).
//!
//! Un jour actif compte dès le premier message ou les premières minutes en vocal : écrire plus ne
//! fait pas aller plus vite. Les règles sont vérifiées une fois par jour, et à leur enregistrement.

use std::time::{SystemTime, UNIX_EPOCH};

use axum::{
    extract::{Path, State},
    routing::{delete, get, put},
    Json, Router,
};
use chrono::{DateTime, Duration, NaiveDate, Utc};
use dashmap::DashMap;
use once_cell::sync::Lazy;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{audit, broadcast_server, perm, require_perm, top_role_position};
use crate::{
    auth::AuthUser,
    bots::ROLE_MENU_FORBIDDEN,
    community::today,
    error::{ApiResult, AppError},
    notifications::{event, notify},
    state::AppState,
};

const MAX_RULES: i64 = 15;
/// Minutes en vocal pour qu'un jour compte.
const VOICE_MS: u64 = 5 * 60 * 1000;
const KEEP_DAYS: i64 = 90;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/members/{uid}/roles", get(member_roles).post(give))
        .route("/servers/{id}/members/{uid}/roles/{rid}", delete(take))
        .route("/servers/{id}/auto-roles", get(rules).post(create_rule))
        .route("/servers/{id}/auto-roles/{rule}", put(update_rule).delete(delete_rule))
}

// ------------------------------------------------------------------ Rôles d'un membre

/// « Gérer les rôles », sur un membre moins haut placé (ou soi-même). Renvoie sa propre position.
async fn check_target(st: &AppState, id: i64, actor: i64, uid: i64) -> ApiResult<i32> {
    require_perm(st, id, actor, perm::MANAGE_ROLES).await?;
    let member: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM server_members WHERE server_id = $1 AND user_id = $2)").bind(id).bind(uid).fetch_one(&st.db).await?;
    if !member {
        return Err(AppError::not_found("Cette personne n'est plus sur le serveur"));
    }
    let top = top_role_position(st, id, actor).await?;
    if uid != actor && top_role_position(st, id, uid).await? >= top {
        return Err(AppError::forbidden("Ce membre a un rôle supérieur ou égal au vôtre"));
    }
    Ok(top)
}

/// Nom d'un rôle que l'on peut donner ou retirer.
async fn check_role(st: &AppState, id: i64, rid: i64, top: i32) -> ApiResult<String> {
    let name: Option<String> =
        sqlx::query_scalar("SELECT name FROM roles WHERE id = $1 AND server_id = $2 AND NOT is_default AND position < $3").bind(rid).bind(id).bind(top).fetch_optional(&st.db).await?;
    name.ok_or_else(|| AppError::forbidden("Vous ne pouvez pas donner ou retirer ce rôle"))
}

async fn member_roles(State(st): State<AppState>, u: AuthUser, Path((id, uid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_ROLES).await?;
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('role_id', mr.role_id, 'expires_at', e.expires_at)), '[]')
           FROM member_roles mr LEFT JOIN role_expiries e USING (server_id, user_id, role_id) WHERE mr.server_id = $1 AND mr.user_id = $2",
    )
    .bind(id)
    .bind(uid)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct GiveReq {
    role_id: i64,
    /// Fin du rôle ; absent : sans limite.
    until: Option<DateTime<Utc>>,
}

async fn server_name(st: &AppState, id: i64) -> ApiResult<String> {
    Ok(sqlx::query_scalar("SELECT name FROM servers WHERE id = $1").bind(id).fetch_one(&st.db).await?)
}

async fn give(State(st): State<AppState>, u: AuthUser, Path((id, uid)): Path<(i64, i64)>, Json(r): Json<GiveReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "role_give")?;
    let top = check_target(&st, id, u.id, uid).await?;
    let name = check_role(&st, id, r.role_id, top).await?;
    if let Some(t) = r.until {
        if t < Utc::now() + Duration::seconds(50) || t > Utc::now() + Duration::days(366) {
            return Err(AppError::bad_request("La fin doit être dans le futur, et dans un an au plus"));
        }
    }
    let mut tx = st.db.begin().await?;
    sqlx::query("INSERT INTO member_roles (server_id, user_id, role_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING").bind(id).bind(uid).bind(r.role_id).execute(&mut *tx).await?;
    let q = match r.until {
        Some(_) => "INSERT INTO role_expiries (server_id, user_id, role_id, expires_at) VALUES ($1,$2,$3,$4) ON CONFLICT (server_id, user_id, role_id) DO UPDATE SET expires_at = $4",
        None => "DELETE FROM role_expiries WHERE server_id = $1 AND user_id = $2 AND role_id = $3 AND $4::timestamptz IS NULL",
    };
    sqlx::query(q).bind(id).bind(uid).bind(r.role_id).bind(r.until).execute(&mut *tx).await?;
    tx.commit().await?;
    audit(&st, id, u.id, "role_give", "user", Some(uid), json!({"role_id": r.role_id, "name": name, "until": r.until})).await;
    broadcast_server(&st, id, event("MEMBER_UPDATE", json!({"server_id": id, "user_id": uid}))).await;
    if uid != u.id {
        let text = match r.until {
            Some(t) => format!("Vous recevez le rôle « {name} » jusqu'au {}.", t.with_timezone(&chrono_tz::Europe::Paris).format("%d/%m/%Y à %H:%M")),
            None => format!("Vous recevez le rôle « {name} »."),
        };
        notify(&st, uid, "server_notice", json!({"server_name": server_name(&st, id).await?, "server_id": id, "text": text})).await;
    }
    Ok(Json(json!({"ok": true})))
}

/// Rôle sans fin donné par une automatisation, avec les droits de `u`.
pub async fn give_now(st: &AppState, u: &AuthUser, sid: i64, uid: i64, role_id: i64) -> ApiResult<()> {
    let top = check_target(st, sid, u.id, uid).await?;
    let name = check_role(st, sid, role_id, top).await?;
    let n = sqlx::query("INSERT INTO member_roles (server_id, user_id, role_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING").bind(sid).bind(uid).bind(role_id).execute(&st.db).await?.rows_affected();
    if n > 0 {
        audit(st, sid, u.id, "role_give", "user", Some(uid), json!({"role_id": role_id, "name": name, "automation": true})).await;
        broadcast_server(st, sid, event("MEMBER_UPDATE", json!({"server_id": sid, "user_id": uid}))).await;
    }
    Ok(())
}

pub async fn take(State(st): State<AppState>, u: AuthUser, Path((id, uid, rid)): Path<(i64, i64, i64)>) -> ApiResult<Json<Value>> {
    let top = check_target(&st, id, u.id, uid).await?;
    let name = check_role(&st, id, rid, top).await?;
    let n = sqlx::query("DELETE FROM member_roles WHERE server_id = $1 AND user_id = $2 AND role_id = $3").bind(id).bind(uid).bind(rid).execute(&st.db).await?.rows_affected();
    if n > 0 {
        audit(&st, id, u.id, "role_take", "user", Some(uid), json!({"role_id": rid, "name": name})).await;
        broadcast_server(&st, id, event("MEMBER_UPDATE", json!({"server_id": id, "user_id": uid}))).await;
    }
    Ok(Json(json!({"ok": true})))
}

/// Rôles arrivés à leur fin : retirés, et la personne est prévenue.
async fn expire(st: &AppState) -> ApiResult<()> {
    let due: Vec<(i64, i64, String, String)> = sqlx::query_as(
        "WITH gone AS (
            DELETE FROM member_roles mr USING role_expiries e
             WHERE e.expires_at <= now() AND mr.server_id = e.server_id AND mr.user_id = e.user_id AND mr.role_id = e.role_id
            RETURNING mr.server_id, mr.user_id, mr.role_id)
         SELECT g.server_id, g.user_id, r.name, s.name FROM gone g JOIN roles r ON r.id = g.role_id JOIN servers s ON s.id = g.server_id",
    )
    .fetch_all(&st.db)
    .await?;
    for (sid, uid, role, server) in due {
        broadcast_server(st, sid, event("MEMBER_UPDATE", json!({"server_id": sid, "user_id": uid}))).await;
        notify(st, uid, "server_notice", json!({"server_name": server, "server_id": sid, "text": format!("Votre rôle « {role} » est arrivé à sa fin.")})).await;
    }
    Ok(())
}

// ------------------------------------------------------------------ Jours actifs

/// Déjà comptés aujourd'hui (évite une écriture par message).
static SEEN: Lazy<DashMap<(i64, i64), NaiveDate>> = Lazy::new(DashMap::new);

pub async fn active_today(st: &AppState, server_id: i64, user_id: i64) {
    let day = today();
    if SEEN.get(&(server_id, user_id)).is_some_and(|d| *d == day) {
        return;
    }
    let r = sqlx::query("INSERT INTO member_days (server_id, user_id, day) SELECT server_id, user_id, $3 FROM server_members WHERE server_id = $1 AND user_id = $2 ON CONFLICT DO NOTHING")
        .bind(server_id)
        .bind(user_id)
        .bind(day)
        .execute(&st.db)
        .await;
    if r.is_ok() {
        SEEN.insert((server_id, user_id), day);
    }
}

async fn voice_days(st: &AppState) {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    let day = today();
    for (cid, uid) in crate::voice::present_since(st, now.saturating_sub(VOICE_MS)) {
        let sid: Option<i64> = sqlx::query_scalar("SELECT server_id FROM channels WHERE id = $1").bind(cid).fetch_optional(&st.db).await.ok().flatten().flatten();
        if let Some(sid) = sid.filter(|s| SEEN.get(&(*s, uid)).is_none_or(|d| *d != day)) {
            active_today(st, sid, uid).await;
        }
    }
}

// ------------------------------------------------------------------ Règles

#[derive(sqlx::FromRow)]
struct Rule {
    id: i64,
    server_id: i64,
    role_id: i64,
    kind: String,
    days: i32,
    window_days: i32,
    remove: bool,
}

/// Membres (hors bots) qui remplissent la condition. $1 serveur, $2 type, $3 jours, $4 période.
const MATCHING: &str = "SELECT m.user_id FROM server_members m JOIN users u ON u.id = m.user_id AND NOT u.is_bot WHERE m.server_id = $1 AND CASE $2::text
    WHEN 'seniority' THEN m.joined_at <= now() - make_interval(days => $3)
    ELSE (SELECT count(*) FROM member_days d WHERE d.server_id = $1 AND d.user_id = m.user_id
            AND d.day > (now() AT TIME ZONE 'Europe/Paris')::date - $4) >= $3 END";

async fn run_rule(st: &AppState, r: &Rule) -> ApiResult<()> {
    let mut tx = st.db.begin().await?;
    // Revérifié ici : un rôle devenu « modérateur » depuis le réglage n'est plus distribué.
    let given = sqlx::query(&format!(
        "WITH ok AS ({MATCHING}), given AS (
            INSERT INTO member_roles (server_id, user_id, role_id)
            SELECT $1, ok.user_id, ro.id FROM ok JOIN roles ro ON ro.id = $5 AND ro.server_id = $1 AND NOT ro.is_default AND ro.permissions & $6 = 0
            ON CONFLICT DO NOTHING RETURNING user_id)
         SELECT user_id FROM given"
    ))
    .bind(r.server_id)
    .bind(&r.kind)
    .bind(r.days)
    .bind(r.window_days)
    .bind(r.role_id)
    .bind(ROLE_MENU_FORBIDDEN)
    .fetch_all(&mut *tx)
    .await?;
    let ids: Vec<i64> = given.iter().map(|row| sqlx::Row::get(row, 0)).collect();
    sqlx::query("INSERT INTO auto_role_grants (server_id, user_id, role_id, rule_id) SELECT $1, x, $2, $3 FROM unnest($4::bigint[]) x ON CONFLICT DO NOTHING")
        .bind(r.server_id)
        .bind(r.role_id)
        .bind(r.id)
        .bind(&ids)
        .execute(&mut *tx)
        .await?;
    let mut taken = 0;
    if r.remove {
        taken = sqlx::query(&format!(
            "DELETE FROM member_roles mr USING auto_role_grants g
              WHERE g.rule_id = $5 AND mr.server_id = $1 AND g.server_id = $1 AND mr.user_id = g.user_id AND mr.role_id = g.role_id
                AND NOT mr.user_id IN ({MATCHING})"
        ))
        .bind(r.server_id)
        .bind(&r.kind)
        .bind(r.days)
        .bind(r.window_days)
        .bind(r.id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    }
    sqlx::query("UPDATE auto_role_rules SET checked_day = $2 WHERE id = $1").bind(r.id).bind(today()).execute(&mut *tx).await?;
    tx.commit().await?;
    if !ids.is_empty() || taken > 0 {
        broadcast_server(st, r.server_id, event("SERVER_UPDATE", json!({"server_id": r.server_id}))).await;
        broadcast_server(st, r.server_id, event("MEMBER_UPDATE", json!({"server_id": r.server_id, "user_id": 0}))).await;
    }
    Ok(())
}

const RULE_COLS: &str = "id, server_id, role_id, kind, days, window_days, remove";

async fn rules(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_ROLES).await?;
    let list: Vec<(i64, i64, String, i32, i32, bool, bool)> =
        sqlx::query_as("SELECT id, role_id, kind, days, window_days, remove, enabled FROM auto_role_rules WHERE server_id = $1 ORDER BY id").bind(id).fetch_all(&st.db).await?;
    let mut out = Vec::new();
    for (rid, role, kind, days, window, remove, enabled) in list {
        let n: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM ({MATCHING}) x")).bind(id).bind(&kind).bind(days).bind(window).fetch_one(&st.db).await?;
        out.push(json!({"id": rid, "role_id": role, "kind": kind, "days": days, "window_days": window, "remove": remove, "enabled": enabled, "people": n}));
    }
    Ok(Json(json!(out)))
}

#[derive(Deserialize)]
struct RuleReq {
    role_id: i64,
    kind: String,
    days: i32,
    #[serde(default)]
    window_days: i32,
    #[serde(default)]
    remove: bool,
    enabled: bool,
}

async fn check_rule(st: &AppState, id: i64, user_id: i64, r: &RuleReq, old_role: Option<i64>) -> ApiResult<()> {
    require_perm(st, id, user_id, perm::MANAGE_ROLES).await?;
    let ok = match r.kind.as_str() {
        "seniority" => (1..=3650).contains(&r.days),
        "active" => (7..=KEEP_DAYS as i32).contains(&r.window_days) && (1..=r.window_days).contains(&r.days),
        _ => false,
    };
    if !ok {
        return Err(AppError::bad_request("Condition invalide"));
    }
    if old_role != Some(r.role_id) {
        let top = top_role_position(st, id, user_id).await?;
        check_role(st, id, r.role_id, top).await?;
    }
    let safe: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM roles WHERE id = $1 AND server_id = $2 AND NOT is_default AND permissions & $3 = 0)").bind(r.role_id).bind(id).bind(ROLE_MENU_FORBIDDEN).fetch_one(&st.db).await?;
    if !safe {
        return Err(AppError::forbidden("Un rôle avec des permissions de modération ne peut pas être donné automatiquement"));
    }
    Ok(())
}

/// Applique tout de suite une règle activée, sans faire attendre l'écran.
async fn apply_now(st: &AppState, rule_id: i64) -> ApiResult<()> {
    let r: Option<Rule> = sqlx::query_as(&format!("SELECT {RULE_COLS} FROM auto_role_rules WHERE id = $1 AND enabled")).bind(rule_id).fetch_optional(&st.db).await?;
    if let Some(r) = r {
        run_rule(st, &r).await?;
    }
    Ok(())
}

async fn create_rule(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<RuleReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "role_give")?;
    check_rule(&st, id, u.id, &r, None).await?;
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM auto_role_rules WHERE server_id = $1").bind(id).fetch_one(&st.db).await?;
    if n >= MAX_RULES {
        return Err(AppError::bad_request("15 règles au plus par serveur"));
    }
    let rule: i64 = sqlx::query_scalar("INSERT INTO auto_role_rules (server_id, role_id, kind, days, window_days, remove, enabled) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id")
        .bind(id)
        .bind(r.role_id)
        .bind(&r.kind)
        .bind(r.days)
        .bind(r.window_days.max(7))
        .bind(r.remove)
        .bind(r.enabled)
        .fetch_one(&st.db)
        .await?;
    audit(&st, id, u.id, "auto_role", "role", Some(r.role_id), json!({"kind": r.kind, "days": r.days, "enabled": r.enabled})).await;
    apply_now(&st, rule).await?;
    Ok(Json(json!({"id": rule})))
}

async fn update_rule(State(st): State<AppState>, u: AuthUser, Path((id, rule)): Path<(i64, i64)>, Json(r): Json<RuleReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "role_give")?;
    require_perm(&st, id, u.id, perm::MANAGE_ROLES).await?;
    let old: Option<i64> = sqlx::query_scalar("SELECT role_id FROM auto_role_rules WHERE id = $1 AND server_id = $2").bind(rule).bind(id).fetch_optional(&st.db).await?;
    let old = old.ok_or_else(|| AppError::not_found("Cette règle n'existe plus"))?;
    check_rule(&st, id, u.id, &r, Some(old)).await?;
    if old != r.role_id {
        sqlx::query("DELETE FROM auto_role_grants WHERE rule_id = $1").bind(rule).execute(&st.db).await?;
    }
    sqlx::query("UPDATE auto_role_rules SET role_id = $2, kind = $3, days = $4, window_days = $5, remove = $6, enabled = $7 WHERE id = $1")
        .bind(rule)
        .bind(r.role_id)
        .bind(&r.kind)
        .bind(r.days)
        .bind(r.window_days.max(7))
        .bind(r.remove)
        .bind(r.enabled)
        .execute(&st.db)
        .await?;
    audit(&st, id, u.id, "auto_role", "role", Some(r.role_id), json!({"kind": r.kind, "days": r.days, "enabled": r.enabled})).await;
    apply_now(&st, rule).await?;
    Ok(Json(json!({"id": rule})))
}

async fn delete_rule(State(st): State<AppState>, u: AuthUser, Path((id, rule)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_ROLES).await?;
    let role: Option<i64> = sqlx::query_scalar("DELETE FROM auto_role_rules WHERE id = $1 AND server_id = $2 RETURNING role_id").bind(rule).bind(id).fetch_optional(&st.db).await?;
    let role = role.ok_or_else(|| AppError::not_found("Cette règle n'existe plus"))?;
    audit(&st, id, u.id, "auto_role_delete", "role", Some(role), json!({})).await;
    Ok(Json(json!({"ok": true})))
}

/// Toutes les minutes : fins de rôle, jours en vocal, et règles pas encore vérifiées aujourd'hui.
pub async fn tick(st: &AppState) {
    if let Err(e) = expire(st).await {
        tracing::warn!("rôles temporaires : {e:?}");
    }
    voice_days(st).await;
    let day = today();
    let due: Vec<Rule> = sqlx::query_as(&format!("SELECT {RULE_COLS} FROM auto_role_rules WHERE enabled AND (checked_day IS NULL OR checked_day < $1) ORDER BY id LIMIT 50"))
        .bind(day)
        .fetch_all(&st.db)
        .await
        .unwrap_or_default();
    for r in due {
        if let Err(e) = run_rule(st, &r).await {
            tracing::warn!(r.id, "rôle automatique : {e:?}");
            // Une règle en échec attend demain : elle ne bloque pas les autres.
            let _ = sqlx::query("UPDATE auto_role_rules SET checked_day = $2 WHERE id = $1").bind(r.id).bind(day).execute(&st.db).await;
        }
    }
    if SEEN.iter().any(|e| *e.value() != day) {
        SEEN.retain(|_, d| *d == day);
        let _ = sqlx::query("DELETE FROM member_days WHERE day < $1").bind(day - Duration::days(KEEP_DAYS)).execute(&st.db).await;
        super::applications::cleanup(st).await;
    }
}
