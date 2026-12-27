//! Photos à vue unique (conversations privées et groupes chiffrés) : le fichier, déjà chiffré par
//! l'appareil, est rangé dans `.vue-unique`, hors des adresses publiques `/media` (donc jamais gardé
//! par un cache). Chaque destinataire le reçoit une seule fois ; il est effacé quand tout le monde
//! l'a ouvert, ou après 7 jours. Le serveur ne peut pas voir la photo.

use axum::{
    extract::{Multipart, Path, State},
    http::header,
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use std::path::PathBuf;
use uuid::Uuid;

use super::{can_write, channel_ctx, ChannelCtx};
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    notifications::event,
    servers::perm,
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/channels/{id}/view-once", post(upload).layer(crate::config::upload_body_limit()))
        .route("/channels/{id}/messages/{mid}/open", post(open))
}

fn dir(st: &AppState) -> PathBuf {
    st.cfg.media_dir.join(".vue-unique")
}

fn file(st: &AppState, id: Uuid) -> PathBuf {
    dir(st).join(id.simple().to_string())
}

/// Les serveurs en sont exclus : leur équipe doit pouvoir vérifier une image signalée.
fn check_place(ctx: &ChannelCtx) -> ApiResult<()> {
    if ctx.server_id.is_some() || !ctx.e2ee {
        return Err(AppError::bad_request("La vue unique est réservée aux conversations privées chiffrées"));
    }
    Ok(())
}

async fn upload(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, mut mp: Multipart) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    check_place(&ctx)?;
    can_write(&st, &u, &ctx).await?;
    if !ctx.can(perm::ATTACH_FILES) {
        return Err(AppError::forbidden("Vous ne pouvez pas envoyer de fichiers ici"));
    }
    st.actions.check(&st.db, u.id, "upload")?;
    let max = st.cfg.max_upload_mb * 1024 * 1024;
    while let Some(field) = mp.next_field().await.map_err(|_| AppError::bad_request("Envoi invalide"))? {
        if field.name() != Some("file") {
            continue;
        }
        let data = field.bytes().await.map_err(|_| AppError::bad_request("Fichier trop volumineux ou interrompu"))?;
        if data.is_empty() || data.len() > max {
            return Err(AppError::bad_request(format!("Taille maximale : {} Mo", st.cfg.max_upload_mb)));
        }
        let quota = crate::security::reserve_upload(&st, u.id, data.len() as u64).await?;
        let fid = Uuid::new_v4();
        let path = file(&st, fid);
        let written = tokio::fs::create_dir_all(dir(&st)).await.is_ok() && tokio::fs::write(&path, &data).await.is_ok();
        let saved = written
            && sqlx::query("INSERT INTO view_once_files (id, owner_id, channel_id) VALUES ($1,$2,$3)").bind(fid).bind(u.id).bind(id).execute(&st.db).await.is_ok();
        if !saved {
            let _ = tokio::fs::remove_file(&path).await;
            crate::security::release_upload(&st, quota).await;
            return Err(AppError::internal());
        }
        return Ok(Json(json!({ "id": fid })));
    }
    Err(AppError::bad_request("Champ « file » manquant"))
}

/// Réserve le fichier pour un message : seulement par la personne qui l'a envoyé, dans la même
/// conversation, et une seule fois.
pub(super) async fn claim(st: &AppState, user_id: i64, ctx: &ChannelCtx, fid: Uuid) -> ApiResult<()> {
    check_place(ctx)?;
    let ok = sqlx::query("UPDATE view_once_files SET sent = TRUE WHERE id = $1 AND owner_id = $2 AND channel_id = $3 AND NOT sent AND erased_at IS NULL")
        .bind(fid)
        .bind(user_id)
        .bind(ctx.id)
        .execute(&st.db)
        .await?;
    if ok.rows_affected() == 0 {
        return Err(AppError::bad_request("Photo introuvable : envoyez-la à nouveau"));
    }
    Ok(())
}

/// Relie le fichier à son message et inscrit les personnes qui pourront l'ouvrir.
pub(super) async fn attach(st: &AppState, fid: Uuid, mid: i64, author: i64, audience: &[i64]) -> ApiResult<()> {
    sqlx::query("UPDATE view_once_files SET message_id = $2, expires_at = now() + interval '7 days' WHERE id = $1").bind(fid).bind(mid).execute(&st.db).await?;
    sqlx::query("INSERT INTO view_once_opens (message_id, user_id) SELECT $1, x FROM unnest($2::bigint[]) x WHERE x <> $3 ON CONFLICT DO NOTHING")
        .bind(mid)
        .bind(audience)
        .bind(author)
        .execute(&st.db)
        .await?;
    Ok(())
}

