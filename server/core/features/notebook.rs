//! Salons de notes : documentation collaborative façon Obsidian.
//!
//! Une note est un salon de type `note` : elle se range dans les catégories (= dossiers), se déplace
//! et se réordonne comme les autres salons, et suit leurs permissions (dérogations par rôle ou par
//! membre). Son contenu vit dans la table `notes`, séparé des messages.
//!
//! - Contenu Markdown, description, tags ; liens internes `[[Nom de la note]]` (rétroliens calculés ici).
//! - Sauvegarde avec numéro de version : une écriture faite sur une version dépassée est refusée
//!   (`conflict`) au lieu d'écraser le travail de l'autre.
//! - Historique : une version par session d'écriture, consultable et restaurable.
//! - Commentaires (avec réponses) dans un panneau séparé, jamais dans le contenu.
//! - Permissions : voir (VIEW_CHANNELS), créer, modifier, commenter, supprimer, gérer.

use axum::{
    extract::{Path, Query, State},
    routing::{get, patch, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging::{self, ChannelCtx},
    notifications::event,
    servers::{self, perm},
    state::AppState,
};

const MAX_CONTENT: usize = 200_000;
const MAX_TAGS: usize = 20;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/notes", get(list).post(create))
        .route("/channels/{cid}/note", get(read).put(save).patch(update_meta).delete(remove))
        .route("/channels/{cid}/note/revisions", get(revisions))
        .route("/channels/{cid}/note/revisions/{rid}", get(revision))
        .route("/channels/{cid}/note/revisions/{rid}/restore", post(restore))
        .route("/channels/{cid}/note/comments", get(comments).post(add_comment))
        .route("/note-comments/{id}", patch(edit_comment).delete(delete_comment))
}

/// Contexte d'une note : le salon doit être de type `note`, et visible.
async fn note_ctx(st: &AppState, user: i64, cid: i64) -> ApiResult<(ChannelCtx, i64)> {
    let ctx = messaging::channel_ctx(st, user, cid).await?;
    if ctx.kind != "note" {
        return Err(AppError::not_found("Note introuvable"));
    }
    let sid = ctx.server_id.ok_or_else(|| AppError::not_found("Note introuvable"))?;
    // Ligne de contenu créée à la première lecture (note créée par « Créer un salon »).
    sqlx::query("INSERT INTO notes (channel_id) VALUES ($1) ON CONFLICT DO NOTHING").bind(cid).execute(&st.db).await?;
    Ok((ctx, sid))
}

fn need(ctx: &ChannelCtx, p: i64, msg: &str) -> ApiResult<()> {
    if ctx.can(p) || ctx.can(perm::MANAGE_NOTES) {
        Ok(())
    } else {
        Err(AppError::forbidden(msg))
    }
}

/// Droits sur une note, envoyés au client pour afficher les bons boutons.
fn rights(ctx: &ChannelCtx, is_author: bool) -> Value {
    let manage = ctx.can(perm::MANAGE_NOTES);
    json!({
        "edit": manage || ctx.can(perm::EDIT_NOTES) || (is_author && ctx.can(perm::CREATE_NOTES)),
        "comment": manage || ctx.can(perm::COMMENT_NOTES),
        "delete": manage || ctx.can(perm::DELETE_NOTES),
        "manage": manage,
    })
}

fn clean_tags(tags: Vec<String>) -> ApiResult<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for t in tags {
        let t: String = t.trim().trim_start_matches('#').chars().filter(|c| !c.is_control()).take(32).collect::<String>().trim().to_lowercase();
        if !t.is_empty() && !out.contains(&t) {
            out.push(t);
        }
    }
    if out.len() > MAX_TAGS {
        return Err(AppError::bad_request("20 tags au maximum"));
    }
    Ok(out)
}

/// Prévient les membres qui voient la note (seulement des métadonnées : chacun relit le contenu
/// avec ses propres droits).
async fn notify(st: &AppState, sid: i64, cid: i64, kind: &str, data: Value) {
    if let Ok(ids) = servers::channel_audience(st, sid, Some(cid)).await {
        let mut d = data;
        d["channel_id"] = json!(cid);
        d["server_id"] = json!(sid);
        st.hub.send_users(&ids, &event(kind, d));
    }
}

