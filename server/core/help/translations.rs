//! Traductions améliorées par les membres : proposition, votes, relecture par l'équipe Zouplin.
//!
//! Une phrase acceptée est affichée à tout le monde sans nouvelle version. Le client ne remplace que
//! des phrases qu'il connaît, et toujours comme du texte.

use axum::{
    extract::{Path, Query, State},
    http::header,
    response::IntoResponse,
    routing::{get, post, put},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::{staff, AuthUser},
    error::{ApiResult, AppError},
    notifications,
    social::clean,
    state::AppState,
    users,
};

const LANGS: [&str; 5] = ["en", "es", "ja", "de", "pt"];

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/translations", get(proposals).post(propose))
        .route("/translations/review", get(review_list))
        .route("/translations/live/{lang}", get(live))
        .route("/translations/{id}/vote", put(vote).delete(unvote))
        .route("/translations/{id}/review", post(review))
}

fn lang(l: &str) -> ApiResult<&'static str> {
    LANGS.into_iter().find(|x| *x == l).ok_or_else(|| AppError::bad_request("Langue inconnue"))
}

/// Valeurs entre accolades, dans l'ordre alphabétique : la proposition doit garder les mêmes.
fn holes(s: &str) -> Vec<&str> {
    let mut l: Vec<&str> = s.split('{').skip(1).filter_map(|p| p.split_once('}').map(|(a, _)| a)).collect();
    l.sort_unstable();
    l
}

/// Public : { phrase française : traduction }.
async fn live(State(st): State<AppState>, Path(l): Path<String>) -> ApiResult<impl IntoResponse> {
    let v: Value = sqlx::query_scalar("SELECT coalesce(jsonb_object_agg(source, proposal), '{}') FROM translations WHERE lang = $1 AND state = 'accepted'").bind(lang(&l)?).fetch_one(&st.db).await?;
    Ok(([(header::CACHE_CONTROL, "public, max-age=300")], Json(v)))
}

const ROW_SQL: &str = "jsonb_build_object('id', t.id, 'lang', t.lang, 'source', t.source, 'before', t.before, 'proposal', t.proposal, 'reason', t.reason, 'state', t.state, 'created_at', t.created_at,
    'author', (SELECT coalesce(nullif(u.display_name, ''), u.username) FROM users u WHERE u.id = t.author_id),
    'votes', (SELECT count(*) FROM translation_votes v WHERE v.translation_id = t.id), 'voted', EXISTS(SELECT 1 FROM translation_votes v WHERE v.translation_id = t.id AND v.user_id = $1))";

#[derive(Deserialize)]
struct Phrase {
    lang: String,
    source: String,
}

/// Propositions en attente pour une phrase.
async fn proposals(State(st): State<AppState>, u: AuthUser, Query(q): Query<Phrase>) -> ApiResult<Json<Value>> {
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(x.j), '[]') FROM (SELECT {ROW_SQL} AS j FROM translations t WHERE t.state = 'pending' AND t.lang = $2 AND md5(t.source) = md5($3) ORDER BY t.id LIMIT 10) x"
    ))
    .bind(u.id)
    .bind(lang(&q.lang)?)
    .bind(&q.source)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct Propose {
    lang: String,
    source: String,
    before: String,
    proposal: String,
    #[serde(default)]
    reason: String,
}

async fn propose(State(st): State<AppState>, u: AuthUser, Json(r): Json<Propose>) -> ApiResult<Json<Value>> {
    let l = lang(&r.lang)?;
    let proposal = clean(&r.proposal, 1500);
    if r.source.trim().is_empty() || r.source.len() > 4000 || r.before.len() > 6000 || r.source.contains('\0') || r.before.contains('\0') {
        return Err(AppError::bad_request("Phrase introuvable"));
    }
    if proposal.is_empty() || proposal == r.before.trim() {
        return Err(AppError::bad_request("Écrivez une traduction différente"));
    }
    if holes(&proposal) != holes(&r.source) {
        return Err(AppError::bad_request("Gardez les mots entre accolades, comme {0}"));
    }
    st.actions.check(&st.db, u.id, "translation_new")?;
    // La même proposition existe déjà : c'est un vote de plus.
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO translations (lang, source, before, proposal, reason, author_id) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (lang, md5(source), md5(proposal)) WHERE state = 'pending' DO UPDATE SET before = excluded.before RETURNING id",
    )
    .bind(l)
    .bind(&r.source)
    .bind(r.before.trim())
    .bind(&proposal)
    .bind(clean(&r.reason, 300))
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    sqlx::query("INSERT INTO translation_votes (translation_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING").bind(id).bind(u.id).execute(&st.db).await?;
    Ok(Json(json!({ "id": id })))
}

