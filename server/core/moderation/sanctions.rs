//! Sanctions progressives : ce qui se passe quand un membre reçoit plusieurs avertissements.
//! Jamais de bannissement automatique : au dernier palier, l'équipe est prévenue et décide.

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    notifications::event,
    servers::{self, perm},
    state::AppState,
};

const DAY: i64 = 86400;

pub fn routes() -> Router<AppState> {
    Router::new().route("/servers/{id}/sanctions", get(read).put(write))
}

fn default_steps() -> Value {
    json!([{ "count": 3, "seconds": DAY }, { "count": 4, "seconds": 7 * DAY }, { "count": 5, "seconds": 0 }])
}

async fn load(st: &AppState, id: i64) -> ApiResult<Value> {
    let v: Option<Value> = sqlx::query_scalar("SELECT jsonb_build_object('enabled', enabled, 'steps', steps, 'expire_days', expire_days, 'channel_id', channel_id) FROM server_sanctions WHERE server_id = $1")
        .bind(id)
        .fetch_optional(&st.db)
        .await?;
    Ok(v.unwrap_or_else(|| json!({ "enabled": false, "steps": default_steps(), "expire_days": 90, "channel_id": null })))
}

async fn read(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    Ok(Json(load(&st, id).await?))
}

#[derive(Deserialize)]
struct Step {
    count: i64,
    /// Durée de l'exclusion ; 0 : prévenir l'équipe, qui décide.
    seconds: i64,
}

#[derive(Deserialize)]
struct Rules {
    enabled: bool,
    steps: Vec<Step>,
    expire_days: i32,
    channel_id: Option<i64>,
}

async fn write(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Rules>) -> ApiResult<Json<Value>> {
    let p = servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    // Une exclusion automatique demande le même droit que de la donner à la main.
    if r.enabled && p & perm::KICK_MEMBERS == 0 {
        return Err(AppError::forbidden("Il faut la permission « Expulser des membres » pour appliquer ces règles"));
    }
    let mut steps = r.steps;
    steps.sort_by_key(|s| s.count);
    if steps.is_empty() || steps.len() > 10 || steps.iter().any(|s| !(1..=50).contains(&s.count) || (s.seconds != 0 && !(60..=28 * DAY).contains(&s.seconds))) {
        return Err(AppError::bad_request("Règles invalides : 1 à 10 paliers, une exclusion dure 28 jours au plus"));
    }
    if steps.windows(2).any(|w| w[0].count == w[1].count) {
        return Err(AppError::bad_request("Deux paliers ont le même nombre d'avertissements"));
    }
    if !(1..=3650).contains(&r.expire_days) {
        return Err(AppError::bad_request("Durée invalide"));
    }
    let old = load(&st, id).await?;
    if r.channel_id.is_some() && old["channel_id"].as_i64() != r.channel_id && messaging::announce_channel(&st, id, r.channel_id, u.id).await.is_none() {
        return Err(AppError::forbidden("Vous ne pouvez pas écrire dans le salon choisi"));
    }
    let steps = json!(steps.iter().map(|s| json!({ "count": s.count, "seconds": s.seconds })).collect::<Vec<_>>());
    sqlx::query(
        "INSERT INTO server_sanctions (server_id, enabled, steps, expire_days, channel_id) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (server_id) DO UPDATE SET enabled = $2, steps = $3, expire_days = $4, channel_id = $5",
    )
    .bind(id)
    .bind(r.enabled)
    .bind(&steps)
    .bind(r.expire_days)
    .bind(r.channel_id)
    .execute(&st.db)
    .await?;
    servers::audit(&st, id, u.id, "sanctions_update", "server", Some(id), json!({ "enabled": r.enabled, "steps": steps, "expire_days": r.expire_days })).await;
    Ok(Json(load(&st, id).await?))
}

fn length(secs: i64) -> String {
    let (n, unit) = if secs >= DAY { (secs / DAY, "jour") } else if secs >= 3600 { (secs / 3600, "heure") } else { (secs / 60, "minute") };
    format!("{n} {unit}{}", if n > 1 { "s" } else { "" })
}

/// Après un avertissement : applique le palier atteint et renvoie la phrase à ajouter à la notification
/// de la personne (combien d'avertissements il reste avant la suite).
pub async fn after_warn(st: &AppState, sid: i64, uid: i64) -> String {
    match apply(st, sid, uid).await {
        Ok(t) => t,
        Err(e) => {
            tracing::warn!(sid, "sanctions progressives : {e:?}");
            String::new()
        }
    }
}

async fn apply(st: &AppState, sid: i64, uid: i64) -> ApiResult<String> {
    let rules = load(st, sid).await?;
    let total: i64 = sqlx::query_scalar("SELECT count(*) FROM mod_cases WHERE server_id = $1 AND user_id = $2 AND kind = 'warn' AND created_at > now() - make_interval(days => $3)")
        .bind(sid)
        .bind(uid)
        .bind(rules["expire_days"].as_i64().unwrap_or(90) as i32)
        .fetch_one(&st.db)
        .await?;
    crate::bots::quarantine::on_warn(st, sid, uid, total).await;
    if rules["enabled"] != true {
        return Ok(String::new());
    }
    let steps = rules["steps"].as_array().cloned().unwrap_or_default();
    let next = steps.iter().filter_map(|s| s["count"].as_i64()).filter(|c| *c > total).min();
    let left = next.map(|n| match n - total {
        1 => "Au prochain avertissement, une sanction plus forte s'applique.".to_string(),
        k => format!("Encore {k} avertissements avant une sanction plus forte."),
    });
    let Some(step) = steps.iter().filter(|s| s["count"].as_i64().is_some_and(|c| c <= total)).max_by_key(|s| s["count"].as_i64()) else {
        return Ok(left.unwrap_or_default());
    };
    let secs = step["seconds"].as_i64().unwrap_or(0);
    let mut told = String::new();
    // L'équipe et le propriétaire ne sont jamais exclus par une règle : l'équipe décide.
    let staff = super::reports::team(st, sid).await?.contains(&uid);
    let line = if secs > 0 && !staff {
        let until: chrono::DateTime<chrono::Utc> = sqlx::query_scalar(
            "UPDATE server_members SET timeout_until = GREATEST(coalesce(timeout_until, now()), now() + make_interval(secs => $3)) WHERE server_id = $1 AND user_id = $2 RETURNING timeout_until",
        )
        .bind(sid)
        .bind(uid)
        .bind(secs as f64)
        .fetch_one(&st.db)
        .await?;
        crate::features::cases::record(st, sid, uid, None, "timeout", &format!("{total} avertissements"), json!({ "seconds": secs, "auto": true })).await;
        servers::audit(st, sid, 0, "member_timeout", "user", Some(uid), json!({ "seconds": secs, "reason": format!("{total} avertissements") })).await;
        st.hub.send_user(uid, &event("MEMBER_TIMEOUT", json!({ "server_id": sid, "until": until })));
        crate::voice::revalidate(st, Some(sid)).await;
        told = format!("Vous ne pouvez plus écrire ni parler pendant {}. ", length(secs));
        format!("<@{uid}> a {total} avertissements : exclusion de {}.", length(secs))
    } else {
        super::reports::alert_team(st, sid, &format!("Un membre a {total} avertissements : à vous de décider."), "reports", &[uid]).await?;
        format!("<@{uid}> a {total} avertissements. À l'équipe de décider de la suite.")
    };
    if let Some(cid) = rules["channel_id"].as_i64() {
        let _ = messaging::post_system_message(st, cid, &line, vec![]).await;
    }
    Ok(format!("{told}{}", left.unwrap_or_default()))
}
