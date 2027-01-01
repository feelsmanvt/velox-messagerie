//! Aide : boîte à idées et feuille de route (lisibles sans compte), signalement de bugs.
//!
//! Une idée est relue par l'équipe Zouplin avant d'être visible ; seul le propriétaire change son état.

mod translations;

use std::{path::PathBuf, time::Duration};

use axum::{
    extract::{DefaultBodyLimit, Multipart, Path, Query, State},
    http::header,
    response::{IntoResponse, Response},
    routing::{delete, get, patch, post, put},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    auth::{staff, AuthUser},
    error::{ApiResult, AppError},
    notifications,
    social::clean,
    state::AppState,
    users::MINI_USER_SQL,
};

const MAX_IMAGE: usize = 8 * 1024 * 1024;
const SHOWN: &str = "i.state IN ('open', 'planned', 'doing', 'done')";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/ideas", get(list).post(propose))
        .route("/ideas/review", get(review_list))
        .route("/ideas/{id}", patch(set_state).delete(remove))
        .route("/ideas/{id}/review", post(review))
        .route("/ideas/{id}/vote", put(vote).delete(unvote))
        .route("/ideas/{id}/comments", get(comments).post(comment))
        .route("/idea-comments/{id}", delete(remove_comment))
        .route("/me/ideas", get(mine))
        .route("/bugs", get(bugs).post(report_bug).layer(DefaultBodyLimit::max(MAX_IMAGE + 64 * 1024)))
        .route("/bugs/{id}", patch(set_bug).delete(remove_bug))
        .route("/bugs/{id}/image", get(bug_image))
        .merge(translations::routes())
}

// ------------------------------------------------------------------ Idées

#[derive(Deserialize)]
struct ListQ {
    #[serde(default)]
    sort: String,
    #[serde(default)]
    q: String,
    #[serde(default)]
    before: i64,
}

/// Public : seulement le pseudo affiché de l'auteur, jamais son identifiant ni son profil.
const IDEA_SQL: &str = "jsonb_build_object('id', i.id, 'title', i.title, 'content', i.content, 'state', i.state, 'reason', i.reason, 'created_at', i.created_at, 'done_at', i.done_at,
    'author', (SELECT coalesce(nullif(a.display_name, ''), a.username) FROM users a WHERE a.id = i.author_id),
    'votes', (SELECT count(*) FROM idea_votes v WHERE v.idea_id = i.id), 'comments', (SELECT count(*) FROM idea_comments c WHERE c.idea_id = i.id))";

async fn list(State(st): State<AppState>, Query(q): Query<ListQ>) -> ApiResult<Json<Value>> {
    let order = match q.sort.as_str() {
        "new" => "i.id DESC",
        _ => "(SELECT count(*) FROM idea_votes v WHERE v.idea_id = i.id) DESC, i.id DESC",
    };
    // La feuille de route montre tout ce qui est prévu, en cours ou fait.
    let only = if q.sort == "roadmap" { "i.state IN ('planned', 'doing', 'done')" } else { SHOWN };
    let word = format!("%{}%", clean(&q.q, 60).replace(['\\', '%', '_'], ""));
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(x.j), '[]') FROM (SELECT {IDEA_SQL} AS j FROM ideas i WHERE {only} AND (i.title ILIKE $1 OR i.content ILIKE $1) ORDER BY {order} OFFSET $2 LIMIT 50) x"
    ))
    .bind(word)
    .bind(q.before.clamp(0, 5000))
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct Propose {
    title: String,
    #[serde(default)]
    content: String,
}

async fn propose(State(st): State<AppState>, u: AuthUser, Json(r): Json<Propose>) -> ApiResult<Json<Value>> {
    let (title, content) = (clean(&r.title, 100), long(&r.content, 1000));
    if title.chars().count() < 6 {
        return Err(AppError::bad_request("Décrivez votre idée en quelques mots"));
    }
    st.actions.check(&st.db, u.id, "idea_new")?;
    let id: i64 = sqlx::query_scalar("INSERT INTO ideas (author_id, title, content) VALUES ($1,$2,$3) RETURNING id").bind(u.id).bind(title).bind(content).fetch_one(&st.db).await?;
    let _ = sqlx::query("INSERT INTO idea_votes (idea_id, user_id) VALUES ($1,$2)").bind(id).bind(u.id).execute(&st.db).await;
    Ok(Json(json!({ "id": id, "state": "pending" })))
}

