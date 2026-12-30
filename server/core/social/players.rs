//! « Cherche 2 joueurs ce soir » : une carte dans un salon, avec l'heure, le salon vocal et les places.
//! Un rappel est envoyé dix minutes avant aux personnes inscrites.

use axum::{
    extract::{Path, State},
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use super::clean;
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging::{self, ChannelCtx},
    notifications::{event, notify},
    servers::{self, perm},
    state::AppState,
    users::MINI_USER_SQL,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/channels/{id}/player-searches", post(create)).route("/player-searches/{id}", get(show).post(answer).delete(close))
}

#[derive(Deserialize)]
struct Create {
    title: String,
    #[serde(default)]
    note: String,
    voice_id: Option<i64>,
    places: i32,
    starts_at: DateTime<Utc>,
}

async fn create(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Create>) -> ApiResult<Json<Value>> {
    let ctx = messaging::channel_ctx(&st, u.id, id).await?;
    let sid = ctx.server_id.ok_or_else(|| AppError::bad_request("Une recherche de joueurs se publie dans le salon d'un serveur"))?;
    st.actions.check(&st.db, u.id, "social_card")?;
    let (title, note) = (clean(&r.title, 80), clean(&r.note, 200));
    if title.is_empty() || !(2..=50).contains(&r.places) {
        return Err(AppError::bad_request("Donnez un titre et de 2 à 50 places, vous compris"));
    }
    let now = Utc::now();
    if r.starts_at < now - chrono::Duration::minutes(5) || r.starts_at > now + chrono::Duration::days(60) {
        return Err(AppError::bad_request("Choisissez une heure à venir, dans les 60 prochains jours"));
    }
    if let Some(v) = r.voice_id {
        let kind: Option<String> = sqlx::query_scalar("SELECT kind FROM channels WHERE id = $1 AND server_id = $2").bind(v).bind(sid).fetch_optional(&st.db).await?;
        if kind.as_deref() != Some("voice") || servers::channel_perms(&st, sid, v, u.id).await? & perm::VIEW_CHANNELS == 0 {
            return Err(AppError::bad_request("Salon vocal introuvable"));
        }
    }
    crate::features::automod::check(&st, &u, &ctx, &format!("{title}\n{note}")).await?;
    let pid: i64 = sqlx::query_scalar("INSERT INTO player_searches (channel_id, author_id, title, note, voice_id, places, starts_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id")
        .bind(id)
        .bind(u.id)
        .bind(&title)
        .bind(&note)
        .bind(r.voice_id)
        .bind(r.places)
        .bind(r.starts_at)
        .fetch_one(&st.db)
        .await?;
    sqlx::query("INSERT INTO player_search_members (search_id, user_id) VALUES ($1,$2)").bind(pid).bind(u.id).execute(&st.db).await?;
    match super::post_card(&st, &u, &ctx, "players", format!("[[players:{pid}]]")).await {
        Ok(v) => Ok(Json(v)),
        Err(e) => {
            let _ = sqlx::query("DELETE FROM player_searches WHERE id = $1").bind(pid).execute(&st.db).await;
            Err(e)
        }
    }
}

async fn load(st: &AppState, uid: i64, id: i64) -> ApiResult<(i64, ChannelCtx)> {
    let gone = || AppError::not_found("Cette recherche n'existe plus");
    let (ch, author): (i64, i64) = sqlx::query_as("SELECT channel_id, author_id FROM player_searches WHERE id = $1").bind(id).fetch_optional(&st.db).await?.ok_or_else(gone)?;
    Ok((author, messaging::channel_ctx(st, uid, ch).await.map_err(|_| gone())?))
}

async fn view(st: &AppState, uid: i64, id: i64) -> ApiResult<Value> {
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT jsonb_build_object('id', p.id, 'channel_id', p.channel_id, 'author_id', p.author_id, 'title', p.title, 'note', p.note, 'places', p.places, 'starts_at', p.starts_at, 'closed', p.closed_at IS NOT NULL,
            'voice', (SELECT jsonb_build_object('id', c.id, 'name', c.name) FROM channels c WHERE c.id = p.voice_id AND channel_perms(c.server_id, c.id, $2) & 1 <> 0),
            'members', (SELECT coalesce(jsonb_agg(jsonb_build_object('user', {MINI_USER_SQL}, 'maybe', m.maybe) ORDER BY m.joined_at), '[]') FROM player_search_members m JOIN users u ON u.id = m.user_id WHERE m.search_id = p.id))
         FROM player_searches p WHERE p.id = $1"
    ))
    .bind(id)
    .bind(uid)
    .fetch_one(&st.db)
    .await?;
    Ok(v)
}