async fn open(State(st): State<AppState>, u: AuthUser, Path((id, mid)): Path<(i64, i64)>) -> ApiResult<Response> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    let row: Option<(Uuid, Option<i64>, Option<DateTime<Utc>>, bool)> = sqlx::query_as(
        "SELECT f.id, m.author_id, f.erased_at, f.expires_at <= now() FROM view_once_files f JOIN messages m ON m.id = f.message_id WHERE m.id = $1 AND m.channel_id = $2",
    )
    .bind(mid)
    .bind(id)
    .fetch_optional(&st.db)
    .await?;
    let (fid, author, erased, expired) = row.ok_or_else(|| AppError::not_found("Photo introuvable"))?;
    let seen: Option<Option<DateTime<Utc>>> =
        sqlx::query_scalar("SELECT opened_at FROM view_once_opens WHERE message_id = $1 AND user_id = $2").bind(mid).bind(u.id).fetch_optional(&st.db).await?;
    match seen {
        None => return Err(AppError::forbidden("Cette photo ne vous est pas destinée")),
        Some(Some(_)) => return Err(AppError::forbidden("Vous avez déjà ouvert cette photo")),
        Some(None) if erased.is_some() || expired => return Err(AppError::not_found("Cette photo a été effacée")),
        Some(None) => {}
    }
    // L'ouverture n'est enregistrée que si le fichier a pu être lu ; deux demandes en même temps ne
    // passent pas toutes les deux (la ligne est verrouillée par la première).
    let mut tx = st.db.begin().await?;
    let at: Option<DateTime<Utc>> =
        sqlx::query_scalar("UPDATE view_once_opens SET opened_at = now() WHERE message_id = $1 AND user_id = $2 AND opened_at IS NULL RETURNING opened_at")
            .bind(mid)
            .bind(u.id)
            .fetch_optional(&mut *tx)
            .await?;
    let at = at.ok_or_else(|| AppError::forbidden("Vous avez déjà ouvert cette photo"))?;
    let data = tokio::fs::read(file(&st, fid)).await.map_err(|_| AppError::not_found("Cette photo a été effacée"))?;
    tx.commit().await?;

    // Reste-t-il quelqu'un, encore dans la conversation, qui ne l'a pas ouverte ?
    let left: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM view_once_opens o JOIN channel_members c ON c.channel_id = $2 AND c.user_id = o.user_id WHERE o.message_id = $1 AND o.opened_at IS NULL)",
    )
    .bind(mid)
    .bind(ctx.root_id)
    .fetch_one(&st.db)
    .await?;
    if !left {
        erase(&st, fid).await;
    }
    let info = json!({"message_id": mid, "channel_id": id, "user_id": u.id, "at": at});
    st.hub.send_users(&[u.id], &event("VIEW_ONCE_OPEN", info.clone()));
    if let Some(a) = author {
        st.hub.send_users(&[a], &event("VIEW_ONCE_OPEN", info));
    }
    Ok((
        [(header::CONTENT_TYPE, "application/octet-stream"), (header::CACHE_CONTROL, "no-store"), (header::X_CONTENT_TYPE_OPTIONS, "nosniff")],
        data,
    )
        .into_response())
}

async fn erase(st: &AppState, fid: Uuid) {
    match tokio::fs::remove_file(file(st, fid)).await {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return, // nouvel essai au prochain passage
        _ => {}
    }
    let _ = sqlx::query("UPDATE view_once_files SET erased_at = now() WHERE id = $1").bind(fid).execute(&st.db).await;
}

/// Tâche de fond : efface les photos de plus de 7 jours, celles dont le message a été supprimé, celles
/// que plus personne n'attend, et les envois abandonnés depuis une heure.
pub async fn cleanup(st: &AppState) {
    let rows: Vec<(Uuid, Option<i64>, Option<i64>)> = sqlx::query_as(
        "SELECT f.id, f.message_id, f.channel_id FROM view_once_files f WHERE f.erased_at IS NULL AND (
            f.expires_at <= now()
            OR (f.message_id IS NULL AND f.created_at < now() - CASE WHEN f.sent THEN interval '1 minute' ELSE interval '1 hour' END)
            OR (f.message_id IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM view_once_opens o JOIN messages m ON m.id = o.message_id JOIN channels c ON c.id = m.channel_id
                JOIN channel_members cm ON cm.channel_id = coalesce(c.parent_channel_id, c.id) AND cm.user_id = o.user_id
                WHERE o.message_id = f.message_id AND o.opened_at IS NULL)))
         LIMIT 200",
    )
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    for (fid, mid, cid) in rows {
        erase(st, fid).await;
        let (Some(mid), Some(cid)) = (mid, cid) else { continue };
        let ids: Vec<i64> = sqlx::query_scalar(
            "SELECT cm.user_id FROM channels c JOIN channel_members cm ON cm.channel_id = coalesce(c.parent_channel_id, c.id) WHERE c.id = $1",
        )
        .bind(cid)
        .fetch_all(&st.db)
        .await
        .unwrap_or_default();
        st.hub.send_users(&ids, &event("VIEW_ONCE_OPEN", json!({"message_id": mid, "channel_id": cid, "erased_at": Utc::now()})));
    }
    // Lignes devenues inutiles (message supprimé, fichier effacé).
    let _ = sqlx::query("DELETE FROM view_once_files WHERE erased_at IS NOT NULL AND message_id IS NULL").execute(&st.db).await;
}

/// Message supprimé : le fichier part tout de suite.
pub(super) async fn drop_message(st: &AppState, mid: i64) {
    if let Ok(Some(fid)) = sqlx::query_scalar::<_, Uuid>("SELECT id FROM view_once_files WHERE message_id = $1 AND erased_at IS NULL").bind(mid).fetch_optional(&st.db).await {
        erase(st, fid).await;
    }
}
