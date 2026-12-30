//! Salons tableur : 26 colonnes et 500 lignes. Le serveur garde le texte des cases ; les calculs
//! (SOMME, MOYENNE, MIN, MAX) sont faits par l'interface.
//!
//! - Les droits du salon décident : voir = lire, écrire dans le salon = modifier.
//! - Chaque envoi ne touche que ses cases : deux personnes écrivent sans s'effacer.
//! - Historique : une version par personne et par moment d'écriture. Revenir en arrière ajoute une
//!   version, rien n'est perdu.

use axum::{
    extract::{Path, State},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging::{self, ChannelCtx},
    notifications::event,
    servers::{self, perm},
    state::AppState,
    users::MINI_USER_SQL,
};

const MAX_ROW: u32 = 500;
const MAX_CELL: usize = 500;
/// Taille totale d'un tableau, et versions gardées.
const MAX_BYTES: i32 = 400_000;
const MAX_REVISIONS: i64 = 60;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/channels/{cid}/sheet", get(read).post(write))
        .route("/channels/{cid}/sheet/here", post(here))
        .route("/channels/{cid}/sheet/revisions", get(revisions))
        .route("/channels/{cid}/sheet/revisions/{rid}/restore", post(restore))
}

/// « C12 » : une lettre de A à Z puis une ligne de 1 à 500, sans zéro devant.
fn valid_cell(c: &str) -> bool {
    let b = c.as_bytes();
    (2..=4).contains(&b.len()) && b[0].is_ascii_uppercase() && b[1] != b'0' && b[1..].iter().all(|x| x.is_ascii_digit()) && c[1..].parse::<u32>().is_ok_and(|n| (1..=MAX_ROW).contains(&n))
}

async fn sheet_ctx(st: &AppState, uid: i64, cid: i64) -> ApiResult<(ChannelCtx, i64)> {
    let ctx = messaging::channel_ctx(st, uid, cid).await?;
    match ctx.server_id {
        Some(sid) if ctx.kind == "sheet" => {
            sqlx::query("INSERT INTO sheets (channel_id) VALUES ($1) ON CONFLICT DO NOTHING").bind(cid).execute(&st.db).await?;
            Ok((ctx, sid))
        }
        _ => Err(AppError::not_found("Tableur introuvable")),
    }
}

async fn write_ctx(st: &AppState, uid: i64, cid: i64) -> ApiResult<i64> {
    let (ctx, sid) = sheet_ctx(st, uid, cid).await?;
    if !ctx.can(perm::SEND_MESSAGES) {
        return Err(AppError::forbidden("Vous pouvez lire ce tableur, pas le modifier"));
    }
    messaging::server_write_guard(st, sid, uid).await?;
    Ok(sid)
}

async fn tell(st: &AppState, sid: i64, cid: i64, name: &str, mut data: Value) {
    if let Ok(ids) = servers::channel_audience(st, sid, Some(cid)).await {
        data["channel_id"] = json!(cid);
        st.hub.send_users(&ids, &event(name, data));
    }
}

async fn read(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>) -> ApiResult<Json<Value>> {
    let (ctx, _) = sheet_ctx(&st, u.id, cid).await?;
    let (cells, version): (Value, i32) = sqlx::query_as("SELECT cells, version FROM sheets WHERE channel_id = $1").bind(cid).fetch_one(&st.db).await?;
    Ok(Json(json!({ "cells": cells, "version": version, "edit": ctx.can(perm::SEND_MESSAGES) })))
}

#[derive(Deserialize)]
struct Cell {
    #[serde(default)]
    v: String,
    #[serde(default)]
    b: bool,
}

#[derive(Deserialize)]
struct WriteReq {
    /// Cases changées ; `null` vide la case.
    set: BTreeMap<String, Option<Cell>>,
}

async fn write(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>, Json(r): Json<WriteReq>) -> ApiResult<Json<Value>> {
    let sid = write_ctx(&st, u.id, cid).await?;
    st.actions.check(&st.db, u.id, "sheet_edit")?;
    if r.set.is_empty() || r.set.len() > 2000 {
        return Err(AppError::bad_request("De 1 à 2 000 cases à la fois"));
    }
    let (mut set, mut gone) = (Map::new(), Vec::new());
    for (k, c) in r.set {
        if !valid_cell(&k) {
            return Err(AppError::bad_request("Case hors du tableau (A1 à Z500)"));
        }
        match c {
            Some(c) if !c.v.is_empty() || c.b => {
                if c.v.chars().count() > MAX_CELL {
                    return Err(AppError::bad_request("500 caractères au maximum par case"));
                }
                let v: String = c.v.chars().filter(|x| !x.is_control()).collect();
                set.insert(k, if c.b { json!({ "v": v, "b": true }) } else { json!({ "v": v }) });
            }
            _ => gone.push(k),
        }
    }
    let mut label: Vec<&String> = set.keys().chain(gone.iter()).collect();
    label.sort();
    let label = if label.len() == 1 { format!("Case {}", label[0]) } else { format!("{} cases", label.len()) };
    let set = Value::Object(set);
    let version = store(&st, cid, u.id, &label, Change::Patch(&set, &gone)).await?;
    tell(&st, sid, cid, "SHEET_UPDATE", json!({ "version": version, "set": set, "gone": gone, "user_id": u.id })).await;
    Ok(Json(json!({ "version": version })))
}

