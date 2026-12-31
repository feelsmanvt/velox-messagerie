//! Temps de jeu : compté par l'application PC, éteint au départ, visible par soi seul (ou par ses amis au
//! choix), effacé après 12 mois.

use axum::{
    extract::{Path, Query, State},
    routing::{get, post},
    Json, Router,
};
use chrono::{Datelike, NaiveDate};
use dashmap::DashMap;
use once_cell::sync::Lazy;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Instant;

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/me/playtime", get(mine).put(save).delete(erase)).route("/me/playtime/beat", post(beat)).route("/users/{id}/playtime", get(theirs))
}

/// Dernier signal de chaque compte : deux ordinateurs allumés ne comptent pas double.
static LAST: Lazy<DashMap<i64, Instant>> = Lazy::new(DashMap::new);

/// (activé, amis, prévenir après, déjà prévenu aujourd'hui)
async fn settings(st: &AppState, uid: i64) -> ApiResult<(bool, bool, i32, Option<NaiveDate>)> {
    Ok(sqlx::query_as("SELECT enabled, friends, warn_minutes, warned_on FROM playtime_settings WHERE user_id = $1").bind(uid).fetch_optional(&st.db).await?.unwrap_or((false, false, 0, None)))
}

async fn today(st: &AppState, uid: i64) -> ApiResult<NaiveDate> {
    Ok(sqlx::query_scalar("SELECT velox_local_now(timezone)::date FROM users WHERE id = $1").bind(uid).fetch_one(&st.db).await?)
}

async fn month(st: &AppState, uid: i64, day: NaiveDate) -> ApiResult<Value> {
    let from = day.with_day(1).unwrap_or(day);
    let to = from.checked_add_months(chrono::Months::new(1)).unwrap_or(from);
    let games: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('name', game, 'seconds', s, 'last', last) ORDER BY s DESC, game), '[]') FROM (SELECT game, sum(seconds) AS s, max(day) AS last FROM playtime WHERE user_id = $1 AND day >= $2 AND day < $3 GROUP BY game) x",
    )
    .bind(uid)
    .bind(from)
    .bind(to)
    .fetch_one(&st.db)
    .await?;
    let total: i64 = games.as_array().into_iter().flatten().filter_map(|g| g["seconds"].as_i64()).sum();
    // Moyenne sur les jours déjà passés du mois.
    let now = today(st, uid).await?;
    let days = ((now + chrono::Duration::days(1)).min(to) - from).num_days().max(1);
    Ok(json!({ "month": from, "total": total, "per_day": total / days, "games": games }))
}

#[derive(Deserialize)]
struct Which {
    month: Option<NaiveDate>,
}

async fn mine(State(st): State<AppState>, u: AuthUser, Query(q): Query<Which>) -> ApiResult<Json<Value>> {
    let (on, friends, warn, _) = settings(&st, u.id).await?;
    let day = match q.month {
        Some(d) => d,
        None => today(&st, u.id).await?,
    };
    let mut v = month(&st, u.id, day).await?;
    let months: Vec<NaiveDate> = sqlx::query_scalar("SELECT DISTINCT date_trunc('month', day)::date FROM playtime WHERE user_id = $1 ORDER BY 1 DESC").bind(u.id).fetch_all(&st.db).await?;
    v["enabled"] = json!(on);
    v["friends"] = json!(friends);
    v["warn_minutes"] = json!(warn);
    v["months"] = json!(months);
    Ok(Json(v))
}

#[derive(Deserialize)]
struct Save {
    enabled: bool,
    friends: bool,
    warn_minutes: i32,
}

