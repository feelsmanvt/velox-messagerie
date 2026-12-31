//! Listes à cocher partagées. Tout le monde peut cocher ; l'auteur choisit si les autres peuvent
//! ajouter des lignes ; seuls l'auteur et les modérateurs en retirent. Conversation chiffrée : le
//! serveur ne connaît que le nombre de lignes et qui a coché, jamais le texte.

use axum::{
    extract::{Path, State},
    routing::{post, put},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use super::{can_write, channel_ctx, create_message, recipients, server_write_guard, ChannelCtx, NewMessage};
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    notifications::event,
    servers::perm,
    state::AppState,
    users::MINI_USER_SQL,
};

const MAX_ITEMS: usize = 100;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/channels/{id}/checklists", post(create))
        .route("/checklists/{id}/items", post(add))
        .route("/checklists/{id}/items/{iid}", put(tick).delete(remove))
}

/// Lignes d'une liste (alias `c` = la liste).
pub(super) fn items_sql() -> String {
    format!(
        "(SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'pos', i.pos, 'label', i.label, 'added_by', i.added_by, 'checked_at', i.checked_at,
            'by', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = i.checked_by)) ORDER BY i.id), '[]'::jsonb) FROM checklist_items i WHERE i.checklist_id = c.id)"
    )
}

#[derive(Deserialize)]
struct NewList {
    #[serde(default)]
    title: String,
    #[serde(default)]
    items: Vec<String>,
    #[serde(default = "yes")]
    open_add: bool,
    /// Conversation chiffrée : titre et lignes dans l'enveloppe, le serveur ne reçoit que leur nombre.
    encrypted_content: Option<String>,
    item_count: Option<usize>,
}
fn yes() -> bool {
    true
}

fn clean(s: &str, max: usize) -> String {
    s.trim().chars().filter(|c| !c.is_control()).take(max).collect()
}

