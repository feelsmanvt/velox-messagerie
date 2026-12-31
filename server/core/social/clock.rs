//! « Il est 3 h 12 chez cette personne » (si elle l'accepte) et statuts programmés selon l'heure.

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use chrono::{NaiveDateTime, Timelike, Datelike};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    state::AppState,
};

const MAX_SLOTS: usize = 20;

pub fn routes() -> Router<AppState> {
    Router::new().route("/me/clock", get(mine).put(save)).route("/users/{id}/clock", get(theirs))
}

#[derive(Deserialize, sqlx::FromRow, Clone)]
struct Slot {
    #[serde(default)]
    id: i64,
    label: String,
    #[serde(default)]
    emoji: String,
    status: String,
    days: i32,
    start_min: i32,
    end_min: i32,
}

impl Slot {
    /// Une plage qui passe minuit appartient au jour où elle commence.
    fn covers(&self, now: NaiveDateTime) -> bool {
        let m = (now.hour() * 60 + now.minute()) as i32;
        let today = now.weekday().num_days_from_monday() as i32;
        let on = |d: i32| self.days >> d & 1 == 1;
        if self.start_min < self.end_min {
            on(today) && (self.start_min..self.end_min).contains(&m)
        } else {
            (on(today) && m >= self.start_min) || (on((today + 6) % 7) && m < self.end_min)
        }
    }
}

const SLOTS: &str = "SELECT id, label, emoji, status, days, start_min, end_min FROM status_slots WHERE user_id = $1 ORDER BY id";