enum Change<'a> {
    Patch(&'a Value, &'a [String]),
    Whole(&'a Value),
}

/// Écrit le tableau et son historique d'un bloc, une personne à la fois.
async fn store(st: &AppState, cid: i64, uid: i64, label: &str, change: Change<'_>) -> ApiResult<i32> {
    let mut tx = st.db.begin().await?;
    sqlx::query("SELECT 1 FROM sheets WHERE channel_id = $1 FOR UPDATE").bind(cid).execute(&mut *tx).await?;
    let whole = matches!(change, Change::Whole(_));
    let none: &[String] = &[];
    let (set, gone) = match change {
        Change::Patch(s, g) => (s, g),
        Change::Whole(s) => (s, none),
    };
    let (version, size): (i32, i32) = sqlx::query_as(
        "UPDATE sheets SET cells = (CASE WHEN $4 THEN '{}'::jsonb ELSE cells END - $3::text[]) || $2, version = version + 1 WHERE channel_id = $1 RETURNING version, octet_length(cells::text)",
    )
    .bind(cid)
    .bind(set)
    .bind(gone)
    .bind(whole)
    .fetch_one(&mut *tx)
    .await?;
    if size > MAX_BYTES {
        return Err(AppError::bad_request("Ce tableur est plein : videz des cases"));
    }
    // Même personne, moins de cinq minutes : la version en cours est complétée.
    let same: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM (SELECT id, author_id, updated_at, label FROM sheet_revisions WHERE channel_id = $1 ORDER BY id DESC LIMIT 1) r
         WHERE author_id = $2 AND updated_at > now() - interval '5 minutes' AND label NOT LIKE 'Retour%'",
    )
    .bind(cid)
    .bind(uid)
    .fetch_optional(&mut *tx)
    .await?;
    match same {
        Some(id) if !whole => {
            sqlx::query("UPDATE sheet_revisions SET cells = (SELECT cells FROM sheets WHERE channel_id = $2), changes = changes + 1, updated_at = now(), label = CASE WHEN label = $3 THEN label ELSE 'Plusieurs cases' END WHERE id = $1")
                .bind(id)
                .bind(cid)
                .bind(label)
                .execute(&mut *tx)
                .await?;
        }
        _ => {
            sqlx::query("INSERT INTO sheet_revisions (channel_id, author_id, label, cells) SELECT $1, $2, $3, cells FROM sheets WHERE channel_id = $1").bind(cid).bind(uid).bind(label).execute(&mut *tx).await?;
            sqlx::query("DELETE FROM sheet_revisions WHERE channel_id = $1 AND id NOT IN (SELECT id FROM sheet_revisions WHERE channel_id = $1 ORDER BY id DESC LIMIT $2)").bind(cid).bind(MAX_REVISIONS).execute(&mut *tx).await?;
        }
    }
    tx.commit().await?;
    Ok(version)
}

#[derive(Deserialize)]
struct Here {
    cell: Option<String>,
}

/// « Qui est sur quelle case » : relayé aux autres, jamais enregistré.
async fn here(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>, Json(r): Json<Here>) -> ApiResult<Json<Value>> {
    let sid = write_ctx(&st, u.id, cid).await?;
    st.actions.check(&st.db, u.id, "sheet_here")?;
    tell(&st, sid, cid, "SHEET_HERE", json!({ "user_id": u.id, "cell": r.cell.filter(|c| valid_cell(c)) })).await;
    Ok(Json(json!({ "ok": true })))
}

async fn revisions(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>) -> ApiResult<Json<Value>> {
    sheet_ctx(&st, u.id, cid).await?;
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'label', r.label, 'changes', r.changes, 'at', r.updated_at, 'author', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = r.author_id)) ORDER BY r.id DESC), '[]') FROM sheet_revisions r WHERE r.channel_id = $1"
    ))
    .bind(cid)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

async fn restore(State(st): State<AppState>, u: AuthUser, Path((cid, rid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    let sid = write_ctx(&st, u.id, cid).await?;
    st.actions.check(&st.db, u.id, "sheet_edit")?;
    let (cells, at): (Value, String) = sqlx::query_as("SELECT cells, to_char(updated_at AT TIME ZONE 'Europe/Paris', 'DD/MM à HH24:MI') FROM sheet_revisions WHERE id = $1 AND channel_id = $2")
        .bind(rid)
        .bind(cid)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::not_found("Cette version n'existe plus"))?;
    let version = store(&st, cid, u.id, &format!("Retour à la version du {at}"), Change::Whole(&cells)).await?;
    tell(&st, sid, cid, "SHEET_UPDATE", json!({ "version": version, "cells": cells, "user_id": u.id })).await;
    Ok(Json(json!({ "version": version, "cells": cells })))
}

#[cfg(test)]
mod tests {
    #[test]
    fn cases_valides() {
        for c in ["A1", "Z500", "C12"] {
            assert!(super::valid_cell(c), "{c}");
        }
        for c in ["", "A", "A0", "A01", "Z501", "AA1", "a1", "A1 ", "É1", "A-1", "A9999"] {
            assert!(!super::valid_cell(c), "{c}");
        }
    }
}