/// Mes votes et mes propositions, y compris celles qui attendent.
async fn mine(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT jsonb_build_object('voted', (SELECT coalesce(jsonb_agg(idea_id), '[]') FROM idea_votes WHERE user_id = $1),
            'mine', (SELECT coalesce(jsonb_agg({IDEA_SQL} ORDER BY i.id DESC), '[]') FROM ideas i WHERE i.author_id = $1))"
    ))
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    let mut v = v;
    v["team"] = json!(staff::can(&st, &u, "idea_comments").await);
    v["owner"] = json!(u.is_owner());
    Ok(Json(v))
}

async fn visible(st: &AppState, id: i64) -> ApiResult<()> {
    let ok: bool = sqlx::query_scalar(&format!("SELECT EXISTS(SELECT 1 FROM ideas i WHERE i.id = $1 AND {SHOWN})")).bind(id).fetch_one(&st.db).await?;
    if ok { Ok(()) } else { Err(AppError::not_found("Idée introuvable")) }
}

async fn vote(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    visible(&st, id).await?;
    st.actions.check(&st.db, u.id, "idea_vote")?;
    sqlx::query("INSERT INTO idea_votes (idea_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING").bind(id).bind(u.id).execute(&st.db).await?;
    votes(&st, id).await
}

async fn unvote(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    visible(&st, id).await?;
    st.actions.check(&st.db, u.id, "idea_vote")?;
    sqlx::query("DELETE FROM idea_votes WHERE idea_id = $1 AND user_id = $2").bind(id).bind(u.id).execute(&st.db).await?;
    votes(&st, id).await
}

async fn votes(st: &AppState, id: i64) -> ApiResult<Json<Value>> {
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM idea_votes WHERE idea_id = $1").bind(id).fetch_one(&st.db).await?;
    Ok(Json(json!({ "votes": n })))
}

async fn comments(State(st): State<AppState>, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    visible(&st, id).await?;
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(x.j ORDER BY x.id), '[]') FROM (SELECT c.id, jsonb_build_object('id', c.id, 'content', c.content, 'created_at', c.created_at,
            'author', coalesce(nullif(u.display_name, ''), u.username), 'team', u.staff_role IS NOT NULL OR u.id = 1) AS j
         FROM idea_comments c JOIN users u ON u.id = c.author_id WHERE c.idea_id = $1 ORDER BY c.id DESC LIMIT 200) x",
    )
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct CommentReq {
    content: String,
}

async fn comment(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<CommentReq>) -> ApiResult<Json<Value>> {
    visible(&st, id).await?;
    let content = long(&r.content, 500);
    if content.is_empty() {
        return Err(AppError::bad_request("Écrivez un commentaire"));
    }
    st.actions.check(&st.db, u.id, "idea_comment")?;
    let cid: i64 = sqlx::query_scalar("INSERT INTO idea_comments (idea_id, author_id, content) VALUES ($1,$2,$3) RETURNING id").bind(id).bind(u.id).bind(content).fetch_one(&st.db).await?;
    Ok(Json(json!({ "id": cid })))
}

/// Son propre commentaire, ou n'importe lequel pour l'équipe Zouplin.
async fn remove_comment(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let staff = staff::can(&st, &u, "idea_comments").await;
    let n = sqlx::query("DELETE FROM idea_comments WHERE id = $1 AND (author_id = $2 OR $3)").bind(id).bind(u.id).bind(staff).execute(&st.db).await?.rows_affected();
    if n == 0 {
        return Err(AppError::not_found("Commentaire introuvable"));
    }
    Ok(Json(json!({ "ok": true })))
}