async fn create(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<NewList>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    if !ctx.can(perm::SEND_MESSAGES) {
        return Err(AppError::forbidden("Vous ne pouvez pas écrire dans ce salon"));
    }
    let invalid = || AppError::bad_request("Une liste contient un titre et 1 à 50 lignes");
    let (title, items, content) = if ctx.e2ee {
        let content = r.encrypted_content.filter(|c| !c.trim().is_empty()).ok_or_else(|| AppError::bad_request("Cette conversation est chiffrée : la liste doit l'être aussi"))?;
        let n = r.item_count.filter(|n| (1..=50).contains(n)).ok_or_else(invalid)?;
        (String::new(), vec![String::new(); n], content)
    } else {
        let title = clean(&r.title, 120);
        let items: Vec<String> = r.items.iter().map(|x| clean(x, 200)).filter(|x| !x.is_empty()).collect();
        if title.is_empty() || items.is_empty() || items.len() > 50 {
            return Err(invalid());
        }
        crate::features::automod::check(&st, &u, &ctx, &format!("{title}\n{}", items.join("\n"))).await?;
        (title, items, String::new())
    };
    let mut tx = st.db.begin().await?;
    let cid: i64 = sqlx::query_scalar("INSERT INTO checklists (channel_id, author_id, title, open_add) VALUES ($1,$2,$3,$4) RETURNING id")
        .bind(id)
        .bind(u.id)
        .bind(&title)
        .bind(r.open_add)
        .fetch_one(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO checklist_items (checklist_id, pos, label, added_by) SELECT $1, (t.o - 1)::int, t.x, $3 FROM unnest($2::text[]) WITH ORDINALITY t(x, o) ORDER BY t.o")
        .bind(cid)
        .bind(&items)
        .bind(u.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let m = NewMessage {
        content,
        encrypted: ctx.e2ee,
        kind: "checklist".into(),
        reply_to_id: None,
        attachments: vec![],
        mentions: vec![],
        poll_id: None,
        checklist_id: Some(cid),
        view_once: None,
        capsule: None,
        sticker_id: None,
        expires_in: None,
        nonce: None,
        components: None,
    };
    match create_message(&st, &u, &ctx, m, true).await {
        Ok(v) => Ok(Json(v)),
        Err(e) => {
            // Message refusé (mode lent, anti-spam…) : la liste ne reste pas en base.
            let _ = sqlx::query("DELETE FROM checklists WHERE id = $1").bind(cid).execute(&st.db).await;
            Err(e)
        }
    }
}

struct List {
    id: i64,
    message_id: i64,
    author_id: Option<i64>,
    open_add: bool,
}

/// Liste et salon, si la personne voit ce salon et que le message existe encore.
async fn load(st: &AppState, user_id: i64, cid: i64) -> ApiResult<(List, ChannelCtx)> {
    let row: Option<(i64, i64, Option<i64>, bool)> =
        sqlx::query_as("SELECT m.channel_id, m.id, c.author_id, c.open_add FROM checklists c JOIN messages m ON m.checklist_id = c.id WHERE c.id = $1")
            .bind(cid)
            .fetch_optional(&st.db)
            .await?;
    let (channel, message_id, author_id, open_add) = row.ok_or_else(|| AppError::not_found("Liste introuvable"))?;
    let ctx = channel_ctx(st, user_id, channel).await?;
    Ok((List { id: cid, message_id, author_id, open_add }, ctx))
}

impl List {
    fn staff(&self, user_id: i64, ctx: &ChannelCtx) -> bool {
        self.author_id == Some(user_id) || (ctx.server_id.is_some() && ctx.can(perm::MANAGE_MESSAGES))
    }

    async fn emit(&self, st: &AppState, ctx: &ChannelCtx) -> ApiResult<Json<Value>> {
        let items: Value = sqlx::query_scalar(&format!("SELECT {} FROM checklists c WHERE c.id = $1", items_sql())).bind(self.id).fetch_one(&st.db).await?;
        let ids = recipients(st, ctx).await?;
        st.hub.send_users(&ids, &event("CHECKLIST_UPDATE", json!({"message_id": self.message_id, "channel_id": ctx.id, "items": items})));
        Ok(Json(json!({ "items": items })))
    }
}

#[derive(Deserialize)]
struct NewItem {
    #[serde(default)]
    label: String,
    encrypted_content: Option<String>,
}

async fn add(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>, Json(r): Json<NewItem>) -> ApiResult<Json<Value>> {
    let (l, ctx) = load(&st, u.id, cid).await?;
    can_write(&st, &u, &ctx).await?;
    if !l.open_add && !l.staff(u.id, &ctx) {
        return Err(AppError::forbidden("Seul l'auteur peut ajouter des lignes à cette liste"));
    }
    st.actions.check(&st.db, u.id, "checklist_add")?;
    let label = if ctx.e2ee {
        r.encrypted_content.filter(|c| c.trim_start().starts_with('{') && c.len() <= 60_000).ok_or_else(|| AppError::bad_request("Cette conversation est chiffrée : la ligne doit l'être aussi"))?
    } else {
        let label = clean(&r.label, 200);
        if label.is_empty() {
            return Err(AppError::bad_request("Écrivez le texte de la ligne"));
        }
        crate::features::automod::check(&st, &u, &ctx, &label).await?;
        label
    };
    let mut tx = st.db.begin().await?;
    // Un ajout à la fois par liste : la limite tient même avec des demandes simultanées.
    sqlx::query("SELECT 1 FROM checklists WHERE id = $1 FOR UPDATE").bind(cid).execute(&mut *tx).await?;
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM checklist_items WHERE checklist_id = $1").bind(cid).fetch_one(&mut *tx).await?;
    if n as usize >= MAX_ITEMS {
        return Err(AppError::bad_request("Cette liste a déjà 100 lignes"));
    }
    sqlx::query("INSERT INTO checklist_items (checklist_id, label, added_by) VALUES ($1,$2,$3)").bind(cid).bind(&label).bind(u.id).execute(&mut *tx).await?;
    tx.commit().await?;
    l.emit(&st, &ctx).await
}

#[derive(Deserialize)]
struct Tick {
    checked: bool,
}

async fn tick(State(st): State<AppState>, u: AuthUser, Path((cid, iid)): Path<(i64, i64)>, Json(r): Json<Tick>) -> ApiResult<Json<Value>> {
    let (l, ctx) = load(&st, u.id, cid).await?;
    if let Some(sid) = ctx.server_id {
        server_write_guard(&st, sid, u.id).await?;
    }
    if ctx.closed {
        return Err(AppError::locked("Discussion fermée : rouvrez-la pour cocher".to_string()));
    }
    st.actions.check(&st.db, u.id, "checklist_tick")?;
    let row: Option<(Option<i64>, bool)> =
        sqlx::query_as("SELECT checked_by, checked_at IS NOT NULL FROM checklist_items WHERE id = $1 AND checklist_id = $2").bind(iid).bind(cid).fetch_optional(&st.db).await?;
    let (by, done) = row.ok_or_else(|| AppError::not_found("Ligne introuvable"))?;
    if r.checked {
        // Déjà cochée par quelqu'un : son nom reste.
        sqlx::query("UPDATE checklist_items SET checked_by = $3, checked_at = now() WHERE id = $1 AND checklist_id = $2 AND checked_at IS NULL")
            .bind(iid)
            .bind(cid)
            .bind(u.id)
            .execute(&st.db)
            .await?;
    } else if done {
        if by != Some(u.id) && !l.staff(u.id, &ctx) {
            return Err(AppError::forbidden("Seule la personne qui a coché cette ligne, ou l'auteur de la liste, peut la décocher"));
        }
        sqlx::query("UPDATE checklist_items SET checked_by = NULL, checked_at = NULL WHERE id = $1 AND checklist_id = $2").bind(iid).bind(cid).execute(&st.db).await?;
    }
    l.emit(&st, &ctx).await
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path((cid, iid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    let (l, ctx) = load(&st, u.id, cid).await?;
    if !l.staff(u.id, &ctx) {
        return Err(AppError::forbidden("Seuls l'auteur de la liste et les modérateurs peuvent retirer une ligne"));
    }
    if let Some(sid) = ctx.server_id {
        server_write_guard(&st, sid, u.id).await?;
    }
    let n = sqlx::query("DELETE FROM checklist_items WHERE id = $1 AND checklist_id = $2").bind(iid).bind(cid).execute(&st.db).await?;
    if n.rows_affected() == 0 {
        return Err(AppError::not_found("Ligne introuvable"));
    }
    l.emit(&st, &ctx).await
}