// ------------------------------------------------------------------ Liste et recherche

#[derive(Deserialize)]
struct ListQ {
    /// Texte cherché dans le titre, la description et le contenu.
    q: Option<String>,
    tag: Option<String>,
    category: Option<i64>,
    author: Option<i64>,
    /// `updated` (défaut) ou `created`.
    sort: Option<String>,
}

async fn list(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Query(q): Query<ListQ>) -> ApiResult<Json<Value>> {
    servers::member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    let text = q.q.map(|s| s.trim().to_string()).filter(|s| !s.is_empty() && s.chars().count() <= 100);
    let pattern = text.as_ref().map(|t| format!("%{}%", t.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")));
    let tag = q.tag.map(|t| t.trim().trim_start_matches('#').to_lowercase()).filter(|t| !t.is_empty());
    let order = if q.sort.as_deref() == Some("created") { "coalesce(n.created_at, c.created_at) DESC" } else { "coalesce(n.updated_at, c.created_at) DESC" };
    let sql = format!(
        "SELECT coalesce(jsonb_agg(x ORDER BY rn), '[]') FROM (
           SELECT jsonb_build_object(
             'id', c.id, 'name', c.name, 'category_id', c.category_id, 'position', c.position,
             'tags', coalesce(n.tags, '{{}}'), 'description', coalesce(n.description, ''),
             'author_id', n.author_id, 'updated_by', n.updated_by,
             'created_at', coalesce(n.created_at, c.created_at), 'updated_at', coalesce(n.updated_at, c.created_at),
             'words', CASE WHEN trim(coalesce(n.content, '')) = '' THEN 0 ELSE array_length(regexp_split_to_array(trim(n.content), '\\s+'), 1) END,
             'links', coalesce((SELECT jsonb_agg(DISTINCT lower(trim(split_part(m[1], '|', 1)))) FROM regexp_matches(coalesce(n.content, ''), '\\[\\[([^\\]\\n]{{1,100}})\\]\\]', 'g') AS m), '[]'),
             'snippet', CASE WHEN $2::text IS NULL THEN NULL ELSE
               substring(n.content FROM greatest(1, position(lower($6) IN lower(n.content)) - 60) FOR 180) END
           ) AS x, row_number() OVER (ORDER BY {order}) AS rn
           FROM channels c LEFT JOIN notes n ON n.channel_id = c.id
           WHERE c.server_id = $1 AND c.kind = 'note'
             AND channel_perms(c.server_id, c.id, $7) & 1 <> 0
             AND ($2::text IS NULL OR c.name ILIKE $2 OR n.description ILIKE $2 OR n.content ILIKE $2 OR EXISTS (SELECT 1 FROM unnest(n.tags) t WHERE t ILIKE $2))
             AND ($3::text IS NULL OR $3 = ANY(n.tags))
             AND ($4::bigint IS NULL OR c.category_id = $4)
             AND ($5::bigint IS NULL OR n.author_id = $5)
         ) s"
    );
    let v: Value = sqlx::query_scalar(&sql)
        .bind(id)
        .bind(&pattern)
        .bind(&tag)
        .bind(q.category)
        .bind(q.author)
        .bind(text.unwrap_or_default())
        .bind(u.id)
        .fetch_one(&st.db)
        .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct CreateReq {
    name: String,
    category_id: Option<i64>,
    #[serde(default)]
    content: String,
    #[serde(default)]
    tags: Vec<String>,
}

async fn create(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<CreateReq>) -> ApiResult<Json<Value>> {
    let p = servers::member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    if p & (perm::CREATE_NOTES | perm::MANAGE_NOTES | perm::MANAGE_CHANNELS) == 0 {
        return Err(AppError::forbidden("Vous ne pouvez pas créer de note sur ce serveur"));
    }
    messaging::server_write_guard(&st, id, u.id).await?;
    st.actions.check(&st.db, u.id, "note_create")?;
    servers::check_channel_room(&st, id).await?;
    let name: String = r.name.trim().chars().filter(|c| !c.is_control()).collect();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(AppError::bad_request("Titre de note invalide (1 à 100 caractères)"));
    }
    if r.content.len() > MAX_CONTENT {
        return Err(AppError::bad_request("Note trop longue"));
    }
    if let Some(cat) = r.category_id {
        let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM categories WHERE id = $1 AND server_id = $2)").bind(cat).bind(id).fetch_one(&st.db).await?;
        if !ok {
            return Err(AppError::bad_request("Dossier introuvable"));
        }
    }
    let tags = clean_tags(r.tags)?;
    let mut tx = st.db.begin().await?;
    let (cid,): (i64,) = sqlx::query_as(
        "INSERT INTO channels (server_id, category_id, kind, name, position)
         VALUES ($1, $2, 'note', $3, coalesce((SELECT max(position) + 1 FROM channels WHERE server_id = $1 AND category_id IS NOT DISTINCT FROM $2), 0))
         RETURNING id",
    )
    .bind(id)
    .bind(r.category_id)
    .bind(&name)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("INSERT INTO notes (channel_id, content, tags, author_id, updated_by) VALUES ($1, $2, $3, $4, $4)")
        .bind(cid)
        .bind(&r.content)
        .bind(&tags)
        .bind(u.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO note_revisions (channel_id, version, title, content, author_id) VALUES ($1, 1, $2, $3, $4)")
        .bind(cid)
        .bind(&name)
        .bind(&r.content)
        .bind(u.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    servers::audit(&st, id, u.id, "channel_create", "channel", Some(cid), json!({"name": name, "kind": "note"})).await;
    servers::broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(json!({"id": cid, "name": name, "server_id": id, "category_id": r.category_id, "kind": "note"})))
}

// ------------------------------------------------------------------ Lecture et écriture

async fn note_json(st: &AppState, ctx: &ChannelCtx, sid: i64, cid: i64, user: i64) -> ApiResult<Value> {
    let mut v: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'id', c.id, 'server_id', c.server_id, 'name', c.name, 'category_id', c.category_id,
            'content', n.content, 'description', n.description, 'tags', n.tags,
            'author_id', n.author_id, 'updated_by', n.updated_by, 'version', n.version,
            'created_at', n.created_at, 'updated_at', n.updated_at,
            'comments', (SELECT count(*) FROM note_comments k WHERE k.channel_id = c.id))
         FROM channels c JOIN notes n ON n.channel_id = c.id WHERE c.id = $1",
    )
    .bind(cid)
    .fetch_one(&st.db)
    .await?;
    let name = v["name"].as_str().unwrap_or_default().to_lowercase();
    // Rétroliens : notes visibles du serveur qui contiennent [[Ce titre]] ou [[Ce titre|texte]].
    let back: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.name), '[]')
         FROM channels c JOIN notes n ON n.channel_id = c.id
         WHERE c.server_id = $1 AND c.kind = 'note' AND c.id <> $2
           AND channel_perms(c.server_id, c.id, $4) & 1 <> 0
           AND (position('[[' || $3 || ']]' IN lower(n.content)) > 0 OR position('[[' || $3 || '|' IN lower(n.content)) > 0)",
    )
    .bind(sid)
    .bind(cid)
    .bind(&name)
    .bind(user)
    .fetch_one(&st.db)
    .await?;
    let is_author = v["author_id"].as_i64() == Some(user);
    v["backlinks"] = back;
    v["rights"] = rights(ctx, is_author);
    Ok(v)
}