async fn review_list(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    staff::require(&st, &u, "ideas").await?;
    let v: Value = sqlx::query_scalar(&format!("SELECT coalesce(jsonb_agg({IDEA_SQL} ORDER BY i.id), '[]') FROM ideas i WHERE i.state = 'pending'")).fetch_one(&st.db).await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct Review {
    accept: bool,
    #[serde(default)]
    reason: String,
}

async fn review(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Review>) -> ApiResult<Json<Value>> {
    staff::require(&st, &u, "ideas").await?;
    let to = if r.accept { "open" } else { "refused" };
    // Une seule décision, même si deux personnes répondent en même temps.
    let row: Option<(Option<i64>, String)> = sqlx::query_as("UPDATE ideas SET state = $2, reason = $3 WHERE id = $1 AND state = 'pending' RETURNING author_id, title")
        .bind(id)
        .bind(to)
        .bind(clean(&r.reason, 300))
        .fetch_optional(&st.db)
        .await?;
    let (author, title) = row.ok_or_else(|| AppError::conflict("Cette idée a déjà été relue"))?;
    tell(&st, u.id, author, id, &title, to, &clean(&r.reason, 300)).await;
    Ok(Json(json!({ "state": to })))
}

#[derive(Deserialize)]
struct StateReq {
    state: String,
}

async fn set_state(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<StateReq>) -> ApiResult<Json<Value>> {
    if !u.is_owner() {
        return Err(AppError::forbidden("Seul le propriétaire de Zouplin change l'état d'une idée"));
    }
    if !["open", "planned", "doing", "done"].contains(&r.state.as_str()) {
        return Err(AppError::bad_request("État inconnu"));
    }
    let row: Option<(Option<i64>, String)> = sqlx::query_as(
        "UPDATE ideas SET state = $2, done_at = CASE WHEN $2 = 'done' THEN now() END WHERE id = $1 AND state IN ('open', 'planned', 'doing', 'done') AND state <> $2 RETURNING author_id, title",
    )
    .bind(id)
    .bind(&r.state)
    .fetch_optional(&st.db)
    .await?;
    if let Some((author, title)) = row {
        tell(&st, u.id, author, id, &title, &r.state, "").await;
    } else {
        visible(&st, id).await?;
    }
    Ok(Json(json!({ "state": r.state })))
}

async fn tell(st: &AppState, by: i64, author: Option<i64>, id: i64, title: &str, state: &str, reason: &str) {
    if let Some(a) = author.filter(|a| *a != by) {
        notifications::notify(st, a, "idea", json!({ "idea_id": id, "title": title, "state": state, "reason": reason })).await;
    }
}

/// L'auteur tant que l'idée attend ; l'équipe Zouplin à tout moment.
async fn remove(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let staff = staff::can(&st, &u, "ideas").await;
    let n = sqlx::query("DELETE FROM ideas WHERE id = $1 AND ($3 OR (author_id = $2 AND state IN ('pending', 'refused')))").bind(id).bind(u.id).bind(staff).execute(&st.db).await?.rows_affected();
    if n == 0 {
        return Err(AppError::not_found("Idée introuvable"));
    }
    Ok(Json(json!({ "ok": true })))
}

/// Texte de plusieurs lignes : retours à la ligne gardés, autres caractères invisibles retirés.
fn long(s: &str, max: usize) -> String {
    s.trim().chars().filter(|c| *c == '\n' || !c.is_control()).take(max).collect()
}

// ------------------------------------------------------------------ Bugs

fn path(st: &AppState, id: Uuid) -> PathBuf {
    st.cfg.media_dir.join(".bugs").join(id.simple().to_string())
}

/// Champs du formulaire : `what`, `how`, `device` (si accepté) et `file` (capture, facultative).
async fn report_bug(State(st): State<AppState>, u: AuthUser, mut mp: Multipart) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "bug_report")?;
    let bad = |_| AppError::bad_request("Envoi invalide");
    let (mut what, mut how, mut device) = (String::new(), String::new(), String::new());
    let mut image: Option<(Vec<u8>, String)> = None;
    while let Some(f) = mp.next_field().await.map_err(bad)? {
        match f.name().unwrap_or("").to_string().as_str() {
            "what" => what = long(&f.text().await.map_err(bad)?, 2000),
            "how" => how = long(&f.text().await.map_err(bad)?, 2000),
            "device" => device = clean(&f.text().await.map_err(bad)?, 300),
            "file" => {
                let mime = f.content_type().unwrap_or("").to_lowercase();
                let b = f.bytes().await.map_err(|_| AppError::bad_request("Capture trop volumineuse ou interrompue"))?;
                if b.is_empty() || b.len() > MAX_IMAGE {
                    return Err(AppError::bad_request("Taille maximale d'une capture : 8 Mo"));
                }
                if !matches!(mime.as_str(), "image/png" | "image/jpeg" | "image/webp") || !crate::media::sniff_ok(&mime, &b) {
                    return Err(AppError::bad_request("Choisissez une image JPEG, PNG ou WebP"));
                }
                image = Some((b.to_vec(), mime));
            }
            _ => {}
        }
    }
    if what.chars().count() < 10 {
        return Err(AppError::bad_request("Expliquez ce qui s'est passé en une phrase ou deux"));
    }
    let file = image.as_ref().map(|_| Uuid::new_v4());
    if let (Some((d, _)), Some(f)) = (&image, file) {
        let ok = tokio::fs::create_dir_all(st.cfg.media_dir.join(".bugs")).await.is_ok() && tokio::fs::write(path(&st, f), d).await.is_ok();
        if !ok {
            let _ = tokio::fs::remove_file(path(&st, f)).await;
            return Err(AppError::internal());
        }
    }
    let saved: Result<i64, _> = sqlx::query_scalar("INSERT INTO bug_reports (user_id, what, how, device, file, mime) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id")
        .bind(u.id)
        .bind(what)
        .bind(how)
        .bind(device)
        .bind(file)
        .bind(image.map(|i| i.1))
        .fetch_one(&st.db)
        .await;
    match saved {
        Ok(id) => Ok(Json(json!({ "id": id }))),
        Err(e) => {
            if let Some(f) = file {
                let _ = tokio::fs::remove_file(path(&st, f)).await;
            }
            Err(e.into())
        }
    }
}

