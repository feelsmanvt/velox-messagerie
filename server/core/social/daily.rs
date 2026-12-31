//! Question du jour, dans une conversation privée. Les réponses sont chiffrées sur l'appareil ; le
//! serveur ne les donne aux autres que lorsque tout le monde a répondu.

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging::{self, ChannelCtx},
    notifications::event,
    state::AppState,
    users::MINI_USER_SQL,
};

/// Nombre de questions connues de l'application (`src/lib/questions.ts`).
const QUESTIONS: i64 = 60;
/// Après trois questions sans aucune réponse, la conversation n'en reçoit plus.
const SILENT: i64 = 3;

pub fn routes() -> Router<AppState> {
    Router::new().route("/channels/{id}/daily", get(state).put(turn)).route("/daily/{rid}", get(show).post(answer))
}

/// Toutes les questions passent une fois avant de revenir, dans un ordre propre à la conversation.
fn pick(channel: i64, n: i64) -> i32 {
    // 60 et 7, 11, 13… n'ont pas de diviseur commun : chaque pas parcourt toute la liste.
    let step = [7, 11, 13, 17, 19, 23][(channel % 6) as usize];
    ((channel * 31 + n * step) % QUESTIONS) as i32
}

async fn private_ctx(st: &AppState, uid: i64, cid: i64) -> ApiResult<ChannelCtx> {
    let ctx = messaging::channel_ctx(st, uid, cid).await?;
    if !ctx.e2ee || !matches!(ctx.kind.as_str(), "dm" | "group") {
        return Err(AppError::bad_request("La question du jour existe seulement dans les conversations privées"));
    }
    Ok(ctx)
}

async fn state(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    private_ctx(&st, u.id, id).await?;
    let on: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM daily_chats WHERE channel_id = $1)").bind(id).fetch_one(&st.db).await?;
    Ok(Json(json!({ "on": on })))
}

#[derive(Deserialize)]
struct Turn {
    on: bool,
}

async fn turn(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Turn>) -> ApiResult<Json<Value>> {
    let ctx = private_ctx(&st, u.id, id).await?;
    messaging::can_write(&st, &u, &ctx).await?;
    st.actions.check(&st.db, u.id, "daily_turn")?;
    if r.on {
        sqlx::query("INSERT INTO daily_chats (channel_id, timezone) SELECT $1, timezone FROM users WHERE id = $2 ON CONFLICT (channel_id) DO UPDATE SET on_since = now()").bind(id).bind(u.id).execute(&st.db).await?;
        publish(&st, id).await?;
    } else {
        sqlx::query("DELETE FROM daily_chats WHERE channel_id = $1").bind(id).execute(&st.db).await?;
    }
    Ok(Json(json!({ "on": r.on })))
}

/// Publie la question d'aujourd'hui, une seule fois.
async fn publish(st: &AppState, cid: i64) -> ApiResult<()> {
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM daily_rounds WHERE channel_id = $1").bind(cid).fetch_one(&st.db).await?;
    let rid: Option<i64> = sqlx::query_scalar("INSERT INTO daily_rounds (channel_id, day, question) SELECT $1, velox_local_now(timezone)::date, $2 FROM daily_chats WHERE channel_id = $1 ON CONFLICT DO NOTHING RETURNING id").bind(cid).bind(pick(cid, n)).fetch_optional(&st.db).await?;
    if let Some(rid) = rid {
        messaging::post_system_message(st, cid, &format!("[[daily:{rid}]]"), vec![]).await?;
    }
    Ok(())
}

async fn round(st: &AppState, uid: i64, rid: i64) -> ApiResult<ChannelCtx> {
    let gone = || AppError::not_found("Question introuvable");
    let cid: i64 = sqlx::query_scalar("SELECT channel_id FROM daily_rounds WHERE id = $1").bind(rid).fetch_optional(&st.db).await?.ok_or_else(gone)?;
    private_ctx(st, uid, cid).await.map_err(|_| gone())
}

async fn view(st: &AppState, uid: i64, rid: i64) -> ApiResult<Value> {
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT jsonb_build_object('id', r.id, 'channel_id', r.channel_id, 'day', r.day, 'question', r.question, 'opened', r.opened_at IS NOT NULL,
            'members', (SELECT coalesce(jsonb_agg(jsonb_build_object('user', {MINI_USER_SQL}, 'done', a.user_id IS NOT NULL, 'content', CASE WHEN r.opened_at IS NOT NULL OR a.user_id = $2 THEN a.content END) ORDER BY u.id <> $2, u.id), '[]')
                FROM users u LEFT JOIN daily_answers a ON a.round_id = r.id AND a.user_id = u.id
                WHERE NOT u.is_bot AND (a.user_id IS NOT NULL OR (r.opened_at IS NULL AND EXISTS(SELECT 1 FROM channel_members m WHERE m.channel_id = r.channel_id AND m.user_id = u.id)))))
         FROM daily_rounds r WHERE r.id = $1"
    ))
    .bind(rid)
    .bind(uid)
    .fetch_one(&st.db)
    .await?;
    Ok(v)
}

