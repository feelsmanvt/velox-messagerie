//! « Faire de la place » : ses plus gros fichiers envoyés, et leur suppression définitive.
//! Le message reste, avec la mention « Fichier supprimé ».

use axum::{
    extract::{Query, State},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use super::audience_of;
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    notifications::event,
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/me/files", get(list)).route("/me/files/delete", post(remove))
}

/// Note l'auteur d'un fichier qui vient d'arriver.
pub async fn own(st: &AppState, name: &str, user_id: i64, size: u64) {
    let _ = sqlx::query("INSERT INTO media_files (name, user_id, size) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING").bind(name).bind(user_id).bind(size as i64).execute(&st.db).await;
}

/// Une ligne par fichier encore présent dans mes messages. `$1` = moi.
const MINE: &str = "SELECT m.id AS message_id, m.channel_id, m.created_at, m.encrypted, m.content, (a.n - 1)::int AS index, a.v AS file,
        CASE WHEN a.v->>'size' ~ '^[0-9]{1,12}$' THEN (a.v->>'size')::bigint ELSE 0 END AS size,
        CASE WHEN a.v->>'encrypted' = 'true' THEN 'private' WHEN a.v->>'mime' LIKE 'video/%' THEN 'video' WHEN a.v->>'mime' LIKE 'image/%' THEN 'image' WHEN a.v->>'mime' LIKE 'audio/%' THEN 'audio' ELSE 'other' END AS kind
    FROM messages m, jsonb_array_elements(m.attachments) WITH ORDINALITY a(v, n)
    WHERE m.author_id = $1 AND m.attachments <> '[]'::jsonb AND m.kind <> 'flame_photo' AND a.v->>'url' LIKE '/media/%'";

#[derive(Deserialize)]
struct ListQ {
    #[serde(default)]
    sort: String,
}

async fn list(State(st): State<AppState>, u: AuthUser, Query(q): Query<ListQ>) -> ApiResult<Json<Value>> {
    let order = if q.sort == "old" { "x.message_id, x.index" } else { "x.size DESC, x.message_id" };
    // Texte chiffré joint : lui seul contient le nom du fichier, que l'appareil déchiffre.
    let files: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('message_id', x.message_id, 'channel_id', x.channel_id, 'created_at', x.created_at, 'index', x.index, 'size', x.size, 'kind', x.kind,
            'file', x.file, 'content', CASE WHEN x.encrypted THEN x.content END, 'channel', (SELECT jsonb_build_object('name', c.name, 'server_id', c.server_id, 'parent', c.parent_channel_id) FROM channels c WHERE c.id = x.channel_id))
            ORDER BY {order}), '[]') FROM (SELECT * FROM ({MINE}) x ORDER BY {order} LIMIT 200) x"
    ))
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    let totals: Value = sqlx::query_scalar(&format!("SELECT coalesce(jsonb_object_agg(t.kind, t.s), '{{}}') FROM (SELECT x.kind, sum(x.size)::bigint AS s FROM ({MINE}) x GROUP BY x.kind) t"))
        .bind(u.id)
        .fetch_one(&st.db)
        .await?;
    Ok(Json(json!({ "files": files, "totals": totals })))
}

#[derive(Deserialize)]
struct Pick {
    message_id: i64,
    index: usize,
}
#[derive(Deserialize)]
struct RemoveReq {
    files: Vec<Pick>,
}

async fn remove(State(st): State<AppState>, u: AuthUser, Json(r): Json<RemoveReq>) -> ApiResult<Json<Value>> {
    if r.files.is_empty() || r.files.len() > 100 {
        return Err(AppError::bad_request("Choisissez entre 1 et 100 fichiers"));
    }
    let (mut n, mut freed) = (0, 0i64);
    for p in r.files {
        let mut tx = st.db.begin().await?;
        let row: Option<(i64, Value)> =
            sqlx::query_as("SELECT channel_id, attachments FROM messages WHERE id = $1 AND author_id = $2 FOR UPDATE").bind(p.message_id).bind(u.id).fetch_optional(&mut *tx).await?;
        let Some((cid, mut files)) = row else { continue };
        let Some(a) = files.get(p.index).cloned() else { continue };
        let Some(url) = a["url"].as_str().filter(|x| crate::media::is_own(x)).map(str::to_string) else { continue };
        let gone = json!({"deleted": true, "name": a["name"], "mime": a["mime"], "encrypted": a["encrypted"]});
        files[p.index] = gone.clone();
        sqlx::query("UPDATE messages SET attachments = $2 WHERE id = $1").bind(p.message_id).bind(&files).execute(&mut *tx).await?;
        // Copies de l'annonce chez les serveurs qui la suivent : le fichier disparaît aussi.
        let copies: Vec<(i64, i64, Value)> = sqlx::query_as(
            "UPDATE messages SET attachments = (SELECT jsonb_agg(CASE WHEN v->>'url' = $2 THEN $3 ELSE v END ORDER BY n) FROM jsonb_array_elements(attachments) WITH ORDINALITY x(v, n))
             WHERE copy_of = $1 AND attachments <> '[]'::jsonb RETURNING id, channel_id, attachments",
        )
        .bind(p.message_id)
        .bind(&url)
        .bind(&gone)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        n += 1;
        freed += a["size"].as_i64().unwrap_or(0);
        for (id, cid, files) in copies.into_iter().chain([(p.message_id, cid, files)]) {
            if let Ok((_, ids)) = audience_of(&st, cid).await {
                st.hub.send_users(&ids, &event("MESSAGE_UPDATE", json!({"id": id, "channel_id": cid, "attachments": files})));
            }
        }
        unlink(&st, u.id, &url, &a).await;
    }
    Ok(Json(json!({ "deleted": n, "freed": freed })))
}

/// Efface le fichier du disque s'il est à cette personne et que plus aucun message ne le montre. Un message
/// peut citer l'adresse du fichier d'un autre : sans cette vérification, on pourrait effacer sa photo de profil.
async fn unlink(st: &AppState, user_id: i64, url: &str, a: &Value) {
    let Some(name) = url.strip_prefix("/media/").filter(|n| !n.contains('/') && !n.starts_with('.')) else { return };
    let owner: Option<i64> = sqlx::query_scalar("SELECT user_id FROM media_files WHERE name = $1").bind(name).fetch_optional(&st.db).await.unwrap_or(None);
    let mine = match owner {
        Some(o) => o == user_id,
        // Envoyé avant ce registre : seulement ce qui ne peut pas servir d'image ou de son ailleurs.
        None => a["encrypted"] == json!(true) || a["mime"].as_str().is_some_and(|m| m.starts_with("video/")),
    };
    let used = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM messages WHERE attachments <> '[]'::jsonb AND attachments @> $1) OR EXISTS(SELECT 1 FROM capsules WHERE opened_at IS NULL AND attachments @> $1)
            OR EXISTS(SELECT 1 FROM scheduled_messages WHERE attachments @> $1)",
    )
    .bind(json!([{ "url": url }]))
    .fetch_one(&st.db)
    .await
    .unwrap_or(true);
    if mine && !used && tokio::fs::remove_file(st.cfg.media_dir.join(name)).await.is_ok() {
        let _ = sqlx::query("DELETE FROM media_files WHERE name = $1").bind(name).execute(&st.db).await;
    }
}
