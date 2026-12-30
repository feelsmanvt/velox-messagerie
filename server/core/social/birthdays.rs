//! Anniversaires : jour et mois, jamais l'année. Les amis sont prévenus le matin même si la personne
//! le veut ; un serveur ne le fête que si son équipe a activé le bot ET si la personne l'a choisi.

use axum::{
    extract::{Path, State},
    routing::{get, post},
    Json, Router,
};
use chrono::{Datelike, Timelike, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    notifications::{event, notify},
    servers::perm,
    state::AppState,
    users::MINI_USER_SQL,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/me/birthday", get(mine).put(save).delete(forget))
        .route("/me/birthdays/today", get(today))
        .route("/birthdays/{id}", get(card))
        .route("/birthdays/{id}/wish", post(wish))
}

/// Réglages du bot `birthdays` : salon et petit mot.
pub fn sanitize(cfg: &mut Value) {
    let text = super::clean(cfg["text"].as_str().unwrap_or(""), 200);
    *cfg = json!({ "channel_id": cfg["channel_id"].as_i64(), "text": text });
}

/// Le 29 février est fêté le 28 les années où il n'existe pas.
fn is_day(day: i32, month: i32, now: chrono::NaiveDate) -> bool {
    let leap = chrono::NaiveDate::from_ymd_opt(now.year(), 2, 29).is_some();
    let day = if (day, month) == (29, 2) && !leap { 28 } else { day };
    now.day() as i32 == day && now.month() as i32 == month
}

async fn mine(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let row: Option<(Option<i32>, Option<i32>, bool)> = sqlx::query_as("SELECT day, month, notify_friends FROM birthdays WHERE user_id = $1").bind(u.id).fetch_optional(&st.db).await?;
    let (day, month, friends) = row.unwrap_or((None, None, true));
    let servers: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'icon_url', s.icon_url,
            'on', EXISTS(SELECT 1 FROM birthday_servers b WHERE b.user_id = $1 AND b.server_id = s.id)) ORDER BY s.name), '[]')
         FROM server_members m JOIN servers s ON s.id = m.server_id JOIN server_bots k ON k.server_id = s.id AND k.bot = 'birthdays' AND k.enabled WHERE m.user_id = $1",
    )
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(json!({ "day": day, "month": month, "notify_friends": friends, "servers": servers })))
}

#[derive(Deserialize)]
struct Save {
    day: i32,
    month: i32,
    #[serde(default)]
    notify_friends: bool,
    #[serde(default)]
    servers: Vec<i64>,
}

async fn save(State(st): State<AppState>, u: AuthUser, Json(r): Json<Save>) -> ApiResult<Json<Value>> {
    // 2024 est bissextile : le 29 février est accepté.
    if chrono::NaiveDate::from_ymd_opt(2024, r.month.max(0) as u32, r.day.max(0) as u32).is_none() {
        return Err(AppError::bad_request("Cette date n'existe pas"));
    }
    let mut tx = st.db.begin().await?;
    sqlx::query("INSERT INTO birthdays (user_id, day, month, notify_friends) VALUES ($1,$2,$3,$4) ON CONFLICT (user_id) DO UPDATE SET day = EXCLUDED.day, month = EXCLUDED.month, notify_friends = EXCLUDED.notify_friends")
        .bind(u.id)
        .bind(r.day)
        .bind(r.month)
        .bind(r.notify_friends)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM birthday_servers WHERE user_id = $1").bind(u.id).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO birthday_servers (user_id, server_id) SELECT $1, server_id FROM server_members WHERE user_id = $1 AND server_id = ANY($2)").bind(u.id).bind(&r.servers).execute(&mut *tx).await?;
    tx.commit().await?;
    mine(State(st), u).await
}

async fn forget(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    sqlx::query("DELETE FROM birthday_servers WHERE user_id = $1").bind(u.id).execute(&st.db).await?;
    sqlx::query("UPDATE birthdays SET day = NULL, month = NULL WHERE user_id = $1").bind(u.id).execute(&st.db).await?;
    mine(State(st), u).await
}

/// Amis dont c'est l'anniversaire aujourd'hui (seulement ceux qui préviennent leurs amis).
async fn today(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let day = Utc::now().with_timezone(&chrono_tz::Europe::Paris).date_naive();
    let rows: Vec<(i64, i32, i32)> = sqlx::query_as(
        "SELECT b.user_id, b.day, b.month FROM birthdays b JOIN relationships r ON r.user_id = b.user_id AND r.other_id = $1 AND r.status = 'friend' WHERE b.notify_friends AND b.day IS NOT NULL AND b.month = $2",
    )
    .bind(u.id)
    .bind(day.month() as i32)
    .fetch_all(&st.db)
    .await?;
    Ok(Json(json!(rows.into_iter().filter(|r| is_day(r.1, r.2, day)).map(|r| r.0).collect::<Vec<_>>())))
}

struct Post {
    server_id: i64,
    channel_id: i64,
    user_id: i64,
}

async fn load(st: &AppState, uid: i64, id: i64) -> ApiResult<Post> {
    let gone = || AppError::not_found("Anniversaire introuvable");
    let (server_id, channel_id, user_id): (i64, i64, i64) = sqlx::query_as("SELECT server_id, channel_id, user_id FROM birthday_posts WHERE id = $1").bind(id).fetch_optional(&st.db).await?.ok_or_else(gone)?;
    messaging::channel_ctx(st, uid, channel_id).await.map_err(|_| gone())?;
    Ok(Post { server_id, channel_id, user_id })
}