async fn read(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>) -> ApiResult<Json<Value>> {
    let (ctx, sid) = note_ctx(&st, u.id, cid).await?;
    Ok(Json(note_json(&st, &ctx, sid, cid, u.id).await?))
}

#[derive(Deserialize)]
struct SaveReq {
    content: String,
    /// Version sur laquelle la modification a été faite.
    base_version: i32,
}

/// Enregistre une nouvelle version du contenu, ou signale un conflit (`conflict: true`) si la note a
/// changé depuis `base_version`, sans rien écraser.
async fn write_content(st: &AppState, sid: i64, cid: i64, user: i64, content: &str, base: i32) -> ApiResult<Option<i32>> {
    if content.len() > MAX_CONTENT {
        return Err(AppError::bad_request("Note trop longue (200 000 caractères au maximum)"));
    }
    let mut tx = st.db.begin().await?;
    let cur: Option<(i32, String)> = sqlx::query_as("SELECT version, content FROM notes WHERE channel_id = $1 FOR UPDATE").bind(cid).fetch_optional(&mut *tx).await?;
    let (version, old) = cur.ok_or_else(|| AppError::not_found("Note introuvable"))?;
    if version != base {
        return Ok(None);
    }
    if old == content {
        return Ok(Some(version));
    }
    let next = version + 1;
    sqlx::query("UPDATE notes SET content = $2, version = $3, updated_by = $4, updated_at = now() WHERE channel_id = $1")
        .bind(cid)
        .bind(content)
        .bind(next)
        .bind(user)
        .execute(&mut *tx)
        .await?;
    // Même personne, moins de 5 minutes : la version en cours est complétée (jamais celle de la
    // création, gardée telle quelle).
    let last: Option<(i64, Option<i64>, bool)> = sqlx::query_as(
        "SELECT id, author_id, version > 1 AND updated_at > now() - interval '5 minutes' FROM note_revisions WHERE channel_id = $1 ORDER BY id DESC LIMIT 1",
    )
    .bind(cid)
    .fetch_optional(&mut *tx)
    .await?;
    let title: String = sqlx::query_scalar("SELECT name FROM channels WHERE id = $1").bind(cid).fetch_one(&mut *tx).await?;
    match last {
        Some((rid, Some(a), true)) if a == user => {
            sqlx::query("UPDATE note_revisions SET content = $2, version = $3, title = $4, updated_at = now() WHERE id = $1")
                .bind(rid)
                .bind(content)
                .bind(next)
                .bind(&title)
                .execute(&mut *tx)
                .await?;
        }
        _ => {
            sqlx::query("INSERT INTO note_revisions (channel_id, version, title, content, author_id) VALUES ($1, $2, $3, $4, $5)")
                .bind(cid)
                .bind(next)
                .bind(&title)
                .bind(content)
                .bind(user)
                .execute(&mut *tx)
                .await?;
        }
    }
    // Historique limité aux 200 dernières versions.
    sqlx::query("DELETE FROM note_revisions WHERE channel_id = $1 AND id NOT IN (SELECT id FROM note_revisions WHERE channel_id = $1 ORDER BY id DESC LIMIT 200)")
        .bind(cid)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    notify(st, sid, cid, "NOTE_UPDATE", json!({"version": next, "updated_by": user})).await;
    Ok(Some(next))
}

