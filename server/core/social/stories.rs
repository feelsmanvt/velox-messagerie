//! Stories : une photo ou un texte visible 24 heures par ses amis, ou par une de ses listes. La photo
//! n'est pas chiffrée de bout en bout (dit au moment de publier) ; elle est rangée hors des adresses
//! publiques `/media`, servie seulement aux personnes choisies, puis effacée du serveur.

use axum::{
    extract::{Multipart, Path, State},
    http::header,
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use serde_json::{json, Value};
use std::path::PathBuf;
use uuid::Uuid;

use super::clean;
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    notifications::event,
    state::AppState,
    users::MINI_USER_SQL,
};

const MAX_BYTES: usize = 10 * 1024 * 1024;
const MAX_LIVE: i64 = 20;

/// Story `s` visible par `$1` : la sienne, ou une où la personne a été choisie et est toujours amie.
const VISIBLE: &str = "s.expires_at > now() AND (s.user_id = $1 OR (EXISTS(SELECT 1 FROM story_audience a WHERE a.story_id = s.id AND a.user_id = $1)
    AND EXISTS(SELECT 1 FROM relationships r WHERE r.user_id = s.user_id AND r.other_id = $1 AND r.status = 'friend')
    AND NOT EXISTS(SELECT 1 FROM users x WHERE x.id = s.user_id AND x.banned_until > now())))";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/stories", get(feed).post(publish).layer(crate::config::upload_body_limit()))
        .route("/stories/{id}", delete(remove))
        .route("/stories/{id}/photo", get(photo))
        .route("/stories/{id}/view", post(view))
        .route("/stories/{id}/views", get(views))
}

fn path(st: &AppState, id: Uuid) -> PathBuf {
    st.cfg.media_dir.join(".stories").join(id.simple().to_string())
}

/// Stories de mes amis et les miennes, par personne : non vues d'abord, puis les plus récentes.
async fn feed(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let rows: Vec<(Value, Value, bool)> = sqlx::query_as(&format!(
        "SELECT {MINI_USER_SQL}, x.items, x.fresh FROM (
            SELECT s.user_id, max(s.id) AS last, bool_or(s.user_id <> $1 AND NOT EXISTS(SELECT 1 FROM story_audience a WHERE a.story_id = s.id AND a.user_id = $1 AND a.viewed_at IS NOT NULL)) AS fresh,
                jsonb_agg(jsonb_build_object('id', s.id, 'photo', s.file IS NOT NULL, 'text', s.content, 'style', s.style, 'replies', s.replies, 'created_at', s.created_at, 'expires_at', s.expires_at,
                    'list', CASE WHEN s.user_id = $1 THEN coalesce(s.list_name, '') END,
                    'views', CASE WHEN s.user_id = $1 THEN (SELECT count(*) FROM story_audience a WHERE a.story_id = s.id AND a.viewed_at IS NOT NULL) END,
                    'seen', s.user_id = $1 OR EXISTS(SELECT 1 FROM story_audience a WHERE a.story_id = s.id AND a.user_id = $1 AND a.viewed_at IS NOT NULL)) ORDER BY s.id) AS items
            FROM stories s WHERE {VISIBLE} GROUP BY s.user_id) x
         JOIN users u ON u.id = x.user_id ORDER BY (x.user_id = $1) DESC, x.fresh DESC, x.last DESC LIMIT 200",
    ))
    .bind(u.id)
    .fetch_all(&st.db)
    .await?;
    Ok(Json(Value::Array(rows.into_iter().map(|(user, items, fresh)| json!({ "user": user, "items": items, "fresh": fresh })).collect())))
}