async fn show(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    load(&st, u.id, id).await?;
    Ok(Json(view(&st, u.id, id).await?))
}

async fn changed(st: &AppState, ctx: &ChannelCtx, id: i64) {
    messaging::emit(st, ctx, event("CARD_UPDATE", json!({ "kind": "players", "id": id }))).await;
}

#[derive(Deserialize)]
struct Answer {
    /// « yes », « maybe » ou « no ».
    state: String,
}

async fn answer(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Answer>) -> ApiResult<Json<Value>> {
    let (author, ctx) = load(&st, u.id, id).await?;
    if let Some(sid) = ctx.server_id {
        messaging::server_write_guard(&st, sid, u.id).await?;
    }
    if author == u.id {
        return Err(AppError::bad_request("Vous organisez cette partie : fermez-la si elle n'a plus lieu"));
    }
    let mut tx = st.db.begin().await?;
    // Verrou : deux personnes ne prennent pas la dernière place en même temps.
    let (places, over): (i32, bool) = sqlx::query_as("SELECT places, closed_at IS NOT NULL OR starts_at < now() - interval '6 hours' FROM player_searches WHERE id = $1 FOR UPDATE").bind(id).fetch_one(&mut *tx).await?;
    if over {
        return Err(AppError::bad_request("Cette recherche est terminée"));
    }
    match r.state.as_str() {
        "no" => {
            sqlx::query("DELETE FROM player_search_members WHERE search_id = $1 AND user_id = $2").bind(id).bind(u.id).execute(&mut *tx).await?;
        }
        s @ ("yes" | "maybe") => {
            let (sure, all): (i64, i64) = sqlx::query_as("SELECT count(*) FILTER (WHERE NOT maybe), count(*) FROM player_search_members WHERE search_id = $1 AND user_id <> $2").bind(id).bind(u.id).fetch_one(&mut *tx).await?;
            if s == "yes" && sure >= places as i64 {
                return Err(AppError::conflict("Il n'y a plus de place"));
            }
            if all >= 200 {
                return Err(AppError::conflict("Trop de réponses"));
            }
            sqlx::query("INSERT INTO player_search_members (search_id, user_id, maybe) VALUES ($1,$2,$3) ON CONFLICT (search_id, user_id) DO UPDATE SET maybe = EXCLUDED.maybe").bind(id).bind(u.id).bind(s == "maybe").execute(&mut *tx).await?;
        }
        _ => return Err(AppError::bad_request("Réponse inconnue")),
    }
    tx.commit().await?;
    changed(&st, &ctx, id).await;
    Ok(Json(view(&st, u.id, id).await?))
}

async fn close(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let (author, ctx) = load(&st, u.id, id).await?;
    if author != u.id && !ctx.can(perm::MANAGE_MESSAGES) {
        return Err(AppError::forbidden("Seule la personne qui organise peut fermer cette recherche"));
    }
    sqlx::query("UPDATE player_searches SET closed_at = now() WHERE id = $1 AND closed_at IS NULL").bind(id).execute(&st.db).await?;
    changed(&st, &ctx, id).await;
    Ok(Json(view(&st, u.id, id).await?))
}

/// Rappel dix minutes avant, aux personnes qui voient encore le salon.
pub async fn tick(st: &AppState) {
    let due: Vec<(i64, i64, i64, String, DateTime<Utc>)> = sqlx::query_as(
        "UPDATE player_searches SET reminded = TRUE WHERE NOT reminded AND closed_at IS NULL AND starts_at <= now() + interval '10 minutes' RETURNING id, channel_id, author_id, title, starts_at",
    )
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    for (id, ch, author, title, starts) in due {
        if starts < Utc::now() - chrono::Duration::minutes(15) {
            continue;
        }
        let ids: Vec<(i64, i64, bool)> = sqlx::query_as(
            "SELECT m.user_id, c.server_id, m.maybe FROM player_search_members m JOIN channels c ON c.id = $2 WHERE m.search_id = $1 AND channel_perms(c.server_id, c.id, m.user_id) & 1 <> 0",
        )
        .bind(id)
        .bind(ch)
        .fetch_all(&st.db)
        .await
        .unwrap_or_default();
        let sure = ids.iter().filter(|x| !x.2).count();
        for (uid, sid, maybe) in ids {
            notify(st, uid, "players_soon", json!({ "server_id": sid, "channel_id": ch, "title": title, "starts_at": starts })).await;
            // Quête : une partie organisée par quelqu'un d'autre, avec au moins deux personnes sûres.
            if uid != author && !maybe && sure >= 2 {
                super::quests::hit(st, uid, "players", &id.to_string()).await;
            }
        }
    }
}