async fn show(State(st): State<AppState>, u: AuthUser, Path(rid): Path<i64>) -> ApiResult<Json<Value>> {
    round(&st, u.id, rid).await?;
    Ok(Json(view(&st, u.id, rid).await?))
}

#[derive(Deserialize)]
struct Answer {
    content: String,
}

async fn answer(State(st): State<AppState>, u: AuthUser, Path(rid): Path<i64>, Json(r): Json<Answer>) -> ApiResult<Json<Value>> {
    let ctx = round(&st, u.id, rid).await?;
    messaging::can_write(&st, &u, &ctx).await?;
    // Une enveloppe chiffrée, signée par la personne qui répond : jamais un texte en clair.
    let env: Value = serde_json::from_str(&r.content).unwrap_or_default();
    if r.content.len() > 30_000 || env["sender"].as_i64() != Some(u.id) || !env["ct"].is_string() || !env["keys"].is_object() {
        return Err(AppError::bad_request("La réponse doit être chiffrée par votre appareil"));
    }
    st.actions.check(&st.db, u.id, "daily_answer")?;
    let mut tx = st.db.begin().await?;
    // Verrou : la dernière réponse ouvre la question, une seule fois, et plus rien ne change ensuite.
    let opened: bool = sqlx::query_scalar("SELECT opened_at IS NOT NULL FROM daily_rounds WHERE id = $1 FOR UPDATE").bind(rid).fetch_one(&mut *tx).await?;
    if opened {
        return Err(AppError::conflict("Les réponses sont déjà ouvertes"));
    }
    sqlx::query("INSERT INTO daily_answers (round_id, user_id, content) VALUES ($1,$2,$3) ON CONFLICT (round_id, user_id) DO UPDATE SET content = excluded.content").bind(rid).bind(u.id).bind(&r.content).execute(&mut *tx).await?;
    // Il faut au moins deux réponses : une personne restée seule dans un groupe n'ouvre rien.
    sqlx::query(
        "UPDATE daily_rounds r SET opened_at = now() WHERE r.id = $1 AND (SELECT count(*) FROM daily_answers a WHERE a.round_id = r.id) >= 2
         AND NOT EXISTS (SELECT 1 FROM channel_members m JOIN users u ON u.id = m.user_id AND NOT u.is_bot LEFT JOIN daily_answers a ON a.round_id = r.id AND a.user_id = m.user_id WHERE m.channel_id = r.channel_id AND a.user_id IS NULL)",
    )
    .bind(rid)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    messaging::emit(&st, &ctx, event("CARD_UPDATE", json!({"kind": "daily", "id": rid}))).await;
    Ok(Json(view(&st, u.id, rid).await?))
}

/// Toutes les minutes : la question arrive à partir de 9 h, à l'heure de la personne qui l'a activée.
pub async fn tick(st: &AppState) {
    let due: Vec<i64> = sqlx::query_scalar(
        "SELECT d.channel_id FROM daily_chats d WHERE extract(hour FROM velox_local_now(d.timezone)) >= 9
         AND NOT EXISTS (SELECT 1 FROM daily_rounds r WHERE r.channel_id = d.channel_id AND r.day >= velox_local_now(d.timezone)::date)
         AND ((SELECT count(*) FROM daily_rounds r WHERE r.channel_id = d.channel_id AND r.day >= d.on_since::date) < $1
              OR EXISTS (SELECT 1 FROM (SELECT id FROM daily_rounds r WHERE r.channel_id = d.channel_id ORDER BY r.day DESC LIMIT $1) x JOIN daily_answers a ON a.round_id = x.id)) LIMIT 200",
    )
    .bind(SILENT)
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    for cid in due {
        if let Err(e) = publish(st, cid).await {
            tracing::warn!("question du jour : {}", e.message);
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn toutes_les_questions() {
        for c in 1..40 {
            let seen: std::collections::HashSet<i32> = (0..super::QUESTIONS).map(|n| super::pick(c, n)).collect();
            assert_eq!(seen.len() as i64, super::QUESTIONS);
        }
    }
}