async fn view(st: &AppState, uid: i64, id: i64, p: &Post) -> ApiResult<Value> {
    let (user, wishes, wished, server): (Value, i64, bool, String) = sqlx::query_as(&format!(
        "SELECT {MINI_USER_SQL}, (SELECT count(*) FROM birthday_wishes WHERE post_id = $1), EXISTS(SELECT 1 FROM birthday_wishes WHERE post_id = $1 AND user_id = $2),
                (SELECT name FROM servers WHERE id = $4) FROM users u WHERE u.id = $3"
    ))
    .bind(id)
    .bind(uid)
    .bind(p.user_id)
    .bind(p.server_id)
    .fetch_one(&st.db)
    .await?;
    let cfg = crate::bots::config(st, p.server_id, "birthdays").await.unwrap_or_default();
    Ok(json!({ "id": id, "channel_id": p.channel_id, "user": user, "server_name": server, "text": cfg["text"].as_str().unwrap_or(""), "wishes": wishes, "wished": wished, "open": true }))
}

async fn card(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let p = load(&st, u.id, id).await?;
    Ok(Json(view(&st, u.id, id, &p).await?))
}

async fn wish(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "reaction")?;
    let p = load(&st, u.id, id).await?;
    if p.user_id == u.id {
        return Err(AppError::bad_request("C'est votre anniversaire : les autres s'en occupent"));
    }
    let new = sqlx::query("INSERT INTO birthday_wishes (post_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING").bind(id).bind(u.id).execute(&st.db).await?.rows_affected() > 0;
    if new {
        let ctx = messaging::channel_ctx(&st, u.id, p.channel_id).await?;
        messaging::emit(&st, &ctx, event("CARD_UPDATE", json!({ "kind": "birthday", "id": id }))).await;
    }
    Ok(Json(view(&st, u.id, id, &p).await?))
}

/// À partir de 9 h (heure de Paris) : prévient les amis et publie la carte dans les serveurs choisis.
pub async fn tick(st: &AppState) {
    let now = Utc::now().with_timezone(&chrono_tz::Europe::Paris);
    if now.hour() < 9 {
        return;
    }
    let day = now.date_naive();
    let rows: Vec<(i64, i32, i32, bool)> = sqlx::query_as(
        "SELECT b.user_id, b.day, b.month, b.notify_friends FROM birthdays b JOIN users u ON u.id = b.user_id AND (u.banned_until IS NULL OR u.banned_until <= now()) WHERE b.day IS NOT NULL AND b.month = $1 AND b.last_year < $2",
    )
    .bind(day.month() as i32)
    .bind(day.year())
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    for (uid, d, m, friends) in rows {
        if !is_day(d, m, day) {
            continue;
        }
        let first = sqlx::query("UPDATE birthdays SET last_year = $2 WHERE user_id = $1 AND last_year < $2").bind(uid).bind(day.year()).execute(&st.db).await;
        if !first.is_ok_and(|r| r.rows_affected() == 1) {
            continue;
        }
        if let Err(e) = celebrate(st, uid, day.year(), friends).await {
            tracing::warn!("anniversaire de {uid} : {e:?}");
        }
    }
}

async fn celebrate(st: &AppState, uid: i64, year: i32, friends: bool) -> ApiResult<()> {
    if friends {
        let name: String = sqlx::query_scalar("SELECT coalesce(display_name, username) FROM users WHERE id = $1").bind(uid).fetch_one(&st.db).await?;
        let ids: Vec<i64> = sqlx::query_scalar("SELECT other_id FROM relationships WHERE user_id = $1 AND status = 'friend'").bind(uid).fetch_all(&st.db).await?;
        for id in ids {
            notify(st, id, "birthday", json!({ "from": uid, "username": name })).await;
        }
    }
    let servers: Vec<(i64, Value)> = sqlx::query_as(
        "SELECT b.server_id, k.config FROM birthday_servers b JOIN server_bots k ON k.server_id = b.server_id AND k.bot = 'birthdays' AND k.enabled
         JOIN server_members m ON m.server_id = b.server_id AND m.user_id = b.user_id
         WHERE b.user_id = $1 AND NOT EXISTS(SELECT 1 FROM member_quarantine q WHERE q.server_id = b.server_id AND q.user_id = b.user_id)",
    )
    .bind(uid)
    .fetch_all(&st.db)
    .await?;
    for (sid, cfg) in servers {
        let Some(ch) = messaging::announce_channel(st, sid, cfg["channel_id"].as_i64(), uid).await else { continue };
        // La carte montre une date personnelle : jamais dans un salon que la personne ne voit pas.
        if messaging::channel_ctx(st, uid, ch).await.map_or(true, |c| !c.can(perm::VIEW_CHANNELS)) {
            continue;
        }
        let pid: Option<i64> = sqlx::query_scalar("INSERT INTO birthday_posts (server_id, channel_id, user_id, year) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id").bind(sid).bind(ch).bind(uid).bind(year).fetch_optional(&st.db).await?;
        if let Some(pid) = pid {
            let mid = messaging::post_system_message_id(st, ch, &format!("[[birthday:{pid}]]"), vec![uid]).await?;
            sqlx::query("UPDATE birthday_posts SET message_id = $2 WHERE id = $1").bind(pid).bind(mid).execute(&st.db).await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn jour_et_29_fevrier() {
        let d = |y, m, d| chrono::NaiveDate::from_ymd_opt(y, m, d).unwrap();
        assert!(super::is_day(14, 6, d(2027, 6, 14)));
        assert!(!super::is_day(14, 6, d(2027, 6, 15)));
        assert!(super::is_day(29, 2, d(2028, 2, 29)));
        assert!(!super::is_day(29, 2, d(2028, 2, 28)));
        assert!(super::is_day(29, 2, d(2027, 2, 28)));
    }
}
