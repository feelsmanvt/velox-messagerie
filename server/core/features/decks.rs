//! Salons de révision : des paquets de cartes (question, réponse) partagés par le salon. Chaque
//! personne a sa propre progression, visible d'elle seule : une carte ratée revient vite, une carte
//! sue revient de plus en plus tard.

use axum::{
    extract::{Path, State},
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging::{self, ChannelCtx},
    notifications::event,
    servers::{self, perm},
    state::AppState,
};

const MAX_DECKS: i64 = 100;
const MAX_CARDS: usize = 500;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/channels/{cid}/decks", get(list).post(create))
        .route("/decks/{id}", get(read).put(save).delete(remove))
        .route("/deck-cards/{id}/review", post(review))
}

pub(super) async fn cards_ctx(st: &AppState, uid: i64, cid: i64) -> ApiResult<(ChannelCtx, i64)> {
    let ctx = messaging::channel_ctx(st, uid, cid).await?;
    match ctx.server_id {
        Some(sid) if ctx.kind == "cards" => Ok((ctx, sid)),
        _ => Err(AppError::not_found("Salon de révision introuvable")),
    }
}

async fn changed(st: &AppState, sid: i64, cid: i64) {
    if let Ok(ids) = servers::channel_audience(st, sid, Some(cid)).await {
        st.hub.send_users(&ids, &event("DECKS_UPDATE", json!({ "channel_id": cid })));
    }
}

async fn list(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>) -> ApiResult<Json<Value>> {
    let (ctx, _) = cards_ctx(&st, u.id, cid).await?;
    // « Su » : la carte revient dans trois jours ou plus.
    let decks: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'cards', x.n, 'due', x.due, 'known', x.known, 'edit', d.author_id = $2 OR $3) ORDER BY d.id), '[]')
         FROM card_decks d, LATERAL (SELECT count(*) AS n, count(*) FILTER (WHERE p.due IS NULL OR p.due <= now()) AS due, count(*) FILTER (WHERE p.days >= 3) AS known
            FROM deck_cards c LEFT JOIN card_progress p ON p.card_id = c.id AND p.user_id = $2 WHERE c.deck_id = d.id) x
         WHERE d.channel_id = $1",
    )
    .bind(cid)
    .bind(u.id)
    .bind(ctx.can(perm::MANAGE_MESSAGES))
    .fetch_one(&st.db)
    .await?;
    Ok(Json(json!({ "decks": decks, "create": ctx.can(perm::SEND_MESSAGES) })))
}

#[derive(Deserialize)]
struct CardReq {
    id: Option<i64>,
    front: String,
    back: String,
}

#[derive(Deserialize)]
struct DeckReq {
    name: String,
    cards: Vec<CardReq>,
}

impl DeckReq {
    fn check(&mut self) -> ApiResult<()> {
        let clean = |s: &str| s.trim().chars().filter(|c| !c.is_control() || *c == '\n').collect::<String>();
        self.name = clean(&self.name).replace('\n', " ");
        if self.name.is_empty() || self.name.chars().count() > 80 {
            return Err(AppError::bad_request("Nom du paquet : 1 à 80 caractères"));
        }
        for c in &mut self.cards {
            c.front = clean(&c.front);
            c.back = clean(&c.back);
            if c.front.is_empty() || c.back.is_empty() || c.front.chars().count() > 500 || c.back.chars().count() > 1000 {
                return Err(AppError::bad_request("Chaque carte a une question (500 caractères au maximum) et une réponse (1 000 au maximum)"));
            }
        }
        if self.cards.is_empty() || self.cards.len() > MAX_CARDS {
            return Err(AppError::bad_request("De 1 à 500 cartes par paquet"));
        }
        Ok(())
    }
}

