//! Bot `counting` (comptage) : dans un salon, les membres comptent ensemble, 1, 2, 3…, un nombre par message.
//! * `strict` : un message qui n'est pas le nombre attendu est refusé avant l'envoi ;
//! * `reset`  : une erreur est annoncée et le compte repart de zéro ; les autres messages sont ignorés.

use axum::{
    extract::{Path, State},
    routing::post,
    Json, Router,
};
use serde_json::{json, Value};

use super::config;
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    servers::{self, perm},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/servers/{id}/counting/reset", post(reset))
}

pub async fn sanitize(st: &AppState, server_id: i64, cfg: &mut Value) -> ApiResult<()> {
    let channel = cfg["channel_id"].as_i64();
    if let Some(c) = channel {
        let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM channels WHERE id = $1 AND server_id = $2 AND kind = 'text' AND NOT is_ticket AND NOT gallery)")
            .bind(c)
            .bind(server_id)
            .fetch_one(&st.db)
            .await?;
        if !ok {
            return Err(AppError::bad_request("Choisissez un salon textuel de ce serveur pour le comptage"));
        }
    }
    *cfg = json!({
        "channel_id": channel,
        "mode": if cfg["mode"] == "strict" { "strict" } else { "reset" },
        "twice": cfg["twice"].as_bool().unwrap_or(false),
    });
    Ok(())
}

/// Un nombre seul, écrit en chiffres et sans zéro devant.
fn number(text: &str) -> Option<i64> {
    let t = text.trim();
    (!t.is_empty() && t.len() <= 12 && !t.starts_with('0') && t.bytes().all(|b| b.is_ascii_digit())).then(|| t.parse().ok()).flatten()
}

/// Avance le compte si `n` est bien le nombre attendu. Une seule requête : deux messages en même temps
/// ne peuvent pas prendre la même place.
async fn advance(st: &AppState, server_id: i64, user: i64, n: i64, twice: bool) -> ApiResult<bool> {
    sqlx::query("INSERT INTO counting_state (server_id) VALUES ($1) ON CONFLICT DO NOTHING").bind(server_id).execute(&st.db).await?;
    let r = sqlx::query(
        "UPDATE counting_state SET count = $2, best = GREATEST(best, $2), last_user = $3
          WHERE server_id = $1 AND count = $2 - 1 AND ($4 OR last_user IS DISTINCT FROM $3)",
    )
    .bind(server_id)
    .bind(n)
    .bind(user)
    .bind(twice)
    .execute(&st.db)
    .await?;
    Ok(r.rows_affected() == 1)
}

async fn state(st: &AppState, server_id: i64) -> ApiResult<(i64, i64, Option<i64>)> {
    Ok(sqlx::query_as("SELECT count, best, last_user FROM counting_state WHERE server_id = $1").bind(server_id).fetch_optional(&st.db).await?.unwrap_or((0, 0, None)))
}

pub async fn summary(st: &AppState, server_id: i64) -> ApiResult<Value> {
    let (count, best, _) = state(st, server_id).await?;
    Ok(json!({ "count": count, "best": best }))
}

async fn active(st: &AppState, server_id: i64, channel_id: i64, mode: &str) -> Option<Value> {
    config(st, server_id, "counting").await.filter(|c| c["channel_id"].as_i64() == Some(channel_id) && c["mode"].as_str() == Some(mode))
}

/// Avant l'envoi, en mode strict : seul le nombre attendu passe.
pub async fn before(st: &AppState, server_id: i64, channel_id: i64, user: i64, text: &str) -> ApiResult<()> {
    let Some(cfg) = active(st, server_id, channel_id, "strict").await else { return Ok(()) };
    if let Some(n) = number(text) {
        if advance(st, server_id, user, n, cfg["twice"] == true).await? {
            return Ok(());
        }
    }
    let (count, _, last) = state(st, server_id).await?;
    if last == Some(user) && cfg["twice"] != true {
        return Err(AppError::bad_request("Vous venez de compter : laissez quelqu'un d'autre écrire le nombre suivant"));
    }
    Err(AppError::bad_request(format!("Ce salon sert à compter : le prochain nombre est {}", count + 1)))
}

/// Après l'envoi, en mode « on recommence ».
pub async fn after(st: &AppState, server_id: i64, channel_id: i64, user: i64, text: &str) {
    let Some(n) = number(text) else { return };
    let Some(cfg) = active(st, server_id, channel_id, "reset").await else { return };
    if let Err(e) = judge(st, server_id, channel_id, user, n, cfg["twice"] == true).await {
        tracing::warn!(server_id, "comptage : {e:?}");
    }
}

async fn judge(st: &AppState, server_id: i64, channel_id: i64, user: i64, n: i64, twice: bool) -> ApiResult<()> {
    if advance(st, server_id, user, n, twice).await? {
        if n % 100 == 0 {
            messaging::post_system_message(st, channel_id, &format!("**{n}** atteint, bravo à tout le monde !"), vec![]).await?;
        }
        return Ok(());
    }
    // Compte remis à zéro une seule fois, même si plusieurs erreurs arrivent ensemble.
    let old: Option<(i64, Option<i64>)> = sqlx::query_as(
        "UPDATE counting_state s SET count = 0, last_user = NULL FROM (SELECT server_id, count, last_user FROM counting_state WHERE server_id = $1 FOR UPDATE) o
          WHERE s.server_id = o.server_id AND o.count > 0 RETURNING o.count, o.last_user",
    )
    .bind(server_id)
    .fetch_optional(&st.db)
    .await?;
    let text = match old {
        Some((count, last)) if last == Some(user) && n == count + 1 => format!("<@{user}> a compté deux fois de suite. On recommence à **1**."),
        Some((count, _)) => format!("<@{user}> s'est trompé de nombre : il fallait **{}**. On recommence à **1**.", count + 1),
        None => "Le compte commence à **1**.".to_string(),
    };
    messaging::post_system_message(st, channel_id, &text, vec![]).await
}

async fn reset(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    sqlx::query("UPDATE counting_state SET count = 0, last_user = NULL WHERE server_id = $1").bind(id).execute(&st.db).await?;
    Ok(Json(summary(&st, id).await?))
}

#[cfg(test)]
mod tests {
    use super::number;

    #[test]
    fn numbers_only() {
        assert_eq!(number(" 12 "), Some(12));
        for t in ["", "0", "012", "12e", "1 2", "-3", "douze", "1.5", "9999999999999"] {
            assert_eq!(number(t), None, "{t}");
        }
    }
}