#[derive(Deserialize)]
struct BugQ {
    #[serde(default)]
    status: String,
}

async fn bugs(State(st): State<AppState>, u: AuthUser, Query(q): Query<BugQ>) -> ApiResult<Json<Value>> {
    staff::require(&st, &u, "bugs").await?;
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(x.j ORDER BY x.id DESC), '[]') FROM (SELECT b.id, jsonb_build_object('id', b.id, 'what', b.what, 'how', b.how, 'device', b.device, 'image', b.file IS NOT NULL,
            'status', b.status, 'created_at', b.created_at, 'user', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = b.user_id)) AS j
         FROM bug_reports b WHERE b.status = $1 ORDER BY b.id DESC LIMIT 200) x"
    ))
    .bind(if q.status == "closed" { "closed" } else { "open" })
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct BugReq {
    status: String,
}

async fn set_bug(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<BugReq>) -> ApiResult<Json<Value>> {
    staff::require(&st, &u, "bugs").await?;
    if !["open", "closed"].contains(&r.status.as_str()) {
        return Err(AppError::bad_request("État inconnu"));
    }
    let row: Option<Option<i64>> = sqlx::query_scalar("UPDATE bug_reports SET status = $2, closed_at = CASE WHEN $2 = 'closed' THEN now() END WHERE id = $1 AND status <> $2 RETURNING user_id")
        .bind(id)
        .bind(&r.status)
        .fetch_optional(&st.db)
        .await?;
    if let Some(Some(author)) = row.filter(|_| r.status == "closed") {
        if author != u.id {
            notifications::notify(&st, author, "bug_closed", json!({ "bug_id": id })).await;
        }
    }
    Ok(Json(json!({ "ok": true })))
}

async fn remove_bug(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    staff::require(&st, &u, "bugs").await?;
    let file: Option<Option<Uuid>> = sqlx::query_scalar("DELETE FROM bug_reports WHERE id = $1 RETURNING file").bind(id).fetch_optional(&st.db).await?;
    if let Some(f) = file.ok_or_else(|| AppError::not_found("Signalement introuvable"))? {
        let _ = tokio::fs::remove_file(path(&st, f)).await;
    }
    Ok(Json(json!({ "ok": true })))
}

async fn bug_image(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Response> {
    staff::require(&st, &u, "bugs").await?;
    let gone = || AppError::not_found("Capture introuvable");
    let (file, mime): (Uuid, String) = sqlx::query_as("SELECT file, mime FROM bug_reports WHERE id = $1 AND file IS NOT NULL").bind(id).fetch_optional(&st.db).await?.ok_or_else(gone)?;
    let data = tokio::fs::read(path(&st, file)).await.map_err(|_| gone())?;
    Ok(([(header::CONTENT_TYPE, mime.as_str()), (header::CACHE_CONTROL, "private, no-store"), (header::X_CONTENT_TYPE_OPTIONS, "nosniff")], data).into_response())
}

/// Bugs traités depuis six mois et captures sans signalement (compte supprimé) : effacés, une fois par heure.
pub async fn cleanup(st: &AppState) {
    use std::sync::atomic::{AtomicU32, Ordering};
    static TURN: AtomicU32 = AtomicU32::new(0);
    if TURN.fetch_add(1, Ordering::Relaxed) % 60 != 0 {
        return;
    }
    let _ = sqlx::query("DELETE FROM bug_reports WHERE closed_at < now() - interval '180 days'").execute(&st.db).await;
    let _ = sqlx::query("DELETE FROM ideas WHERE state = 'refused' AND created_at < now() - interval '180 days'").execute(&st.db).await;
    let Ok(known) = sqlx::query_scalar::<_, Uuid>("SELECT file FROM bug_reports WHERE file IS NOT NULL").fetch_all(&st.db).await else { return };
    let Ok(mut dir) = tokio::fs::read_dir(st.cfg.media_dir.join(".bugs")).await else { return };
    while let Ok(Some(e)) = dir.next_entry().await {
        let Some(id) = e.file_name().to_str().and_then(|n| Uuid::parse_str(n).ok()) else { continue };
        let old = e.metadata().await.ok().and_then(|m| m.modified().ok()).and_then(|t| t.elapsed().ok()).is_some_and(|d| d > Duration::from_secs(600));
        if old && !known.contains(&id) {
            let _ = tokio::fs::remove_file(e.path()).await;
        }
    }
}
