//! Planning de l'équipe : créneaux de garde chaque semaine. Pendant une garde, seules les personnes de garde
//! reçoivent les alertes.

use axum::{
    extract::{Path, State},
    routing::{delete, get},
    Json, Router,
};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    servers::{self, perm},
    state::AppState,
    users::MINI_USER_SQL,
};

const MAX: i64 = 100;
/// Créneau en cours maintenant, à l'heure du fuseau dans lequel il a été écrit.
const ON_NOW: &str = "d.weekday = extract(isodow FROM now() AT TIME ZONE d.tz)
    AND extract(hour FROM now() AT TIME ZONE d.tz) * 60 + extract(minute FROM now() AT TIME ZONE d.tz) >= d.start_min
    AND extract(hour FROM now() AT TIME ZONE d.tz) * 60 + extract(minute FROM now() AT TIME ZONE d.tz) < d.end_min";

pub fn routes() -> Router<AppState> {
    Router::new().route("/servers/{id}/duty", get(list).post(add)).route("/servers/{id}/duty/{did}", delete(remove))
}

/// Personnes de garde en ce moment.
pub async fn now(st: &AppState, server_id: i64) -> ApiResult<Vec<i64>> {
    Ok(sqlx::query_scalar(&format!("SELECT DISTINCT d.user_id FROM server_duty d WHERE d.server_id = $1 AND {ON_NOW}")).bind(server_id).fetch_all(&st.db).await?)
}

async fn payload(st: &AppState, id: i64) -> ApiResult<Value> {
    Ok(sqlx::query_scalar(&format!(
        "SELECT jsonb_build_object('items', coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'weekday', d.weekday, 'start', d.start_min, 'end', d.end_min, 'tz', d.tz, 'now', {ON_NOW},
            'user', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = d.user_id)) ORDER BY d.weekday, d.start_min), '[]')) FROM server_duty d WHERE d.server_id = $1"
    ))
    .bind(id)
    .fetch_one(&st.db)
    .await?)
}

async fn list(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_MESSAGES).await?;
    Ok(Json(payload(&st, id).await?))
}

#[derive(Deserialize)]
struct Slot {
    user_id: i64,
    /// Jours choisis : 1 = lundi … 7 = dimanche.
    weekdays: Vec<i32>,
    start: i32,
    end: i32,
}

async fn add(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Slot>) -> ApiResult<Json<Value>> {
    let p = servers::require_perm(&st, id, u.id, perm::MANAGE_MESSAGES).await?;
    // Chacun choisit ses gardes ; « Gérer le serveur » permet d'organiser celles des autres.
    if r.user_id != u.id && p & perm::MANAGE_SERVER == 0 {
        return Err(AppError::forbidden("Vous pouvez seulement ajouter vos propres gardes"));
    }
    if r.weekdays.is_empty() || r.weekdays.iter().any(|d| !(1..=7).contains(d)) || r.start < 0 || r.end > 1440 || r.end <= r.start {
        return Err(AppError::bad_request("Choisissez au moins un jour, et une heure de fin après l'heure de début"));
    }
    if !super::reports::team(&st, id).await?.contains(&r.user_id) {
        return Err(AppError::bad_request("Cette personne ne fait pas partie de l'équipe de modération"));
    }
    let mut days = r.weekdays;
    days.sort_unstable();
    days.dedup();
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM server_duty WHERE server_id = $1").bind(id).fetch_one(&st.db).await?;
    if n + days.len() as i64 > MAX {
        return Err(AppError::bad_request("100 gardes au plus"));
    }
    sqlx::query(
        "INSERT INTO server_duty (server_id, user_id, weekday, start_min, end_min, tz)
         SELECT $1, $2, d, $4, $5, coalesce((SELECT z.name FROM pg_timezone_names z JOIN users u ON u.timezone = z.name WHERE u.id = $6 LIMIT 1), 'Europe/Paris') FROM unnest($3::int[]) d",
    )
    .bind(id)
    .bind(r.user_id)
    .bind(&days)
    .bind(r.start)
    .bind(r.end)
    .bind(u.id)
    .execute(&st.db)
    .await?;
    Ok(Json(payload(&st, id).await?))
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path((id, did)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    let p = servers::require_perm(&st, id, u.id, perm::MANAGE_MESSAGES).await?;
    let n = sqlx::query("DELETE FROM server_duty WHERE id = $1 AND server_id = $2 AND (user_id = $3 OR $4)")
        .bind(did)
        .bind(id)
        .bind(u.id)
        .bind(p & perm::MANAGE_SERVER != 0)
        .execute(&st.db)
        .await?
        .rows_affected();
    if n == 0 {
        return Err(AppError::forbidden("Vous pouvez seulement retirer vos propres gardes"));
    }
    Ok(Json(payload(&st, id).await?))
}
