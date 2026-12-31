//! Messages qui se répètent (chaque jour, chaque semaine ou chaque mois) dans un salon de serveur.
//! Réservé aux personnes qui gèrent les messages, 10 au plus par serveur. Le message part au nom de la
//! personne qui l'a créé : si elle perd ce droit ou quitte le serveur, la répétition s'arrête.

use axum::{
    extract::{Path, State},
    routing::{get, patch},
    Json, Router,
};
use chrono::{DateTime, Datelike, Duration, NaiveDate, TimeZone, Utc};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use super::{audience_of, channel_ctx, copies_gone, copies_of, create_message, NewMessage};
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    notifications::{event, notify},
    servers::{self, perm},
    state::AppState,
};

const MAX: i64 = 10;

pub fn routes() -> Router<AppState> {
    Router::new().route("/servers/{id}/repeats", get(list).post(create)).route("/servers/{id}/repeats/{rid}", patch(edit).delete(remove))
}

/// Prochain envoi après `after`. `days` : jours de la semaine (1 = lundi) ou jour du mois.
fn next_after(every: &str, days: &[i32], minute: i32, tz: Tz, until: Option<NaiveDate>, after: DateTime<Utc>) -> Option<DateTime<Utc>> {
    let mut day = after.with_timezone(&tz).date_naive();
    for _ in 0..64 {
        if until.is_some_and(|u| day > u) {
            return None;
        }
        let hit = match every {
            "day" => true,
            "week" => days.contains(&(day.weekday().number_from_monday() as i32)),
            _ => {
                // Le 31 devient le dernier jour des mois plus courts.
                let last = (day + Duration::days(1)).month() != day.month();
                let want = days.first().copied().unwrap_or(1);
                day.day() as i32 == want || (last && want > day.day() as i32)
            }
        };
        if hit {
            let local = day.and_hms_opt((minute / 60) as u32, (minute % 60) as u32, 0)?;
            // Heure sautée au passage à l'heure d'été : une heure plus tard.
            let at = tz.from_local_datetime(&local).earliest().or_else(|| tz.from_local_datetime(&(local + Duration::hours(1))).earliest())?.with_timezone(&Utc);
            if at > after {
                return Some(at);
            }
        }
        day = day.succ_opt()?;
    }
    None
}

#[derive(Deserialize)]
struct Rule {
    channel_id: i64,
    content: String,
    every: String,
    #[serde(default)]
    days: Vec<i32>,
    at_minute: i32,
    #[serde(default)]
    timezone: String,
    until: Option<NaiveDate>,
    #[serde(default)]
    replace: bool,
}

async fn guard(st: &AppState, u: &AuthUser, sid: i64, channel: Option<i64>) -> ApiResult<()> {
    let denied = || AppError::forbidden("Il faut la permission « Gérer les messages »");
    match channel {
        Some(cid) => {
            let ctx = channel_ctx(st, u.id, cid).await?;
            if ctx.server_id != Some(sid) || !matches!(ctx.kind.as_str(), "text" | "announcement") || ctx.ticket_owner.is_some() {
                return Err(AppError::bad_request("Choisissez un salon textuel de ce serveur"));
            }
            if !ctx.can(perm::MANAGE_MESSAGES) || !ctx.can(perm::SEND_MESSAGES) {
                return Err(denied());
            }
        }
        None => {
            let p = servers::member_perms(st, sid, u.id).await?.ok_or_else(denied)?;
            if p & perm::MANAGE_MESSAGES == 0 {
                return Err(denied());
            }
        }
    }
    Ok(())
}

/// Vérifie la règle et calcule le premier envoi.
fn plan(r: &mut Rule) -> ApiResult<DateTime<Utc>> {
    r.content = r.content.trim().to_string();
    if r.content.is_empty() || r.content.chars().count() > 4000 {
        return Err(AppError::bad_request("Écrivez un message (4 000 caractères au maximum)"));
    }
    r.days.sort_unstable();
    r.days.dedup();
    let days_ok = match r.every.as_str() {
        "day" => {
            r.days.clear();
            true
        }
        "week" => !r.days.is_empty() && r.days.iter().all(|d| (1..=7).contains(d)),
        "month" => r.days.len() == 1 && (1..=31).contains(&r.days[0]),
        _ => false,
    };
    if !days_ok || !(0..1440).contains(&r.at_minute) {
        return Err(AppError::bad_request("Choisissez au moins un jour et une heure"));
    }
    let tz: Tz = r.timezone.parse().unwrap_or(chrono_tz::Europe::Paris);
    r.timezone = tz.name().to_string();
    next_after(&r.every, &r.days, r.at_minute, tz, r.until, Utc::now()).ok_or_else(|| AppError::bad_request("Aucun envoi avant la date de fin"))
}