/// Ajoute un texte en haut d'une note au nom de `by` (compte rendu de réunion). Si la note est pleine,
/// une suite est créée à côté, avec les mêmes droits, et le salon vocal l'utilise ensuite.
pub async fn prepend(st: &AppState, cid: i64, by: Option<i64>, text: &str) -> ApiResult<()> {
    let sid: i64 = sqlx::query_scalar("SELECT server_id FROM channels WHERE id = $1 AND kind = 'note'").bind(cid).fetch_optional(&st.db).await?.ok_or_else(|| AppError::not_found("Note introuvable"))?;
    let by = match by {
        Some(b) => b,
        None => sqlx::query_scalar("SELECT owner_id FROM servers WHERE id = $1").bind(sid).fetch_one(&st.db).await?,
    };
    sqlx::query("INSERT INTO notes (channel_id) VALUES ($1) ON CONFLICT DO NOTHING").bind(cid).execute(&st.db).await?;
    for _ in 0..5 {
        let (version, old): (i32, String) = sqlx::query_as("SELECT version, content FROM notes WHERE channel_id = $1").bind(cid).fetch_one(&st.db).await?;
        let new = if old.trim().is_empty() { text.to_string() } else { format!("{text}\n---\n\n{old}") };
        if new.len() > MAX_CONTENT {
            servers::check_channel_room(st, sid).await?;
            let mut tx = st.db.begin().await?;
            let next: i64 = sqlx::query_scalar("INSERT INTO channels (server_id, category_id, kind, name, position) SELECT server_id, category_id, 'note', left(name, 90) || ' (suite)', position FROM channels WHERE id = $1 RETURNING id").bind(cid).fetch_one(&mut *tx).await?;
            sqlx::query("INSERT INTO channel_overwrites (channel_id, kind, target_id, allow, deny) SELECT $2, kind, target_id, allow, deny FROM channel_overwrites WHERE channel_id = $1").bind(cid).bind(next).execute(&mut *tx).await?;
            sqlx::query("INSERT INTO notes (channel_id, content, author_id, updated_by) VALUES ($1, $2, $3, $3)").bind(next).bind(text).bind(by).execute(&mut *tx).await?;
            sqlx::query("UPDATE channels SET meeting_note_id = $2 WHERE meeting_note_id = $1").bind(cid).bind(next).execute(&mut *tx).await?;
            tx.commit().await?;
            servers::broadcast_server(st, sid, event("SERVER_UPDATE", json!({"server_id": sid}))).await;
            return Ok(());
        }
        if write_content(st, sid, cid, by, &new, version).await?.is_some() {
            return Ok(());
        }
    }
    Err(AppError::conflict("La note change trop vite : réessayez"))
}