/// Champs du formulaire : `file` (photo) ou rien, `text`, `style`, `list` (vide = tous les amis), `replies`.
async fn publish(State(st): State<AppState>, u: AuthUser, mut mp: Multipart) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "story")?;
    let (mut data, mut mime): (Option<Vec<u8>>, String) = (None, String::new());
    let (mut text, mut style, mut list, mut replies) = (String::new(), 0i32, None::<i64>, true);
    let bad = |_| AppError::bad_request("Envoi invalide");
    while let Some(f) = mp.next_field().await.map_err(bad)? {
        match f.name().unwrap_or("").to_string().as_str() {
            "file" => {
                mime = f.content_type().unwrap_or("").to_lowercase();
                let b = f.bytes().await.map_err(|_| AppError::bad_request("Photo trop volumineuse ou interrompue"))?;
                if b.is_empty() || b.len() > MAX_BYTES {
                    return Err(AppError::bad_request("Taille maximale d'une photo : 10 Mo"));
                }
                if !matches!(mime.as_str(), "image/png" | "image/jpeg" | "image/webp") || !crate::media::sniff_ok(&mime, &b) {
                    return Err(AppError::bad_request("Choisissez une photo JPEG, PNG ou WebP"));
                }
                data = Some(b.to_vec());
            }
            "text" => text = clean(&f.text().await.map_err(bad)?, 300),
            "style" => style = f.text().await.map_err(bad)?.parse().unwrap_or(0),
            "list" => list = f.text().await.map_err(bad)?.parse().ok(),
            "replies" => replies = f.text().await.map_err(bad)? != "false",
            _ => {}
        }
    }
    if data.is_none() && text.is_empty() {
        return Err(AppError::bad_request("Ajoutez une photo ou un texte"));
    }
    let live: i64 = sqlx::query_scalar("SELECT count(*) FROM stories WHERE user_id = $1 AND expires_at > now()").bind(u.id).fetch_one(&st.db).await?;
    if live >= MAX_LIVE {
        return Err(AppError::bad_request("20 stories au maximum en 24 heures"));
    }
    let list_name: Option<String> = match list {
        Some(l) => Some(
            sqlx::query_scalar("SELECT name FROM friend_lists WHERE id = $1 AND user_id = $2").bind(l).bind(u.id).fetch_optional(&st.db).await?.ok_or_else(|| AppError::not_found("Liste introuvable"))?,
        ),
        None => None,
    };
    let audience: Vec<i64> = sqlx::query_scalar(
        "SELECT r.other_id FROM relationships r WHERE r.user_id = $1 AND r.status = 'friend'
           AND ($2::bigint IS NULL OR EXISTS(SELECT 1 FROM friend_list_members m WHERE m.list_id = $2 AND m.user_id = r.other_id))",
    )
    .bind(u.id)
    .bind(list)
    .fetch_all(&st.db)
    .await?;
    if audience.is_empty() {
        return Err(AppError::bad_request(if list.is_some() { "Cette liste est vide : ajoutez-y des amis" } else { "Ajoutez d'abord des amis : personne ne pourrait voir cette story" }));
    }
    let file = data.as_ref().map(|_| Uuid::new_v4());
    let mut quota = None;
    if let (Some(d), Some(f)) = (&data, file) {
        quota = crate::security::reserve_upload(&st, u.id, d.len() as u64).await?;
        let p = path(&st, f);
        let ok = tokio::fs::create_dir_all(st.cfg.media_dir.join(".stories")).await.is_ok() && tokio::fs::write(&p, d).await.is_ok();
        if !ok {
            let _ = tokio::fs::remove_file(&p).await;
            crate::security::release_upload(&st, quota).await;
            return Err(AppError::internal());
        }
    }
    let saved: Result<i64, sqlx::Error> = async {
        let mut tx = st.db.begin().await?;
        let id: i64 = sqlx::query_scalar("INSERT INTO stories (user_id, file, mime, content, style, list_name, replies) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id")
            .bind(u.id)
            .bind(file)
            .bind(file.map(|_| mime))
            .bind(&text)
            .bind(style.clamp(0, 5))
            .bind(&list_name)
            .bind(replies)
            .fetch_one(&mut *tx)
            .await?;
        sqlx::query("INSERT INTO story_audience (story_id, user_id) SELECT $1, x FROM unnest($2::bigint[]) x").bind(id).bind(&audience).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(id)
    }
    .await;
    let id = match saved {
        Ok(id) => id,
        Err(e) => {
            if let Some(f) = file {
                let _ = tokio::fs::remove_file(path(&st, f)).await;
            }
            crate::security::release_upload(&st, quota).await;
            return Err(e.into());
        }
    };
    let mut to = audience;
    to.push(u.id);
    st.hub.send_users(&to, &event("STORY_UPDATE", json!({ "user_id": u.id })));
    super::quests::hit(&st, u.id, "story", &id.to_string()).await;
    Ok(Json(json!({ "id": id })))
}