/// Seulement les salons que la personne peut voir.
async fn list(State(st): State<AppState>, u: AuthUser, Path(sid): Path<i64>) -> ApiResult<Json<Value>> {
    guard(&st, &u, sid, None).await?;
    let rows: Vec<(i64, Value)> = sqlx::query_as("SELECT channel_id, to_jsonb(r) FROM message_repeats r WHERE server_id = $1 ORDER BY active DESC, next_at").bind(sid).fetch_all(&st.db).await?;
    let mut out = vec![];
    for (cid, v) in rows {
        if channel_ctx(&st, u.id, cid).await.is_ok() {
            out.push(v);
        }
    }
    Ok(Json(json!(out)))
}

async fn create(State(st): State<AppState>, u: AuthUser, Path(sid): Path<i64>, Json(mut r): Json<Rule>) -> ApiResult<Json<Value>> {
    guard(&st, &u, sid, Some(r.channel_id)).await?;
    let next = plan(&mut r)?;
    let mut tx = st.db.begin().await?;
    // Le serveur est verrouillé : deux demandes en même temps ne dépassent pas la limite.
    sqlx::query("SELECT 1 FROM servers WHERE id = $1 FOR UPDATE").bind(sid).execute(&mut *tx).await?;
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM message_repeats WHERE server_id = $1").bind(sid).fetch_one(&mut *tx).await?;
    if n >= MAX {
        return Err(AppError::bad_request(format!("{MAX} messages répétés au maximum par serveur")));
    }
    let v: Value = sqlx::query_scalar(
        "INSERT INTO message_repeats (server_id, channel_id, author_id, content, every, days, at_minute, timezone, until_day, replace, next_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING to_jsonb(message_repeats)",
    )
    .bind(sid)
    .bind(r.channel_id)
    .bind(u.id)
    .bind(&r.content)
    .bind(&r.every)
    .bind(&r.days)
    .bind(r.at_minute)
    .bind(&r.timezone)
    .bind(r.until)
    .bind(r.replace)
    .bind(next)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    servers::audit(&st, sid, u.id, "repeat_create", "channel", Some(r.channel_id), json!({"every": r.every})).await;
    Ok(Json(v))
}

/// La personne qui modifie devient l'auteur : le message part toujours au nom de qui l'a écrit.
async fn edit(State(st): State<AppState>, u: AuthUser, Path((sid, rid)): Path<(i64, i64)>, Json(mut r): Json<Rule>) -> ApiResult<Json<Value>> {
    let old = channel_of(&st, sid, rid).await?;
    guard(&st, &u, sid, Some(old)).await?;
    guard(&st, &u, sid, Some(r.channel_id)).await?;
    let next = plan(&mut r)?;
    let v: Option<Value> = sqlx::query_scalar(
        "UPDATE message_repeats SET last_id = CASE WHEN channel_id = $3 THEN last_id END, channel_id = $3, author_id = $4, content = $5, every = $6, days = $7, at_minute = $8,
            timezone = $9, until_day = $10, replace = $11, next_at = $12, active = TRUE WHERE id = $1 AND server_id = $2 RETURNING to_jsonb(message_repeats)",
    )
    .bind(rid)
    .bind(sid)
    .bind(r.channel_id)
    .bind(u.id)
    .bind(&r.content)
    .bind(&r.every)
    .bind(&r.days)
    .bind(r.at_minute)
    .bind(&r.timezone)
    .bind(r.until)
    .bind(r.replace)
    .bind(next)
    .fetch_optional(&st.db)
    .await?;
    Ok(Json(v.ok_or_else(|| AppError::not_found("Message répété introuvable"))?))
}