async fn save(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>, Json(r): Json<SaveReq>) -> ApiResult<Json<Value>> {
    let (ctx, sid) = note_ctx(&st, u.id, cid).await?;
    let author: Option<i64> = sqlx::query_scalar("SELECT author_id FROM notes WHERE channel_id = $1").bind(cid).fetch_one(&st.db).await?;
    if !rights(&ctx, author == Some(u.id))["edit"].as_bool().unwrap_or(false) {
        return Err(AppError::forbidden("Vous ne pouvez pas modifier cette note"));
    }
    messaging::server_write_guard(&st, sid, u.id).await?;
    match write_content(&st, sid, cid, u.id, &r.content, r.base_version).await? {
        Some(v) => Ok(Json(json!({"ok": true, "version": v}))),
        None => Ok(Json(json!({"ok": false, "conflict": true, "note": note_json(&st, &ctx, sid, cid, u.id).await?}))),
    }
}

#[derive(Deserialize)]
struct MetaReq {
    name: Option<String>,
    description: Option<String>,
    tags: Option<Vec<String>>,
    /// Dossier (catégorie) ; 0 = hors dossier.
    category_id: Option<i64>,
    position: Option<i32>,
}

/// Titre, description et tags (permission « modifier ») ; dossier et position (permission « gérer »).
async fn update_meta(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>, Json(r): Json<MetaReq>) -> ApiResult<Json<Value>> {
    let (ctx, sid) = note_ctx(&st, u.id, cid).await?;
    let author: Option<i64> = sqlx::query_scalar("SELECT author_id FROM notes WHERE channel_id = $1").bind(cid).fetch_one(&st.db).await?;
    let rg = rights(&ctx, author == Some(u.id));
    if (r.name.is_some() || r.description.is_some() || r.tags.is_some()) && !rg["edit"].as_bool().unwrap_or(false) {
        return Err(AppError::forbidden("Vous ne pouvez pas modifier cette note"));
    }
    if (r.category_id.is_some() || r.position.is_some()) && !ctx.can(perm::MANAGE_NOTES) && !ctx.can(perm::MANAGE_CHANNELS) {
        return Err(AppError::forbidden("Déplacer une note demande la permission « Gérer les notes »"));
    }
    messaging::server_write_guard(&st, sid, u.id).await?;
    let name = match r.name {
        Some(n) => {
            // Ni contrôle ni crochet : le titre est recopié dans les liens [[…]] des autres notes.
            let n: String = n.trim().chars().filter(|c| !c.is_control() && *c != '[' && *c != ']' && *c != '|').collect();
            if n.is_empty() || n.chars().count() > 100 {
                return Err(AppError::bad_request("Titre de note invalide (1 à 100 caractères)"));
            }
            Some(n)
        }
        None => None,
    };
    let description = r.description.map(|d| d.trim().chars().take(300).collect::<String>());
    let tags = r.tags.map(clean_tags).transpose()?;
    if let Some(cat) = r.category_id.filter(|c| *c != 0) {
        let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM categories WHERE id = $1 AND server_id = $2)").bind(cat).bind(sid).fetch_one(&st.db).await?;
        if !ok {
            return Err(AppError::bad_request("Dossier introuvable"));
        }
    }
    let old_name: String = sqlx::query_scalar("SELECT name FROM channels WHERE id = $1").bind(cid).fetch_one(&st.db).await?;
    sqlx::query(
        "UPDATE channels SET name = coalesce($2, name),
            category_id = CASE WHEN $3::bigint IS NULL THEN category_id WHEN $3 = 0 THEN NULL ELSE $3 END,
            position = coalesce($4, position)
         WHERE id = $1",
    )
    .bind(cid)
    .bind(&name)
    .bind(r.category_id)
    .bind(r.position)
    .execute(&st.db)
    .await?;
    sqlx::query("UPDATE notes SET description = coalesce($2, description), tags = coalesce($3, tags), updated_at = CASE WHEN $2::text IS NULL AND $3::text[] IS NULL THEN updated_at ELSE now() END WHERE channel_id = $1")
        .bind(cid)
        .bind(&description)
        .bind(&tags)
        .execute(&st.db)
        .await?;
    // Renommage : les liens [[Ancien titre]] des autres notes suivent.
    if let Some(n) = name.as_ref().filter(|n| **n != old_name) {
        let others: Vec<(i64, String, i32)> = sqlx::query_as(
            "SELECT n.channel_id, n.content, n.version FROM notes n JOIN channels c ON c.id = n.channel_id
             WHERE c.server_id = $1 AND position('[[' || lower($2) IN lower(n.content)) > 0",
        )
        .bind(sid)
        .bind(&old_name)
        .fetch_all(&st.db)
        .await?;
        for (ocid, content, ver) in others {
            // Seulement les notes que l'auteur du renommage a lui-même le droit de modifier.
            let Ok(octx) = messaging::channel_ctx(&st, u.id, ocid).await else { continue };
            let oauthor: Option<i64> = sqlx::query_scalar("SELECT author_id FROM notes WHERE channel_id = $1").bind(ocid).fetch_optional(&st.db).await?.flatten();
            if octx.kind != "note" || !rights(&octx, oauthor == Some(u.id))["edit"].as_bool().unwrap_or(false) {
                continue;
            }
            let next = relink(&content, &old_name, n);
            if next != content {
                let _ = write_content(&st, sid, ocid, u.id, &next, ver).await;
            }
        }
    }
    if r.category_id.is_some() || r.position.is_some() || name.is_some() {
        servers::audit(&st, sid, u.id, "channel_update", "channel", Some(cid), json!({"name": name, "category_id": r.category_id})).await;
        servers::broadcast_server(&st, sid, event("SERVER_UPDATE", json!({"server_id": sid}))).await;
    }
    notify(&st, sid, cid, "NOTE_UPDATE", json!({"meta": true, "updated_by": u.id})).await;
    Ok(Json(note_json(&st, &ctx, sid, cid, u.id).await?))
}