async fn vote(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "idea_vote")?;
    sqlx::query("INSERT INTO translation_votes (translation_id, user_id) SELECT id, $2 FROM translations WHERE id = $1 AND state = 'pending' ON CONFLICT DO NOTHING").bind(id).bind(u.id).execute(&st.db).await?;
    votes(&st, id).await
}

async fn unvote(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "idea_vote")?;
    sqlx::query("DELETE FROM translation_votes WHERE translation_id = $1 AND user_id = $2").bind(id).bind(u.id).execute(&st.db).await?;
    votes(&st, id).await
}

async fn votes(st: &AppState, id: i64) -> ApiResult<Json<Value>> {
    let n: Option<i64> = sqlx::query_scalar("SELECT (SELECT count(*) FROM translation_votes WHERE translation_id = t.id) FROM translations t WHERE id = $1 AND state = 'pending'").bind(id).fetch_optional(&st.db).await?;
    Ok(Json(json!({ "votes": n.ok_or_else(|| AppError::not_found("Proposition introuvable"))? })))
}

#[derive(Deserialize)]
struct ReviewQ {
    #[serde(default)]
    state: String,
    #[serde(default)]
    lang: String,
}

async fn review_list(State(st): State<AppState>, u: AuthUser, Query(q): Query<ReviewQ>) -> ApiResult<Json<Value>> {
    staff::require(&st, &u, "translations").await?;
    let state = if ["accepted", "refused"].contains(&q.state.as_str()) { q.state.as_str() } else { "pending" };
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT jsonb_build_object('pending', (SELECT count(*) FROM translations WHERE state = 'pending'), 'list', (SELECT coalesce(jsonb_agg(x.j), '[]') FROM (
            SELECT {ROW_SQL} AS j FROM translations t WHERE t.state = $2 AND ($3 = '' OR t.lang = $3)
            ORDER BY (SELECT count(*) FROM translation_votes v WHERE v.translation_id = t.id) DESC, t.id DESC LIMIT 200) x))"
    ))
    .bind(u.id)
    .bind(state)
    .bind(&q.lang)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct Review {
    accept: bool,
}

/// Accepter, refuser, ou retirer plus tard une phrase déjà acceptée.
async fn review(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Review>) -> ApiResult<Json<Value>> {
    staff::require(&st, &u, "translations").await?;
    let mut tx = st.db.begin().await?;
    let to = if r.accept { "accepted" } else { "refused" };
    let row: Option<(Option<i64>, String, String, String)> = sqlx::query_as("SELECT author_id, lang, source, proposal FROM translations WHERE id = $1 AND state <> $2 FOR UPDATE").bind(id).bind(to).fetch_optional(&mut *tx).await?;
    let (author, l, source, proposal) = row.ok_or_else(|| AppError::conflict("Cette proposition a déjà été relue"))?;
    if r.accept {
        // Deux acceptations en même temps pour la même phrase passent l'une après l'autre.
        sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))").bind(format!("translation:{l}:{source}")).execute(&mut *tx).await?;
        sqlx::query("UPDATE translations SET state = 'refused', reviewed_at = now() WHERE lang = $1 AND md5(source) = md5($2) AND state = 'accepted'").bind(&l).bind(&source).execute(&mut *tx).await?;
    }
    sqlx::query("UPDATE translations SET state = $2, reviewed_at = now() WHERE id = $1").bind(id).bind(to).execute(&mut *tx).await?;
    tx.commit().await?;
    if let Some(a) = author {
        if r.accept {
            users::unlock_achievement(&st, a, "translator").await;
        }
        if a != u.id {
            notifications::notify(&st, a, "reviewed", json!({ "what": "translation", "title": proposal, "accepted": r.accept, "reason": "" })).await;
        }
    }
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accolades() {
        assert_eq!(holes("{0} a {#1} amis"), holes("{#1} friends of {0}"));
        assert_ne!(holes("{0} a {#1} amis"), holes("{0} has friends"));
        assert_ne!(holes("{0}"), holes("{0} {0}"));
        assert!(holes("rien").is_empty());
    }
}