async fn create(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>, Json(mut r): Json<DeckReq>) -> ApiResult<Json<Value>> {
    let (ctx, sid) = cards_ctx(&st, u.id, cid).await?;
    if !ctx.can(perm::SEND_MESSAGES) {
        return Err(AppError::forbidden("Vous ne pouvez pas ajouter de paquet ici"));
    }
    messaging::server_write_guard(&st, sid, u.id).await?;
    st.actions.check(&st.db, u.id, "deck_edit")?;
    r.check()?;
    let mut tx = st.db.begin().await?;
    sqlx::query("SELECT 1 FROM channels WHERE id = $1 FOR UPDATE").bind(cid).execute(&mut *tx).await?;
    let id: i64 = sqlx::query_scalar("INSERT INTO card_decks (channel_id, author_id, name) SELECT $1, $2, $3 WHERE (SELECT count(*) FROM card_decks WHERE channel_id = $1) < $4 RETURNING id")
        .bind(cid)
        .bind(u.id)
        .bind(&r.name)
        .bind(MAX_DECKS)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::bad_request("100 paquets au maximum par salon"))?;
    put_cards(&mut tx, id, &r.cards).await?;
    tx.commit().await?;
    changed(&st, sid, cid).await;
    Ok(Json(json!({ "id": id })))
}

/// Les cartes gardées conservent leur numéro, donc la progression de chacun.
async fn put_cards(tx: &mut sqlx::Transaction<'_, sqlx::Postgres>, deck: i64, cards: &[CardReq]) -> ApiResult<()> {
    let keep: Vec<i64> = cards.iter().filter_map(|c| c.id).collect();
    sqlx::query("DELETE FROM deck_cards WHERE deck_id = $1 AND id <> ALL($2)").bind(deck).bind(&keep).execute(&mut **tx).await?;
    for (i, c) in cards.iter().enumerate() {
        let done = match c.id {
            Some(id) => sqlx::query("UPDATE deck_cards SET front = $3, back = $4, position = $5 WHERE id = $1 AND deck_id = $2").bind(id).bind(deck).bind(&c.front).bind(&c.back).bind(i as i32).execute(&mut **tx).await?.rows_affected(),
            None => 0,
        };
        if done == 0 {
            sqlx::query("INSERT INTO deck_cards (deck_id, front, back, position) VALUES ($1,$2,$3,$4)").bind(deck).bind(&c.front).bind(&c.back).bind(i as i32).execute(&mut **tx).await?;
        }
    }
    Ok(())
}

struct Deck {
    cid: i64,
    sid: i64,
    edit: bool,
}

async fn deck(st: &AppState, uid: i64, id: i64) -> ApiResult<Deck> {
    let gone = || AppError::not_found("Paquet introuvable");
    let (cid, author): (i64, Option<i64>) = sqlx::query_as("SELECT channel_id, author_id FROM card_decks WHERE id = $1").bind(id).fetch_optional(&st.db).await?.ok_or_else(gone)?;
    let (ctx, sid) = cards_ctx(st, uid, cid).await.map_err(|_| gone())?;
    Ok(Deck { cid, sid, edit: (author == Some(uid) && ctx.can(perm::SEND_MESSAGES)) || ctx.can(perm::MANAGE_MESSAGES) })
}