/// Remplace les liens `[[ancien]]` et `[[ancien|texte]]` (casse ignorée) par le nouveau titre.
fn relink(content: &str, old: &str, new: &str) -> String {
    let lower = content.to_lowercase();
    // Les deux chaînes n'ont la même longueur en octets que si la mise en minuscules n'en change
    // aucune : sinon (lettres spéciales), on ne touche à rien plutôt que de couper un caractère.
    if lower.len() != content.len() {
        return content.to_string();
    }
    let needle = format!("[[{}", old.to_lowercase());
    let mut out = String::with_capacity(content.len());
    let mut i = 0;
    while let Some(pos) = lower[i..].find(&needle) {
        let at = i + pos;
        let after = at + needle.len();
        out.push_str(&content[i..at]);
        if lower[after..].starts_with("]]") || lower[after..].starts_with('|') {
            out.push_str("[[");
            out.push_str(new);
        } else {
            out.push_str(&content[at..after]);
        }
        i = after;
    }
    out.push_str(&content[i..]);
    out
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>) -> ApiResult<Json<Value>> {
    let (ctx, sid) = note_ctx(&st, u.id, cid).await?;
    if !ctx.can(perm::DELETE_NOTES) && !ctx.can(perm::MANAGE_NOTES) && !ctx.can(perm::MANAGE_CHANNELS) {
        return Err(AppError::forbidden("Vous ne pouvez pas supprimer cette note"));
    }
    let name: Option<String> = sqlx::query_scalar("DELETE FROM channels WHERE id = $1 AND kind = 'note' RETURNING name").bind(cid).fetch_optional(&st.db).await?;
    servers::audit(&st, sid, u.id, "channel_delete", "channel", Some(cid), json!({"name": name, "kind": "note"})).await;
    servers::broadcast_server(&st, sid, event("SERVER_UPDATE", json!({"server_id": sid}))).await;
    Ok(Json(json!({"ok": true})))
}