async fn mine(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let audience: Option<String> = sqlx::query_scalar("SELECT audience FROM user_clock WHERE user_id = $1").bind(u.id).fetch_optional(&st.db).await?;
    let slots: Vec<Slot> = sqlx::query_as(SLOTS).bind(u.id).fetch_all(&st.db).await?;
    let tz: String = sqlx::query_scalar("SELECT timezone FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await?;
    let slots: Vec<Value> = slots.iter().map(|s| json!({"id": s.id, "label": s.label, "emoji": s.emoji, "status": s.status, "days": s.days, "start_min": s.start_min, "end_min": s.end_min})).collect();
    Ok(Json(json!({ "audience": audience.unwrap_or_else(|| "off".into()), "timezone": tz, "slots": slots })))
}

#[derive(Deserialize)]
struct Save {
    audience: String,
    slots: Vec<Slot>,
}

async fn save(State(st): State<AppState>, u: AuthUser, Json(r): Json<Save>) -> ApiResult<Json<Value>> {
    if !matches!(r.audience.as_str(), "off" | "friends" | "all") || r.slots.len() > MAX_SLOTS {
        return Err(AppError::bad_request("Réglage invalide (20 statuts programmés au maximum)"));
    }
    st.actions.check(&st.db, u.id, "clock_edit")?;
    let mut tx = st.db.begin().await?;
    sqlx::query("INSERT INTO user_clock (user_id, audience) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET audience = excluded.audience").bind(u.id).bind(&r.audience).execute(&mut *tx).await?;
    let keep: Vec<i64> = r.slots.iter().map(|s| s.id).filter(|i| *i > 0).collect();
    sqlx::query("DELETE FROM status_slots WHERE user_id = $1 AND id <> ALL($2)").bind(u.id).bind(&keep).execute(&mut *tx).await?;
    for s in &r.slots {
        let label = super::clean(&s.label, 60);
        let day = 0..1440;
        if label.is_empty() || !crate::users::valid_status_emoji(&s.emoji) || !matches!(s.status.as_str(), "online" | "idle" | "dnd") || !(1..=127).contains(&s.days) || !day.contains(&s.start_min) || !day.contains(&s.end_min) || s.start_min == s.end_min {
            return Err(AppError::bad_request("Chaque statut a un nom, au moins un jour, et une heure de fin différente du début"));
        }
        let q = if s.id > 0 {
            sqlx::query("UPDATE status_slots SET label=$2, emoji=$3, status=$4, days=$5, start_min=$6, end_min=$7 WHERE user_id = $1 AND id = $8")
        } else {
            sqlx::query("INSERT INTO status_slots (user_id, label, emoji, status, days, start_min, end_min) SELECT $1,$2,$3,$4,$5,$6,$7 WHERE $8::bigint <= 0")
        };
        q.bind(u.id).bind(label).bind(&s.emoji).bind(&s.status).bind(s.days).bind(s.start_min).bind(s.end_min).bind(s.id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    apply(&st, u.id).await?;
    mine(State(st), u).await
}

/// Décalage avec l'heure de Londres, en minutes : ni la ville ni le nom du fuseau.
async fn theirs(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    if crate::users::is_blocked(&st, u.id, id).await? {
        return Ok(Json(json!({ "offset": null })));
    }
    let offset: Option<i32> = sqlx::query_scalar(
        "SELECT round(extract(epoch FROM velox_local_now(p.timezone) - (now() AT TIME ZONE 'UTC')) / 60)::int FROM user_clock c JOIN users p ON p.id = c.user_id
         WHERE c.user_id = $1 AND (c.audience = 'all' OR (c.audience = 'friends' AND EXISTS(SELECT 1 FROM relationships r WHERE r.user_id = $1 AND r.other_id = $2 AND r.status = 'friend')))",
    )
    .bind(id)
    .bind(u.id)
    .fetch_optional(&st.db)
    .await?;
    Ok(Json(json!({ "offset": offset })))
}

/// La personne vient de choisir un statut : la plage en cours ne le change plus, ni à sa fin.
pub async fn by_hand(st: &AppState, uid: i64) {
    let _ = sqlx::query("UPDATE user_clock SET by_hand = TRUE WHERE user_id = $1 AND slot_id IS NOT NULL").bind(uid).execute(&st.db).await;
}

type Before = (String, Option<String>, Option<String>, Option<chrono::DateTime<chrono::Utc>>);

/// Met le statut de la plage en cours, ou remet celui d'avant.
async fn apply(st: &AppState, uid: i64) -> ApiResult<()> {
    let slots: Vec<Slot> = sqlx::query_as(SLOTS).bind(uid).fetch_all(&st.db).await?;
    let mut tx = st.db.begin().await?;
    let Some((cur, before, by_hand)): Option<(Option<i64>, Option<Value>, bool)> = sqlx::query_as("SELECT slot_id, before, by_hand FROM user_clock WHERE user_id = $1 FOR UPDATE").bind(uid).fetch_optional(&mut *tx).await? else { return Ok(()) };
    let (now, now_status): (NaiveDateTime, Before) = {
        let (n, a, b, c, d): (NaiveDateTime, String, Option<String>, Option<String>, Option<chrono::DateTime<chrono::Utc>>) =
            sqlx::query_as("SELECT velox_local_now(timezone), status, custom_status_text, custom_status_emoji, custom_status_expires_at FROM users WHERE id = $1").bind(uid).fetch_one(&mut *tx).await?;
        (n, (a, b, c, d))
    };
    let next = slots.iter().find(|s| s.covers(now));
    if next.map(|s| s.id) == cur {
        return Ok(());
    }
    // Statut d'avant la première plage : gardé quand deux plages se suivent. Invisible : rien n'est montré.
    let hidden = now_status.0 == "invisible";
    let base = match (&before, by_hand) {
        (Some(b), false) => b.clone(),
        _ => json!({"status": now_status.0, "text": now_status.1, "emoji": now_status.2, "until": now_status.3}),
    };
    let set = "UPDATE users SET status = $2, custom_status_text = $3, custom_status_emoji = NULLIF($4, ''), custom_status_expires_at = $5 WHERE id = $1";
    let mut shown = None;
    match next {
        Some(s) => {
            if !hidden {
                sqlx::query(set).bind(uid).bind(&s.status).bind(&s.label).bind(&s.emoji).bind(None::<chrono::DateTime<chrono::Utc>>).execute(&mut *tx).await?;
                shown = Some(s.status.clone());
            }
            sqlx::query("UPDATE user_clock SET slot_id = $2, before = $3, by_hand = $4 WHERE user_id = $1").bind(uid).bind(s.id).bind(&base).bind(hidden).execute(&mut *tx).await?;
        }
        None => {
            if !by_hand && !hidden {
                let status = base["status"].as_str().unwrap_or("online").to_string();
                let until: Option<chrono::DateTime<chrono::Utc>> = serde_json::from_value(base["until"].clone()).ok().flatten();
                let over = until.is_some_and(|t| t < chrono::Utc::now());
                sqlx::query(set).bind(uid).bind(&status).bind(base["text"].as_str().filter(|_| !over)).bind(base["emoji"].as_str().filter(|_| !over)).bind(until.filter(|_| !over)).execute(&mut *tx).await?;
                shown = Some(status);
            }
            sqlx::query("UPDATE user_clock SET slot_id = NULL, before = NULL, by_hand = FALSE WHERE user_id = $1").bind(uid).execute(&mut *tx).await?;
        }
    }
    tx.commit().await?;
    if let Some(s) = shown {
        st.hub.set_presence(uid, &s);
        crate::users::broadcast_user_update(st, uid).await;
    }
    Ok(())
}

/// Toutes les minutes : seulement les comptes dont la plage change. Le calcul se fait ici, à partir des plages.
pub async fn tick(st: &AppState) {
    let ids: Vec<i64> = sqlx::query_scalar("SELECT c.user_id FROM user_clock c WHERE c.slot_id IS NOT NULL OR EXISTS(SELECT 1 FROM status_slots s WHERE s.user_id = c.user_id)").fetch_all(&st.db).await.unwrap_or_default();
    for id in ids {
        if let Err(e) = apply(st, id).await {
            tracing::warn!("statut programmé : {}", e.message);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn plages() {
        let s = |days, start_min, end_min| Slot { id: 1, label: String::new(), emoji: String::new(), status: "dnd".into(), days, start_min, end_min };
        // Le 4 janvier 2027 est un lundi.
        let at = |d, h, m| chrono::NaiveDate::from_ymd_opt(2027, 1, d).unwrap().and_hms_opt(h, m, 0).unwrap();
        let work = s(0b0011111, 540, 1020);
        assert!(work.covers(at(4, 9, 0)) && !work.covers(at(4, 17, 0)) && !work.covers(at(9, 10, 0)));
        // Nuit du dimanche au lundi, seulement le dimanche.
        let night = s(1 << 6, 1410, 420);
        assert!(night.covers(at(10, 23, 45)) && night.covers(at(11, 6, 59)) && !night.covers(at(11, 23, 45)) && !night.covers(at(10, 6, 0)));
    }
}