async fn channel_of(st: &AppState, sid: i64, rid: i64) -> ApiResult<i64> {
    let c: Option<i64> = sqlx::query_scalar("SELECT channel_id FROM message_repeats WHERE id = $1 AND server_id = $2").bind(rid).bind(sid).fetch_optional(&st.db).await?;
    c.ok_or_else(|| AppError::not_found("Message répété introuvable"))
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path((sid, rid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    let cid = channel_of(&st, sid, rid).await?;
    guard(&st, &u, sid, Some(cid)).await?;
    sqlx::query("DELETE FROM message_repeats WHERE id = $1").bind(rid).execute(&st.db).await?;
    servers::audit(&st, sid, u.id, "repeat_delete", "channel", Some(cid), json!({})).await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(sqlx::FromRow)]
struct Due {
    id: i64,
    server_id: i64,
    channel_id: i64,
    author_id: i64,
    username: String,
    content: String,
    every: String,
    days: Vec<i32>,
    at_minute: i32,
    timezone: String,
    until_day: Option<NaiveDate>,
    replace: bool,
    last_id: Option<i64>,
    suspended: bool,
}

/// Tâche de fond : envoie les messages dont l'heure est arrivée.
pub async fn dispatch(st: &AppState) {
    let due: Vec<Due> = sqlx::query_as(
        "SELECT r.id, r.server_id, r.channel_id, r.author_id, u.username, r.content, r.every, r.days, r.at_minute, r.timezone, r.until_day, r.replace, r.last_id,
            coalesce(GREATEST(u.banned_until, u.paused_until) > now(), false) AS suspended
         FROM message_repeats r JOIN users u ON u.id = r.author_id WHERE r.active AND r.next_at <= now() ORDER BY r.next_at LIMIT 50",
    )
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    for r in due {
        let tz: Tz = r.timezone.parse().unwrap_or(chrono_tz::Europe::Paris);
        let next = next_after(&r.every, &r.days, r.at_minute, tz, r.until_day, Utc::now());
        // La date suivante est notée avant l'envoi : un arrêt du serveur ne fait pas partir le message deux fois.
        let _ = sqlx::query("UPDATE message_repeats SET next_at = coalesce($2, next_at), active = $2 IS NOT NULL WHERE id = $1").bind(r.id).bind(next).execute(&st.db).await;
        if let Err(e) = send(st, &r).await {
            let _ = sqlx::query("UPDATE message_repeats SET active = FALSE WHERE id = $1").bind(r.id).execute(&st.db).await;
            notify(st, r.author_id, "scheduled_failed", json!({"channel_id": r.channel_id, "server_id": r.server_id, "reason": e.message})).await;
        }
    }
}

async fn send(st: &AppState, r: &Due) -> ApiResult<()> {
    if r.suspended {
        return Err(AppError::forbidden("Compte suspendu"));
    }
    let user = AuthUser { id: r.author_id, username: r.username.clone(), session_id: Uuid::nil() };
    guard(st, &user, r.server_id, Some(r.channel_id)).await?;
    let ctx = channel_ctx(st, r.author_id, r.channel_id).await?;
    let msg = create_message(st, &user, &ctx, NewMessage { content: r.content.clone(), ..NewMessage::default() }, false).await?;
    sqlx::query("UPDATE message_repeats SET last_id = $2 WHERE id = $1").bind(r.id).bind(msg["id"].as_i64()).execute(&st.db).await?;
    if let (true, Some(old)) = (r.replace, r.last_id) {
        let copies = copies_of(st, &[old]).await;
        let gone = sqlx::query("DELETE FROM messages WHERE id = $1 AND channel_id = $2 AND author_id = $3").bind(old).bind(r.channel_id).bind(r.author_id).execute(&st.db).await?;
        if gone.rows_affected() > 0 {
            copies_gone(st, copies).await;
            let (_, ids) = audience_of(st, r.channel_id).await?;
            st.hub.send_users(&ids, &event("MESSAGE_DELETE", json!({"id": old, "channel_id": r.channel_id})));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(s: &str) -> DateTime<Utc> {
        s.parse().unwrap()
    }

    #[test]
    fn prochain_envoi() {
        let paris = chrono_tz::Europe::Paris;
        let next = |every: &str, days: &[i32], min, from: &str| next_after(every, days, min, paris, None, at(from)).unwrap();
        // Chaque lundi à 18 h ; le mercredi 30 décembre 2026, c'est le 4 janvier.
        assert_eq!(next("week", &[1], 1080, "2026-12-30T12:00:00Z"), at("2027-01-04T17:00:00Z"));
        // Même jour, juste avant puis juste après l'heure.
        assert_eq!(next("day", &[], 1080, "2026-12-30T16:59:00Z"), at("2026-12-30T17:00:00Z"));
        assert_eq!(next("day", &[], 1080, "2026-12-30T17:00:00Z"), at("2026-12-31T17:00:00Z"));
        // Le 31 de chaque mois : dernier jour de février.
        assert_eq!(next("month", &[31], 540, "2027-02-01T00:00:00Z"), at("2027-02-28T08:00:00Z"));
        // 2 h 30 n'existe pas la nuit du passage à l'heure d'été.
        assert_eq!(next("day", &[], 150, "2027-03-27T12:00:00Z"), at("2027-03-28T01:30:00Z"));
        assert!(next_after("week", &[1], 1080, paris, Some("2027-01-03".parse().unwrap()), at("2026-12-30T12:00:00Z")).is_none());
    }
}