// ------------------------------------------------------------------ Historique

async fn revisions(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>) -> ApiResult<Json<Value>> {
    note_ctx(&st, u.id, cid).await?;
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'version', version, 'title', title, 'author_id', author_id,
            'created_at', created_at, 'updated_at', updated_at, 'size', length(content)) ORDER BY id DESC), '[]')
         FROM note_revisions WHERE channel_id = $1",
    )
    .bind(cid)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

async fn revision(State(st): State<AppState>, u: AuthUser, Path((cid, rid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    note_ctx(&st, u.id, cid).await?;
    let v: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id', id, 'version', version, 'title', title, 'content', content, 'author_id', author_id, 'created_at', created_at, 'updated_at', updated_at)
         FROM note_revisions WHERE id = $1 AND channel_id = $2",
    )
    .bind(rid)
    .bind(cid)
    .fetch_optional(&st.db)
    .await?;
    v.map(Json).ok_or_else(|| AppError::not_found("Version introuvable"))
}

async fn restore(State(st): State<AppState>, u: AuthUser, Path((cid, rid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    let (ctx, sid) = note_ctx(&st, u.id, cid).await?;
    let author: Option<i64> = sqlx::query_scalar("SELECT author_id FROM notes WHERE channel_id = $1").bind(cid).fetch_one(&st.db).await?;
    if !rights(&ctx, author == Some(u.id))["edit"].as_bool().unwrap_or(false) {
        return Err(AppError::forbidden("Vous ne pouvez pas modifier cette note"));
    }
    messaging::server_write_guard(&st, sid, u.id).await?;
    // Chaque restauration ajoute une version complète à l'historique.
    st.actions.check(&st.db, u.id, "note_restore")?;
    let content: String = sqlx::query_scalar("SELECT content FROM note_revisions WHERE id = $1 AND channel_id = $2")
        .bind(rid)
        .bind(cid)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::not_found("Version introuvable"))?;
    let base: i32 = sqlx::query_scalar("SELECT version FROM notes WHERE channel_id = $1").bind(cid).fetch_one(&st.db).await?;
    // Restaurer = une nouvelle version (l'historique garde la version remplacée).
    sqlx::query("UPDATE note_revisions SET updated_at = updated_at - interval '1 hour' WHERE channel_id = $1 AND id = (SELECT max(id) FROM note_revisions WHERE channel_id = $1)")
        .bind(cid)
        .execute(&st.db)
        .await?;
    write_content(&st, sid, cid, u.id, &content, base).await?;
    Ok(Json(note_json(&st, &ctx, sid, cid, u.id).await?))
}

// ------------------------------------------------------------------ Commentaires

async fn comments(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>) -> ApiResult<Json<Value>> {
    note_ctx(&st, u.id, cid).await?;
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'author_id', author_id, 'parent_id', parent_id, 'content', content,
            'created_at', created_at, 'edited_at', edited_at) ORDER BY id), '[]')
         FROM note_comments WHERE channel_id = $1",
    )
    .bind(cid)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct CommentReq {
    content: String,
    parent_id: Option<i64>,
}

