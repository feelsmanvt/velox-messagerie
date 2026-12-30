//! « Trouver une date » : chacun coche les créneaux où il est libre, le meilleur ressort tout seul.

use axum::{
    extract::{Path, State},
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use super::clean;
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging::{self, ChannelCtx},
    notifications::event,
    servers::perm,
    state::AppState,
    users::MINI_USER_SQL,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/channels/{id}/date-polls", post(create)).route("/date-polls/{id}", get(show).put(answer).delete(close))
}

#[derive(Deserialize)]
struct Create {
    title: String,
    slots: Vec<DateTime<Utc>>,
    ends_at: Option<DateTime<Utc>>,
}

async fn create(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Create>) -> ApiResult<Json<Value>> {
    let ctx = messaging::channel_ctx(&st, u.id, id).await?;
    if ctx.server_id.is_none() {
        return Err(AppError::bad_request("Le choix d'une date se publie dans le salon d'un serveur"));
    }
    st.actions.check(&st.db, u.id, "social_card")?;
    let title = clean(&r.title, 120);
    let mut slots = r.slots;
    slots.sort();
    slots.dedup();
    let now = Utc::now();
    if title.is_empty() || !(2..=10).contains(&slots.len()) {
        return Err(AppError::bad_request("Donnez une question et de 2 à 10 dates différentes"));
    }
    if slots.iter().any(|s| *s < now || *s > now + chrono::Duration::days(366)) || r.ends_at.is_some_and(|e| e < now || e > now + chrono::Duration::days(366)) {
        return Err(AppError::bad_request("Choisissez des dates à venir, dans l'année"));
    }
    crate::features::automod::check(&st, &u, &ctx, &title).await?;
    let pid: i64 = sqlx::query_scalar("INSERT INTO date_polls (channel_id, author_id, title, slots, ends_at) VALUES ($1,$2,$3,$4,$5) RETURNING id").bind(id).bind(u.id).bind(&title).bind(&slots).bind(r.ends_at).fetch_one(&st.db).await?;
    match super::post_card(&st, &u, &ctx, "dates", format!("[[dates:{pid}]]")).await {
        Ok(v) => Ok(Json(v)),
        Err(e) => {
            let _ = sqlx::query("DELETE FROM date_polls WHERE id = $1").bind(pid).execute(&st.db).await;
            Err(e)
        }
    }
}

async fn load(st: &AppState, uid: i64, id: i64) -> ApiResult<(i64, ChannelCtx)> {
    let gone = || AppError::not_found("Ce choix de date n'existe plus");
    let (ch, author): (i64, i64) = sqlx::query_as("SELECT channel_id, author_id FROM date_polls WHERE id = $1").bind(id).fetch_optional(&st.db).await?.ok_or_else(gone)?;
    Ok((author, messaging::channel_ctx(st, uid, ch).await.map_err(|_| gone())?))
}

async fn view(st: &AppState, id: i64) -> ApiResult<Value> {
    let mut v: Value = sqlx::query_scalar(&format!(
        "SELECT jsonb_build_object('id', p.id, 'channel_id', p.channel_id, 'author_id', p.author_id, 'title', p.title, 'slots', to_jsonb(p.slots), 'ends_at', p.ends_at,
            'closed', p.closed_at IS NOT NULL OR coalesce(p.ends_at <= now(), FALSE),
            'answers', (SELECT coalesce(jsonb_agg(jsonb_build_object('user', {MINI_USER_SQL}, 'picks', to_jsonb(a.picks)) ORDER BY a.at), '[]') FROM date_poll_answers a JOIN users u ON u.id = a.user_id WHERE a.poll_id = p.id))
         FROM date_polls p WHERE p.id = $1"
    ))
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    let n = v["slots"].as_array().map_or(0, |s| s.len());
    let picks: Vec<Vec<i64>> = v["answers"].as_array().into_iter().flatten().map(|a| a["picks"].as_array().into_iter().flatten().filter_map(|x| x.as_i64()).collect()).collect();
    v["best"] = json!(best(n, &picks));
    Ok(v)
}

/// Créneau où le plus de personnes sont libres ; le premier en cas d'égalité, aucun sans réponse.
fn best(slots: usize, picks: &[Vec<i64>]) -> Option<usize> {
    let count = |i: usize| picks.iter().filter(|p| p.contains(&(i as i64))).count();
    (0..slots).rev().max_by_key(|i| count(*i)).filter(|i| count(*i) > 0)
}

async fn show(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    load(&st, u.id, id).await?;
    Ok(Json(view(&st, id).await?))
}

async fn changed(st: &AppState, ctx: &ChannelCtx, id: i64) {
    messaging::emit(st, ctx, event("CARD_UPDATE", json!({ "kind": "dates", "id": id }))).await;
}

#[derive(Deserialize)]
struct Answer {
    picks: Vec<i32>,
}

async fn answer(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Answer>) -> ApiResult<Json<Value>> {
    let (_, ctx) = load(&st, u.id, id).await?;
    if let Some(sid) = ctx.server_id {
        messaging::server_write_guard(&st, sid, u.id).await?;
    }
    let mut picks = r.picks;
    picks.sort_unstable();
    picks.dedup();
    let done = sqlx::query(
        "INSERT INTO date_poll_answers (poll_id, user_id, picks)
         SELECT p.id, $2, $3 FROM date_polls p WHERE p.id = $1 AND p.closed_at IS NULL AND coalesce(p.ends_at > now(), TRUE)
           AND ((SELECT count(*) FROM date_poll_answers WHERE poll_id = p.id) < 200 OR EXISTS(SELECT 1 FROM date_poll_answers WHERE poll_id = p.id AND user_id = $2))
           AND NOT EXISTS(SELECT 1 FROM unnest($3::int[]) x WHERE x < 0 OR x >= cardinality(p.slots))
         ON CONFLICT (poll_id, user_id) DO UPDATE SET picks = EXCLUDED.picks",
    )
    .bind(id)
    .bind(u.id)
    .bind(&picks)
    .execute(&st.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::bad_request("Ce choix de date est terminé, ou ce créneau n'existe pas"));
    }
    changed(&st, &ctx, id).await;
    Ok(Json(view(&st, id).await?))
}

async fn close(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let (author, ctx) = load(&st, u.id, id).await?;
    if author != u.id && !ctx.can(perm::MANAGE_MESSAGES) {
        return Err(AppError::forbidden("Seule la personne qui a posé la question peut la fermer"));
    }
    sqlx::query("UPDATE date_polls SET closed_at = now() WHERE id = $1 AND closed_at IS NULL").bind(id).execute(&st.db).await?;
    changed(&st, &ctx, id).await;
    Ok(Json(view(&st, id).await?))
}

#[cfg(test)]
mod tests {
    #[test]
    fn meilleur_creneau() {
        assert_eq!(super::best(3, &[vec![0, 1], vec![1], vec![2]]), Some(1));
        assert_eq!(super::best(3, &[vec![2], vec![0]]), Some(0));
        assert_eq!(super::best(3, &[vec![], vec![]]), None);
    }
}
