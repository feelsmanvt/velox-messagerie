//! Notes privées sur un utilisateur : visibles seulement par leur auteur.

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{auth::AuthUser, error::ApiResult, state::AppState};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/me/notes", get(all))
        .route("/me/notes/{uid}", get(one).put(save))
}

async fn all(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let v: Value = sqlx::query_scalar("SELECT coalesce(jsonb_object_agg(target_id::text, note), '{}') FROM user_notes WHERE owner_id = $1")
        .bind(u.id)
        .fetch_one(&st.db)
        .await?;
    Ok(Json(v))
}

async fn one(State(st): State<AppState>, u: AuthUser, Path(uid): Path<i64>) -> ApiResult<Json<Value>> {
    let note: Option<String> = sqlx::query_scalar("SELECT note FROM user_notes WHERE owner_id = $1 AND target_id = $2")
        .bind(u.id)
        .bind(uid)
        .fetch_optional(&st.db)
        .await?;
    Ok(Json(json!({ "note": note.unwrap_or_default() })))
}

#[derive(Deserialize)]
struct NoteReq {
    note: String,
}

async fn save(State(st): State<AppState>, u: AuthUser, Path(uid): Path<i64>, Json(r): Json<NoteReq>) -> ApiResult<Json<Value>> {
    let note: String = r.note.trim().chars().take(500).collect();
    if note.is_empty() {
        sqlx::query("DELETE FROM user_notes WHERE owner_id = $1 AND target_id = $2").bind(u.id).bind(uid).execute(&st.db).await?;
    } else {
        sqlx::query(
            "INSERT INTO user_notes (owner_id, target_id, note) SELECT $1, $2, $3 WHERE EXISTS (SELECT 1 FROM users WHERE id = $2)
             ON CONFLICT (owner_id, target_id) DO UPDATE SET note = EXCLUDED.note, updated_at = now()",
        )
        .bind(u.id)
        .bind(uid)
        .bind(&note)
        .execute(&st.db)
        .await?;
    }
    Ok(Json(json!({ "note": note })))
}