async fn save(State(st): State<AppState>, u: AuthUser, Json(r): Json<Save>) -> ApiResult<Json<Value>> {
    if !(0..=720).contains(&r.warn_minutes) {
        return Err(AppError::bad_request("Durée invalide"));
    }
    sqlx::query("INSERT INTO playtime_settings (user_id, enabled, friends, warn_minutes) VALUES ($1,$2,$3,$4) ON CONFLICT (user_id) DO UPDATE SET enabled = $2, friends = $3, warn_minutes = $4, warned_on = CASE WHEN playtime_settings.warn_minutes = $4 THEN playtime_settings.warned_on END")
        .bind(u.id)
        .bind(r.enabled)
        .bind(r.friends)
        .bind(r.warn_minutes)
        .execute(&st.db)
        .await?;
    mine(State(st), u, Query(Which { month: None })).await
}

async fn erase(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    sqlx::query("DELETE FROM playtime WHERE user_id = $1").bind(u.id).execute(&st.db).await?;
    mine(State(st), u, Query(Which { month: None })).await
}

#[derive(Deserialize)]
struct Beat {
    game: String,
}

/// Une fois par minute pendant une partie. Le serveur mesure lui-même le temps écoulé.
async fn beat(State(st): State<AppState>, u: AuthUser, Json(r): Json<Beat>) -> ApiResult<Json<Value>> {
    let (on, _, warn, warned) = settings(&st, u.id).await?;
    let game = super::clean(&r.game, 64);
    if !on || game.is_empty() {
        return Ok(Json(json!({ "enabled": on })));
    }
    let now = Instant::now();
    let gone = LAST.insert(u.id, now).map(|t| now.duration_since(t).as_secs()).unwrap_or(0);
    if LAST.len() > 20_000 {
        LAST.retain(|_, t| t.elapsed().as_secs() < 600);
    }
    // Plus de deux minutes sans signal : la partie s'est arrêtée entre-temps.
    let add = if gone > 120 { 0 } else { gone as i32 };
    let day = today(&st, u.id).await?;
    // 50 jeux par jour au plus : au-delà, seuls ceux déjà comptés continuent.
    sqlx::query("INSERT INTO playtime (user_id, day, game, seconds) SELECT $1,$2,$3,$4 WHERE $4 > 0 AND ((SELECT count(*) FROM playtime WHERE user_id = $1 AND day = $2) < 50 OR EXISTS(SELECT 1 FROM playtime WHERE user_id = $1 AND day = $2 AND game = $3))
                 ON CONFLICT (user_id, day, game) DO UPDATE SET seconds = LEAST(86400, playtime.seconds + excluded.seconds)")
        .bind(u.id)
        .bind(day)
        .bind(&game)
        .bind(add)
        .execute(&st.db)
        .await?;
    let secs: i64 = sqlx::query_scalar("SELECT coalesce(sum(seconds), 0) FROM playtime WHERE user_id = $1 AND day = $2").bind(u.id).bind(day).fetch_one(&st.db).await?;
    let tell = warn > 0 && secs >= i64::from(warn) * 60 && warned != Some(day);
    if tell {
        sqlx::query("UPDATE playtime_settings SET warned_on = $2 WHERE user_id = $1").bind(u.id).bind(day).execute(&st.db).await?;
    }
    Ok(Json(json!({ "enabled": true, "today": secs, "warn": tell })))
}

async fn theirs(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM playtime_settings s JOIN relationships r ON r.user_id = s.user_id AND r.other_id = $2 AND r.status = 'friend' WHERE s.user_id = $1 AND s.enabled AND s.friends)").bind(id).bind(u.id).fetch_one(&st.db).await?;
    if !ok {
        return Ok(Json(Value::Null));
    }
    let day = today(&st, id).await?;
    let mut v = month(&st, id, day).await?;
    // Aux amis : les heures du mois, pas les jours joués.
    for g in v["games"].as_array_mut().into_iter().flatten() {
        g.as_object_mut().map(|o| o.remove("last"));
    }
    Ok(Json(v))
}

pub async fn cleanup(st: &AppState) {
    let _ = sqlx::query("DELETE FROM playtime WHERE day < (now() - interval '12 months')::date").execute(&st.db).await;
}