async fn photo(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Response> {
    let row: Option<(Uuid, String)> = sqlx::query_as(&format!("SELECT s.file, s.mime FROM stories s WHERE s.id = $2 AND s.file IS NOT NULL AND {VISIBLE}")).bind(u.id).bind(id).fetch_optional(&st.db).await?;
    let gone = || AppError::not_found("Cette story n'est plus disponible");
    let (file, mime) = row.ok_or_else(gone)?;
    let data = tokio::fs::read(path(&st, file)).await.map_err(|_| gone())?;
    Ok(([(header::CONTENT_TYPE, mime.as_str()), (header::CACHE_CONTROL, "private, no-store"), (header::X_CONTENT_TYPE_OPTIONS, "nosniff")], data).into_response())
}

async fn view(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let author: Option<i64> = sqlx::query_scalar(&format!(
        "UPDATE story_audience v SET viewed_at = now() FROM stories s WHERE v.story_id = $2 AND v.user_id = $1 AND v.viewed_at IS NULL AND s.id = v.story_id AND {VISIBLE} RETURNING s.user_id"
    ))
    .bind(u.id)
    .bind(id)
    .fetch_optional(&st.db)
    .await?;
    if let Some(a) = author {
        st.hub.send_user(a, &event("STORY_UPDATE", json!({ "user_id": a })));
    }
    Ok(Json(json!({ "ok": true })))
}

/// Qui a vu : seulement pour l'auteur.
async fn views(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let mine: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM stories WHERE id = $1 AND user_id = $2 AND expires_at > now())").bind(id).bind(u.id).fetch_one(&st.db).await?;
    if !mine {
        return Err(AppError::not_found("Cette story n'est plus disponible"));
    }
    let list: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('user', {MINI_USER_SQL}, 'at', a.viewed_at) ORDER BY a.viewed_at DESC), '[]') FROM story_audience a JOIN users u ON u.id = a.user_id WHERE a.story_id = $1 AND a.viewed_at IS NOT NULL"
    ))
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(list))
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    // Fermée tout de suite pour tout le monde ; le fichier et la ligne partent juste après.
    let done = sqlx::query("UPDATE stories SET expires_at = now() WHERE id = $1 AND user_id = $2 AND expires_at > now()").bind(id).bind(u.id).execute(&st.db).await?;
    if done.rows_affected() == 0 {
        return Err(AppError::not_found("Cette story n'est plus disponible"));
    }
    let mut to: Vec<i64> = sqlx::query_scalar("SELECT user_id FROM story_audience WHERE story_id = $1").bind(id).fetch_all(&st.db).await?;
    to.push(u.id);
    erase(&st, Some(id)).await;
    st.hub.send_users(&to, &event("STORY_UPDATE", json!({ "user_id": u.id })));
    Ok(Json(json!({ "ok": true })))
}

async fn erase(st: &AppState, only: Option<i64>) {
    let rows: Vec<(i64, Option<Uuid>)> = sqlx::query_as("SELECT id, file FROM stories WHERE expires_at <= now() AND ($1::bigint IS NULL OR id = $1) LIMIT 500").bind(only).fetch_all(&st.db).await.unwrap_or_default();
    for (id, file) in rows {
        if let Some(f) = file {
            match tokio::fs::remove_file(path(st, f)).await {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => continue, // nouvel essai au prochain passage
                _ => {}
            }
        }
        let _ = sqlx::query("DELETE FROM stories WHERE id = $1").bind(id).execute(&st.db).await;
    }
}

/// Efface les stories de plus de 24 heures, et une fois par heure les fichiers sans story
/// (compte supprimé).
pub async fn cleanup(st: &AppState) {
    erase(st, None).await;
    use std::sync::atomic::{AtomicU32, Ordering};
    static TURN: AtomicU32 = AtomicU32::new(0);
    if TURN.fetch_add(1, Ordering::Relaxed) % 60 != 0 {
        return;
    }
    let Ok(known) = sqlx::query_scalar::<_, Uuid>("SELECT file FROM stories WHERE file IS NOT NULL").fetch_all(&st.db).await else { return };
    let Ok(mut dir) = tokio::fs::read_dir(st.cfg.media_dir.join(".stories")).await else { return };
    while let Ok(Some(e)) = dir.next_entry().await {
        let Some(id) = e.file_name().to_str().and_then(|n| Uuid::parse_str(n).ok()) else { continue };
        // Un envoi en cours a son fichier avant sa ligne : on laisse dix minutes.
        let old = e.metadata().await.ok().and_then(|m| m.modified().ok()).and_then(|t| t.elapsed().ok()).is_some_and(|d| d.as_secs() > 600);
        if old && !known.contains(&id) {
            let _ = tokio::fs::remove_file(e.path()).await;
        }
    }
}