/// Toutes les cartes, avec ce qui est à revoir pour moi et les délais proposés.
async fn read(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let d = deck(&st, u.id, id).await?;
    let name: String = sqlx::query_scalar("SELECT name FROM card_decks WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    let rows: Vec<(i64, String, String, Option<f64>, Option<DateTime<Utc>>)> =
        sqlx::query_as("SELECT c.id, c.front, c.back, p.days, p.due FROM deck_cards c LEFT JOIN card_progress p ON p.card_id = c.id AND p.user_id = $2 WHERE c.deck_id = $1 ORDER BY c.position, c.id")
            .bind(id)
            .bind(u.id)
            .fetch_all(&st.db)
            .await?;
    let now = Utc::now();
    let cards: Vec<Value> = rows
        .into_iter()
        .map(|(id, front, back, days, due)| {
            card_json(id, front, back, days, due.is_none_or(|d| d <= now))
        })
        .collect();
    Ok(Json(json!({ "id": id, "name": name, "edit": d.edit, "cards": cards })))
}

pub(super) fn card_json(id: i64, front: String, back: String, days: Option<f64>, due: bool) -> Value {
    let next: Vec<f64> = (0..4).map(|g| next_days(days.unwrap_or(0.0), g)).collect();
    json!({ "id": id, "front": front, "back": back, "due": due, "next": next })
}

/// Délai avant de revoir la carte, en jours. Raté : une minute.
fn next_days(days: f64, grade: usize) -> f64 {
    let d = match grade {
        0 => return 1.0 / 1440.0,
        1 => (days * 1.2).max(1.0),
        2 => (days * 2.5).max(3.0),
        _ => (days * 3.5).max(7.0),
    };
    d.round().min(365.0)
}

async fn save(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(mut r): Json<DeckReq>) -> ApiResult<Json<Value>> {
    let d = deck(&st, u.id, id).await?;
    if !d.edit {
        return Err(AppError::forbidden("Seule la personne qui a créé ce paquet peut le modifier"));
    }
    messaging::server_write_guard(&st, d.sid, u.id).await?;
    st.actions.check(&st.db, u.id, "deck_edit")?;
    r.check()?;
    let mut tx = st.db.begin().await?;
    sqlx::query("UPDATE card_decks SET name = $2 WHERE id = $1").bind(id).bind(&r.name).execute(&mut *tx).await?;
    put_cards(&mut tx, id, &r.cards).await?;
    tx.commit().await?;
    changed(&st, d.sid, d.cid).await;
    Ok(Json(json!({ "ok": true })))
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let d = deck(&st, u.id, id).await?;
    if !d.edit {
        return Err(AppError::forbidden("Seule la personne qui a créé ce paquet peut le supprimer"));
    }
    sqlx::query("DELETE FROM card_decks WHERE id = $1").bind(id).execute(&st.db).await?;
    changed(&st, d.sid, d.cid).await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct Review {
    /// 0 raté, 1 difficile, 2 bien, 3 facile.
    grade: usize,
}

async fn review(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Review>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "card_review")?;
    let did: i64 = sqlx::query_scalar("SELECT deck_id FROM deck_cards WHERE id = $1").bind(id).fetch_optional(&st.db).await?.ok_or_else(|| AppError::not_found("Carte introuvable"))?;
    deck(&st, u.id, did).await?;
    let prev: Option<(f64, DateTime<Utc>)> = sqlx::query_as("SELECT days, due FROM card_progress WHERE user_id = $1 AND card_id = $2").bind(u.id).bind(id).fetch_optional(&st.db).await?;
    // Une carte vue en avance (« Parcourir ») ne repousse pas son délai : cela n'apprend rien.
    if prev.as_ref().is_some_and(|p| p.1 > Utc::now()) && r.grade > 0 {
        return Ok(Json(json!({ "days": prev.map(|p| p.0) })));
    }
    let days = next_days(prev.map_or(0.0, |p| p.0), r.grade);
    let kept = if r.grade == 0 { 0.0 } else { days };
    sqlx::query("INSERT INTO card_progress (user_id, card_id, days, due, reviewed_on) SELECT $1,$2,$3, now() + make_interval(secs => $4), CASE WHEN $3 > 0 THEN velox_local_now(timezone)::date END FROM users WHERE id = $1
                 ON CONFLICT (user_id, card_id) DO UPDATE SET days = EXCLUDED.days, due = EXCLUDED.due, reviewed_on = coalesce(EXCLUDED.reviewed_on, card_progress.reviewed_on)")
        .bind(u.id)
        .bind(id)
        .bind(kept)
        .bind(days * 86400.0)
        .execute(&st.db)
        .await?;
    crate::social::quests::hit(&st, u.id, "cards", &format!("{id}-{}", Utc::now().date_naive())).await;
    Ok(Json(json!({ "days": days })))
}

#[cfg(test)]
mod tests {
    use super::next_days;
    #[test]
    fn delais() {
        assert_eq!([1, 2, 3].map(|g| next_days(0.0, g)), [1.0, 3.0, 7.0]);
        assert_eq!(next_days(3.0, 2), 8.0);
        assert!(next_days(30.0, 0) < 0.01);
        assert_eq!(next_days(300.0, 3), 365.0);
    }
}
