//! Planning de révision : une date d'examen, et les cartes du salon réparties jusque-là. Visible de la
//! personne seulement, comme sa progression. Recalculé à chaque lecture : un jour manqué se rattrape seul.

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use chrono::{Duration, NaiveDate};
use serde::Deserialize;
use serde_json::{json, Value};

use super::decks;
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/channels/{cid}/exam", get(read).put(save).delete(remove)).route("/channels/{cid}/exam/study", get(study))
}

#[derive(Deserialize)]
struct Plan {
    title: String,
    exam_on: NaiveDate,
    #[serde(default)]
    decks: Vec<i64>,
    #[serde(default)]
    off_days: Vec<NaiveDate>,
}

type Row = (String, NaiveDate, Vec<i64>, Vec<NaiveDate>, NaiveDate);
async fn load(st: &AppState, uid: i64, cid: i64) -> ApiResult<Option<Row>> {
    decks::cards_ctx(st, uid, cid).await?;
    Ok(sqlx::query_as("SELECT e.title, e.exam_on, e.decks, e.off_days, velox_local_now(u.timezone)::date FROM exam_plans e JOIN users u ON u.id = e.user_id WHERE e.user_id = $1 AND e.channel_id = $2").bind(uid).bind(cid).fetch_optional(&st.db).await?)
}

/// Jours pour réviser : d'aujourd'hui à la veille de l'examen, sans les jours choisis.
fn days(today: NaiveDate, exam: NaiveDate, off: &[NaiveDate]) -> Vec<NaiveDate> {
    today.iter_days().take_while(|d| *d < exam).take(400).filter(|d| !off.contains(d)).collect()
}

/// Répartit `load` passages sur `n` jours, les plus chargés d'abord.
fn spread(load: i64, n: i64) -> Vec<i64> {
    (0..n).map(|i| load / n + i64::from(i < load % n)).collect()
}

/// (cartes, sues, passages restants, faites aujourd'hui, disponibles aujourd'hui)
type Load = (i64, i64, i64, i64, i64);
/// Une carte jamais vue demande deux passages (la découvrir, puis la revoir), une carte fragile un seul,
/// et une carte sue un seul si elle revient avant l'examen.
async fn load_of(st: &AppState, uid: i64, cid: i64, p: &Row) -> ApiResult<Load> {
    Ok(sqlx::query_as(
        "SELECT count(*), count(*) FILTER (WHERE p.days >= 3),
            coalesce(sum(CASE WHEN p.card_id IS NULL THEN 2 WHEN p.days < 3 OR p.due < $4 THEN 1 ELSE 0 END), 0)::bigint,
            count(*) FILTER (WHERE p.reviewed_on = $5), count(*) FILTER (WHERE p.due IS NULL OR p.due <= now())
         FROM deck_cards c JOIN card_decks d ON d.id = c.deck_id LEFT JOIN card_progress p ON p.card_id = c.id AND p.user_id = $1
         WHERE d.channel_id = $2 AND ($3 = '{}'::bigint[] OR d.id = ANY($3))",
    )
    .bind(uid)
    .bind(cid)
    .bind(&p.2)
    .bind(p.1)
    .bind(p.4)
    .fetch_one(&st.db)
    .await?)
}

/// Cartes de chaque jour ; la première valeur est ce qui reste à faire aujourd'hui.
fn plan(l: &Load, list: &[NaiveDate], today: NaiveDate) -> Vec<(NaiveDate, i64)> {
    if list.is_empty() {
        return vec![];
    }
    let n = list.len() as i64;
    if list[0] != today {
        return list.iter().copied().zip(spread(l.2, n)).collect();
    }
    // Ce qui est déjà fait aujourd'hui compte dans la part du jour : elle ne regonfle pas après chaque carte.
    let quota = (l.2 + l.3 + n - 1) / n;
    let now = (quota - l.3).max(0).min(l.4);
    let rest = spread((l.2 - now).max(0), (n - 1).max(1));
    std::iter::once((today, now)).chain(list[1..].iter().copied().zip(rest)).collect()
}

async fn read(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>) -> ApiResult<Json<Value>> {
    let Some(p) = load(&st, u.id, cid).await? else { return Ok(Json(Value::Null)) };
    let l = load_of(&st, u.id, cid, &p).await?;
    let list = days(p.4, p.1, &p.3);
    let per = plan(&l, &list, p.4);
    let peak = per.iter().map(|x| x.1).max().unwrap_or(0);
    let left = per.first().filter(|x| x.0 == p.4).map_or(0, |x| x.1);
    let next: Vec<Value> = p.4.iter_days().take_while(|d| *d < p.1).take(8).map(|d| json!({"day": d, "off": p.3.contains(&d), "cards": per.iter().find(|x| x.0 == d).map_or(0, |x| x.1)})).collect();
    Ok(Json(json!({
        "title": p.0, "exam_on": p.1, "decks": p.2, "off_days": p.3, "days_left": (p.1 - p.4).num_days(), "today": left, "done_today": l.3,
        "cards": l.0, "known": l.1, "minutes": if peak == 0 { 0 } else { ((peak + 4) / 5 * 5).max(5) }, "next": next,
    })))
}

