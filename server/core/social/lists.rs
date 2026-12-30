//! Listes d'amis (Proches, Jeu, Travail…) et surnoms privés : visibles seulement par leur auteur.

use axum::{
    extract::{Path, State},
    routing::{get, patch, put},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use super::clean;
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    notifications::event,
    state::AppState,
};

const MAX_LISTS: i64 = 20;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/me/friend-lists", get(all).post(create))
        .route("/me/friend-lists/{id}", patch(rename).delete(remove))
        .route("/me/labels/{uid}", put(label))
}

pub async fn load(st: &AppState, uid: i64) -> ApiResult<Value> {
    // Trois listes de départ, une seule fois : les supprimer ne les fait pas revenir.
    let first: Option<i64> = sqlx::query_scalar("UPDATE users SET friend_lists_ready = TRUE WHERE id = $1 AND NOT friend_lists_ready RETURNING id").bind(uid).fetch_optional(&st.db).await?;
    if first.is_some() {
        sqlx::query("INSERT INTO friend_lists (user_id, name, position) VALUES ($1,'Proches',0), ($1,'Jeu',1), ($1,'Travail',2) ON CONFLICT DO NOTHING").bind(uid).execute(&st.db).await?;
    }
    let (lists, names): (Value, Value) = sqlx::query_as(
        "SELECT (SELECT coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name,
                    'members', (SELECT coalesce(jsonb_agg(m.user_id), '[]') FROM friend_list_members m WHERE m.list_id = l.id)) ORDER BY l.position, l.id), '[]')
                 FROM friend_lists l WHERE l.user_id = $1),
                (SELECT coalesce(jsonb_object_agg(target_id::text, name), '{}') FROM private_names WHERE user_id = $1)",
    )
    .bind(uid)
    .fetch_one(&st.db)
    .await?;
    Ok(json!({ "lists": lists, "names": names }))
}

/// Répond, et met à jour les autres appareils de la même personne.
async fn changed(st: &AppState, uid: i64) -> ApiResult<Json<Value>> {
    let v = load(st, uid).await?;
    st.hub.send_user(uid, &event("FRIEND_LABELS", v.clone()));
    Ok(Json(v))
}

async fn all(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    Ok(Json(load(&st, u.id).await?))
}

#[derive(Deserialize)]
struct Name {
    name: String,
}

fn list_name(r: &Name) -> ApiResult<String> {
    let n = clean(&r.name, 30);
    if n.is_empty() {
        return Err(AppError::bad_request("Donnez un nom à la liste"));
    }
    Ok(n)
}

async fn create(State(st): State<AppState>, u: AuthUser, Json(r): Json<Name>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "friend_label")?;
    let name = list_name(&r)?;
    let done = sqlx::query(
        "INSERT INTO friend_lists (user_id, name, position)
         SELECT $1, $2, (SELECT coalesce(max(position) + 1, 0) FROM friend_lists WHERE user_id = $1)
         WHERE (SELECT count(*) FROM friend_lists WHERE user_id = $1) < $3 ON CONFLICT DO NOTHING",
    )
    .bind(u.id)
    .bind(&name)
    .bind(MAX_LISTS)
    .execute(&st.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::conflict("Une liste porte déjà ce nom, ou vous avez déjà 20 listes"));
    }
    changed(&st, u.id).await
}

async fn rename(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Name>) -> ApiResult<Json<Value>> {
    let name = list_name(&r)?;
    let taken: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM friend_lists WHERE user_id = $1 AND lower(name) = lower($2) AND id <> $3)").bind(u.id).bind(&name).bind(id).fetch_one(&st.db).await?;
    if taken {
        return Err(AppError::conflict("Une liste porte déjà ce nom"));
    }
    let done = sqlx::query("UPDATE friend_lists SET name = $3 WHERE id = $1 AND user_id = $2").bind(id).bind(u.id).bind(&name).execute(&st.db).await?;
    if done.rows_affected() == 0 {
        return Err(AppError::not_found("Liste introuvable"));
    }
    changed(&st, u.id).await
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let done = sqlx::query("DELETE FROM friend_lists WHERE id = $1 AND user_id = $2").bind(id).bind(u.id).execute(&st.db).await?;
    if done.rows_affected() == 0 {
        return Err(AppError::not_found("Liste introuvable"));
    }
    changed(&st, u.id).await
}

#[derive(Deserialize)]
struct Label {
    /// Vide : le surnom est retiré.
    name: Option<String>,
    lists: Option<Vec<i64>>,
}

async fn label(State(st): State<AppState>, u: AuthUser, Path(uid): Path<i64>, Json(r): Json<Label>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "friend_label")?;
    if uid == u.id {
        return Err(AppError::bad_request("Changez plutôt votre nom dans « Mon profil »"));
    }
    let known: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM users WHERE id = $1)").bind(uid).fetch_one(&st.db).await?;
    if !known {
        return Err(AppError::not_found("Utilisateur introuvable"));
    }
    if let Some(name) = r.name {
        let name = clean(&name, 32);
        if name.is_empty() {
            sqlx::query("DELETE FROM private_names WHERE user_id = $1 AND target_id = $2").bind(u.id).bind(uid).execute(&st.db).await?;
        } else {
            let n: i64 = sqlx::query_scalar("SELECT count(*) FROM private_names WHERE user_id = $1 AND target_id <> $2").bind(u.id).bind(uid).fetch_one(&st.db).await?;
            if n >= 1000 {
                return Err(AppError::bad_request("1 000 surnoms au maximum"));
            }
            sqlx::query("INSERT INTO private_names (user_id, target_id, name) VALUES ($1,$2,$3) ON CONFLICT (user_id, target_id) DO UPDATE SET name = EXCLUDED.name").bind(u.id).bind(uid).bind(&name).execute(&st.db).await?;
        }
    }
    if let Some(lists) = r.lists {
        let friend: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM relationships WHERE user_id = $1 AND other_id = $2 AND status = 'friend')").bind(u.id).bind(uid).fetch_one(&st.db).await?;
        if !friend && !lists.is_empty() {
            return Err(AppError::bad_request("Seuls vos amis peuvent être rangés dans une liste"));
        }
        let mut tx = st.db.begin().await?;
        sqlx::query("DELETE FROM friend_list_members m USING friend_lists l WHERE l.id = m.list_id AND l.user_id = $1 AND m.user_id = $2").bind(u.id).bind(uid).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO friend_list_members (list_id, user_id) SELECT id, $2 FROM friend_lists WHERE user_id = $1 AND id = ANY($3)").bind(u.id).bind(uid).bind(&lists).execute(&mut *tx).await?;
        tx.commit().await?;
    }
    changed(&st, u.id).await
}
