//! Quêtes de la semaine : trois défis, les mêmes pour tout le monde, renouvelés chaque lundi (heure de
//! Paris). Elles ne donnent que de l'XP et ne comptent jamais le nombre de messages.

use axum::{extract::State, routing::get, Json, Router};
use chrono::{Datelike, Duration, NaiveDate, TimeZone, Utc};
use serde_json::{json, Value};

use crate::{auth::AuthUser, error::ApiResult, notifications::notify, state::AppState, users};

struct Quest {
    code: &'static str,
    icon: &'static str,
    title: &'static str,
    /// Unité affichée (« 4 jours sur 5 »).
    unit: &'static str,
    goal: i64,
    xp: i64,
}

const fn q(code: &'static str, icon: &'static str, title: &'static str, unit: &'static str, goal: i64, xp: i64) -> Quest {
    Quest { code, icon, title, unit, goal, xp }
}

/// Trois par semaine, dans l'ordre : le tour complet dure trois semaines.
const POOL: [Quest; 9] = [
    q("flame", "flame", "Garder une flamme 5 jours", "jours", 5, 150),
    q("game", "game", "Finir une partie avec quelqu'un", "partie", 1, 150),
    q("event", "calendar", "Participer à un événement", "événement", 1, 200),
    q("cards", "book", "Réviser 20 cartes", "cartes", 20, 100),
    q("players", "users", "Rejoindre des joueurs", "partie", 1, 150),
    q("poll", "chart", "Voter à 3 sondages", "sondages", 3, 100),
    q("quiz", "help", "Finir un quiz à plusieurs", "quiz", 1, 150),
    q("story", "image", "Publier une story", "story", 1, 100),
    q("task", "checklist", "Terminer 2 tâches d'un projet", "tâches", 2, 150),
];

pub fn routes() -> Router<AppState> {
    Router::new().route("/me/quests", get(list))
}

/// Lundi de la semaine en cours, heure de Paris.
fn week() -> NaiveDate {
    let d = Utc::now().with_timezone(&chrono_tz::Europe::Paris).date_naive();
    d - Duration::days(d.weekday().num_days_from_monday() as i64)
}

fn of_week(w: NaiveDate) -> [&'static Quest; 3] {
    let turn = (w.num_days_from_ce() / 7) as usize % 3;
    [&POOL[turn * 3], &POOL[turn * 3 + 1], &POOL[turn * 3 + 2]]
}

async fn list(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let w = week();
    let counts: Vec<(String, i64)> = sqlx::query_as("SELECT quest, count(*) FROM quest_hits WHERE user_id = $1 AND week = $2 GROUP BY quest").bind(u.id).bind(w).fetch_all(&st.db).await?;
    let items: Vec<Value> = of_week(w)
        .iter()
        .map(|q| {
            let n = counts.iter().find(|c| c.0 == q.code).map_or(0, |c| c.1).min(q.goal);
            json!({ "code": q.code, "icon": q.icon, "title": q.title, "unit": q.unit, "goal": q.goal, "xp": q.xp, "count": n, "done": n >= q.goal })
        })
        .collect();
    let next = chrono_tz::Europe::Paris.from_local_datetime(&(w + Duration::days(7)).and_hms_opt(0, 0, 0).unwrap_or_default()).earliest().map(|d| d.with_timezone(&Utc));
    Ok(Json(json!({ "items": items, "next": next })))
}

/// Avance une quête. `key` : ce qui a compté (un jour, un sondage, une partie), jamais compté deux fois.
/// Sans effet si la quête n'est pas dans la semaine ou est déjà finie.
pub async fn hit(st: &AppState, uid: i64, code: &str, key: &str) {
    let w = week();
    let Some(q) = of_week(w).into_iter().find(|q| q.code == code) else { return };
    if let Err(e) = add(st, uid, w, q, key).await {
        tracing::warn!("quête {code} de {uid} : {e:?}");
    }
}

async fn add(st: &AppState, uid: i64, w: NaiveDate, q: &Quest, key: &str) -> ApiResult<()> {
    let new = sqlx::query(
        "INSERT INTO quest_hits (user_id, week, quest, key) SELECT $1,$2,$3,$4
         WHERE NOT EXISTS(SELECT 1 FROM quest_done WHERE user_id = $1 AND week = $2 AND quest = $3) AND EXISTS(SELECT 1 FROM users WHERE id = $1 AND NOT is_bot) ON CONFLICT DO NOTHING",
    )
    .bind(uid)
    .bind(w)
    .bind(q.code)
    .bind(key.chars().take(80).collect::<String>())
    .execute(&st.db)
    .await?;
    if new.rows_affected() == 0 {
        return Ok(());
    }
    // La récompense n'est donnée qu'une fois, même si deux actions finissent la quête en même temps.
    let done = sqlx::query("INSERT INTO quest_done (user_id, week, quest) SELECT $1,$2,$3 WHERE (SELECT count(*) FROM quest_hits WHERE user_id = $1 AND week = $2 AND quest = $3) >= $4 ON CONFLICT DO NOTHING")
        .bind(uid)
        .bind(w)
        .bind(q.code)
        .bind(q.goal)
        .execute(&st.db)
        .await?;
    if done.rows_affected() == 1 {
        users::add_xp(st, uid, q.xp).await;
        notify(st, uid, "quest", json!({ "title": q.title, "xp": q.xp })).await;
        crate::servers::duels::quest_done(st, uid, &format!("{w}:{}", q.code)).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trois_quetes_par_semaine_sans_repetition() {
        let w = NaiveDate::from_ymd_opt(2026, 12, 21).unwrap();
        let mut seen = std::collections::HashSet::new();
        for i in 0..3 {
            for q in of_week(w + Duration::days(7 * i)) {
                assert!(seen.insert(q.code), "{} revient trop tôt", q.code);
            }
        }
        assert_eq!(seen.len(), 9);
    }
}