async fn save(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>, Json(r): Json<Plan>) -> ApiResult<Json<Value>> {
    decks::cards_ctx(&st, u.id, cid).await?;
    let title = crate::social::clean(&r.title, 80);
    let today = chrono::Utc::now().date_naive();
    if title.is_empty() || r.exam_on <= today || r.exam_on > today + Duration::days(366) || r.off_days.len() > 200 || r.decks.len() > 100 {
        return Err(AppError::bad_request("Donnez un titre et une date dans les 12 prochains mois"));
    }
    st.actions.check(&st.db, u.id, "deck_edit")?;
    let decks: Vec<i64> = sqlx::query_scalar("SELECT id FROM card_decks WHERE channel_id = $1 AND id = ANY($2)").bind(cid).bind(&r.decks).fetch_all(&st.db).await?;
    let mut off: Vec<NaiveDate> = r.off_days.into_iter().filter(|d| *d < r.exam_on).collect();
    off.sort();
    off.dedup();
    sqlx::query("INSERT INTO exam_plans (user_id, channel_id, title, exam_on, decks, off_days) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (user_id, channel_id) DO UPDATE SET title = $3, exam_on = $4, decks = $5, off_days = $6")
        .bind(u.id)
        .bind(cid)
        .bind(title)
        .bind(r.exam_on)
        .bind(decks)
        .bind(off)
        .execute(&st.db)
        .await?;
    read(State(st), u, Path(cid)).await
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>) -> ApiResult<Json<Value>> {
    sqlx::query("DELETE FROM exam_plans WHERE user_id = $1 AND channel_id = $2").bind(u.id).bind(cid).execute(&st.db).await?;
    Ok(Json(Value::Null))
}

/// Les cartes du jour : d'abord celles déjà commencées, puis les nouvelles.
async fn study(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>) -> ApiResult<Json<Value>> {
    let p = load(&st, u.id, cid).await?.ok_or_else(|| AppError::not_found("Aucun examen dans ce salon"))?;
    let l = load_of(&st, u.id, cid, &p).await?;
    let left = plan(&l, &days(p.4, p.1, &p.3), p.4).first().filter(|x| x.0 == p.4).map_or(0, |x| x.1);
    let rows: Vec<(i64, String, String, Option<f64>)> = sqlx::query_as(
        "SELECT c.id, c.front, c.back, p.days FROM deck_cards c JOIN card_decks d ON d.id = c.deck_id LEFT JOIN card_progress p ON p.card_id = c.id AND p.user_id = $1
         WHERE d.channel_id = $2 AND ($3 = '{}'::bigint[] OR d.id = ANY($3)) AND (p.due IS NULL OR p.due <= now()) ORDER BY p.due NULLS LAST, d.id, c.position, c.id LIMIT $4",
    )
    .bind(u.id)
    .bind(cid)
    .bind(&p.2)
    .bind(left)
    .fetch_all(&st.db)
    .await?;
    Ok(Json(json!({ "name": p.0, "cards": rows.into_iter().map(|(id, front, back, days)| decks::card_json(id, front, back, days, true)).collect::<Vec<_>>() })))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn repartition() {
        let d = |n| NaiveDate::from_ymd_opt(2027, 1, n).unwrap();
        let list = days(d(1), d(5), &[d(3)]);
        assert_eq!(list, vec![d(1), d(2), d(4)]);
        // 10 passages sur 3 jours : tout est réparti, rien de perdu.
        let p = plan(&(10, 0, 10, 0, 10), &list, d(1));
        assert_eq!(p.iter().map(|x| x.1).collect::<Vec<_>>(), vec![4, 3, 3]);
        // 4 cartes faites : il ne reste rien aujourd'hui, et le reste ne bouge pas.
        assert_eq!(plan(&(10, 0, 6, 4, 6), &list, d(1)).iter().map(|x| x.1).collect::<Vec<_>>(), vec![0, 3, 3]);
        assert!(plan(&(10, 0, 10, 0, 10), &[], d(1)).is_empty());
        // Aujourd'hui sans révision : la liste commence demain.
        assert_eq!(plan(&(4, 0, 4, 0, 4), &[d(2), d(4)], d(1)), vec![(d(2), 2), (d(4), 2)]);
    }
}