fn clean_comment(c: &str) -> ApiResult<String> {
    let c = c.trim();
    if c.is_empty() || c.chars().count() > 4000 {
        return Err(AppError::bad_request("Commentaire vide ou trop long (4 000 caractères au maximum)"));
    }
    Ok(c.to_string())
}

async fn add_comment(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>, Json(r): Json<CommentReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "note_comment")?;
    let (ctx, sid) = note_ctx(&st, u.id, cid).await?;
    need(&ctx, perm::COMMENT_NOTES, "Vous ne pouvez pas commenter cette note")?;
    messaging::server_write_guard(&st, sid, u.id).await?;
    let content = clean_comment(&r.content)?;
    crate::features::automod::check(&st, &u, &ctx, &content).await?;
    if let Some(p) = r.parent_id {
        let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM note_comments WHERE id = $1 AND channel_id = $2)").bind(p).bind(cid).fetch_one(&st.db).await?;
        if !ok {
            return Err(AppError::bad_request("Commentaire d'origine introuvable"));
        }
    }
    let v: Value = sqlx::query_scalar(
        "INSERT INTO note_comments (channel_id, author_id, parent_id, content) VALUES ($1, $2, $3, $4)
         RETURNING jsonb_build_object('id', id, 'author_id', author_id, 'parent_id', parent_id, 'content', content, 'created_at', created_at, 'edited_at', edited_at)",
    )
    .bind(cid)
    .bind(u.id)
    .bind(r.parent_id)
    .bind(&content)
    .fetch_one(&st.db)
    .await?;
    notify(&st, sid, cid, "NOTE_COMMENT", json!({"by": u.id})).await;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct EditComment {
    content: String,
}

async fn comment_owner(st: &AppState, id: i64) -> ApiResult<(i64, Option<i64>)> {
    sqlx::query_as("SELECT channel_id, author_id FROM note_comments WHERE id = $1")
        .bind(id)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::not_found("Commentaire introuvable"))
}

async fn edit_comment(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<EditComment>) -> ApiResult<Json<Value>> {
    let (cid, author) = comment_owner(&st, id).await?;
    let (ctx, sid) = note_ctx(&st, u.id, cid).await?;
    if author != Some(u.id) {
        return Err(AppError::forbidden("Seul l'auteur peut modifier ce commentaire"));
    }
    need(&ctx, perm::COMMENT_NOTES, "Vous ne pouvez plus commenter cette note")?;
    messaging::server_write_guard(&st, sid, u.id).await?;
    let content = clean_comment(&r.content)?;
    crate::features::automod::check(&st, &u, &ctx, &content).await?;
    let v: Value = sqlx::query_scalar(
        "UPDATE note_comments SET content = $2, edited_at = now() WHERE id = $1
         RETURNING jsonb_build_object('id', id, 'author_id', author_id, 'parent_id', parent_id, 'content', content, 'created_at', created_at, 'edited_at', edited_at)",
    )
    .bind(id)
    .bind(&content)
    .fetch_one(&st.db)
    .await?;
    notify(&st, sid, cid, "NOTE_COMMENT", json!({"by": u.id})).await;
    Ok(Json(v))
}

async fn delete_comment(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let (cid, author) = comment_owner(&st, id).await?;
    let (ctx, sid) = note_ctx(&st, u.id, cid).await?;
    if author != Some(u.id) && !ctx.can(perm::MANAGE_NOTES) {
        return Err(AppError::forbidden("Vous ne pouvez pas supprimer ce commentaire"));
    }
    sqlx::query("DELETE FROM note_comments WHERE id = $1").bind(id).execute(&st.db).await?;
    notify(&st, sid, cid, "NOTE_COMMENT", json!({"by": u.id})).await;
    Ok(Json(json!({"ok": true})))
}

#[cfg(test)]
mod tests {
    use super::relink;

    #[test]
    fn relink_suit_le_renommage() {
        assert_eq!(relink("voir [[Projet]] et [[projet|ici]] mais pas [[Projets]]", "Projet", "Plan"), "voir [[Plan]] et [[Plan|ici]] mais pas [[Projets]]");
        assert_eq!(relink("rien", "Projet", "Plan"), "rien");
    }
}
