//! Qui a invité qui, et qui est resté. Compté à partir de l'activation de cette mise à jour.

use axum::{
    extract::{Path, Query, State},
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use super::{perm, require_perm};
use crate::{
    auth::AuthUser,
    error::ApiResult,
    state::AppState,
    users::MINI_USER_SQL,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/servers/{id}/invite-stats", get(stats))
}

/// Arrivée d'une personne. `invite` : code et auteur du lien ; `short` : lien court ; `public` : page ou Découvrir.
pub async fn record(st: &AppState, server_id: i64, user_id: i64, source: &str, code: &str) {
    let _ = sqlx::query(
        "INSERT INTO invite_joins (server_id, user_id, source, code, inviter_id)
         VALUES ($1, $2, $3, $4, (SELECT creator_id FROM invites WHERE code = $4 AND server_id = $1))
         ON CONFLICT (server_id, user_id) DO UPDATE SET source = EXCLUDED.source, code = EXCLUDED.code, inviter_id = EXCLUDED.inviter_id, joined_at = now(), left_at = NULL",
    )
    .bind(server_id)
    .bind(user_id)
    .bind(source)
    .bind(code)
    .execute(&st.db)
    .await;
}

pub async fn left(st: &AppState, server_id: i64, user_id: i64) {
    let _ = sqlx::query("UPDATE invite_joins SET left_at = now() WHERE server_id = $1 AND user_id = $2 AND left_at IS NULL").bind(server_id).bind(user_id).execute(&st.db).await;
}

#[derive(Deserialize)]
struct StatsQ {
    /// 7, 30, 90, ou 0 pour tout.
    days: Option<i32>,
}

async fn stats(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Query(q): Query<StatsQ>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let days = match q.days.unwrap_or(30) {
        0 => 36_500,
        d => d.clamp(1, 3650),
    };
    const IN: &str = "j.server_id = $1 AND j.joined_at > now() - make_interval(days => $2)";
    // « Restés après 7 jours » : seulement parmi les arrivées d'il y a au moins 7 jours.
    let total: Value = sqlx::query_scalar(&format!(
        "SELECT jsonb_build_object('joins', count(*), 'stayed', count(*) FILTER (WHERE left_at IS NULL),
            'week', round(100.0 * count(*) FILTER (WHERE joined_at < now() - interval '7 days' AND (left_at IS NULL OR left_at >= joined_at + interval '7 days'))
                          / NULLIF(count(*) FILTER (WHERE joined_at < now() - interval '7 days'), 0)))
           FROM invite_joins j WHERE {IN}"
    ))
    .bind(id)
    .bind(days)
    .fetch_one(&st.db)
    .await?;
    let people: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.joins DESC, x.stayed DESC), '[]') FROM (
            SELECT (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = l.inviter_id) AS user, sum(l.joins) AS joins, sum(l.stayed) AS stayed, count(*) AS links,
                   (jsonb_agg(jsonb_build_object('code', l.code, 'joins', l.joins, 'stayed', l.stayed) ORDER BY l.joins DESC)) AS codes
              FROM (SELECT j.inviter_id, j.code, count(*) AS joins, count(*) FILTER (WHERE j.left_at IS NULL) AS stayed
                      FROM invite_joins j WHERE {IN} AND j.source = 'invite' GROUP BY 1, 2) l
             GROUP BY l.inviter_id ORDER BY 2 DESC LIMIT 50) x"
    ))
    .bind(id)
    .bind(days)
    .fetch_one(&st.db)
    .await?;
    let other: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_object_agg(x.source, jsonb_build_object('joins', x.joins, 'stayed', x.stayed)), '{{}}') FROM (
            SELECT j.source, count(*) AS joins, count(*) FILTER (WHERE j.left_at IS NULL) AS stayed FROM invite_joins j WHERE {IN} AND j.source <> 'invite' GROUP BY 1) x"
    ))
    .bind(id)
    .bind(days)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(json!({"total": total, "people": people, "other": other})))
}
