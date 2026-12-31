//! « Mon lapin » : la tenue enregistrée et les accessoires que chacun possède, les autocollants
//! personnels et les saisons. Les dessins sont dans l'interface (apps/web/src/components/Hare.tsx).

use axum::{
    extract::{Path, State},
    routing::{delete, get},
    Json, Router,
};
use chrono::{Datelike, NaiveDate, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    features,
    state::AppState,
};

/// Accessoires libres, par emplacement.
const FREE: [(&str, &[&str]); 4] = [
    ("eyes", &["rondes", "soleil", "carrees", "pirate"]),
    ("head", &["casquette", "bonnet", "casque", "fleur", "chapeau", "chef"]),
    ("neck", &["noeud", "echarpe", "cravate"]),
    ("face", &["joues", "moustache"]),
];
/// À gagner ou de la collection Zouplin+ (code, emplacement).
const LOCKED: [(&str, &str); 11] = [
    ("coeurs", "eyes"), ("fete", "head"), ("noel", "head"), ("sorcier", "head"), ("paille", "head"), ("couronne", "head"), ("medaille", "neck"),
    ("aureole", "head"), ("astronaute", "head"), ("visiere", "eyes"), ("diademe", "head"),
];
const PLUS: [&str; 4] = ["aureole", "astronaute", "visiere", "diademe"];
const MY_STICKERS: i64 = 30;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/me/hare", get(show).put(save))
        .route("/me/stickers", get(stickers).post(add_sticker))
        .route("/me/stickers/{id}", delete(remove_sticker))
        .route("/me/season", get(season_state).post(claim_season))
}

async fn owned(st: &AppState, uid: i64) -> ApiResult<Vec<String>> {
    let (best, quests, friends): (i32, i64, i64) = sqlx::query_as(
        "SELECT coalesce((SELECT max(f.best) FROM flames f JOIN flame_members m ON m.flame_id = f.id AND m.accepted WHERE m.user_id = $1), 0),
                (SELECT count(*) FROM quest_done WHERE user_id = $1),
                (SELECT count(*) FROM referrals WHERE sponsor_id = $1 AND confirmed)",
    )
    .bind(uid)
    .fetch_one(&st.db)
    .await?;
    let mut out: Vec<String> = sqlx::query_scalar("SELECT code FROM hare_items WHERE user_id = $1").bind(uid).fetch_all(&st.db).await?;
    for (code, ok) in [("medaille", best >= 7), ("couronne", best >= 30), ("coeurs", quests >= 5), ("fete", friends >= 1)] {
        if ok {
            out.push(code.into());
        }
    }
    if features::is_plus(st, uid).await {
        out.extend(PLUS.iter().map(|c| c.to_string()));
    }
    Ok(out)
}

async fn show(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let look: Option<Value> = sqlx::query_scalar("SELECT hare FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await?;
    Ok(Json(json!({ "look": look.unwrap_or(json!({})), "owned": owned(&st, u.id).await? })))
}

#[derive(Deserialize)]
struct Look {
    color: String,
    eyes: Option<String>,
    head: Option<String>,
    neck: Option<String>,
    face: Option<String>,
}

async fn save(State(st): State<AppState>, u: AuthUser, Json(l): Json<Look>) -> ApiResult<Json<Value>> {
    if l.color.len() != 7 || !l.color.starts_with('#') || !l.color[1..].chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(AppError::bad_request("Couleur invalide"));
    }
    let mine = owned(&st, u.id).await?;
    let mut look = json!({ "color": l.color });
    for (slot, code) in [("eyes", l.eyes), ("head", l.head), ("neck", l.neck), ("face", l.face)] {
        let Some(code) = code else { continue };
        let free = FREE.iter().any(|(s, l)| *s == slot && l.contains(&code.as_str()));
        if !free && !LOCKED.contains(&(code.as_str(), slot)) {
            return Err(AppError::bad_request("Accessoire inconnu"));
        }
        if !free && !mine.contains(&code) {
            return Err(AppError::forbidden("Cet accessoire n'est pas encore à vous"));
        }
        look[slot] = json!(code);
    }
    sqlx::query("UPDATE users SET hare = $2 WHERE id = $1").bind(u.id).bind(&look).execute(&st.db).await?;
    Ok(Json(json!({ "look": look, "owned": mine })))
}

// ------------------------------------------------------------------ Mes autocollants

async fn stickers(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let v: Value = sqlx::query_scalar("SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'url', url) ORDER BY id DESC), '[]') FROM emojis WHERE owner_id = $1 AND kind = 'sticker'")
        .bind(u.id)
        .fetch_one(&st.db)
        .await?;
    // Packs animés Zouplin : le lapin pour tous, ceux de saison une fois récupérés.
    let packs: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(p ORDER BY p->>'id' <> 'lievre'), '[]') FROM (
            SELECT jsonb_build_object('id', e.pack, 'stickers', jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name, 'url', e.url) ORDER BY e.id)) p
            FROM emojis e WHERE e.pack = 'lievre' OR EXISTS (SELECT 1 FROM hare_items h WHERE h.user_id = $1 AND h.code = 'saison:' || e.pack)
            GROUP BY e.pack) x",
    )
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(json!({ "mine": v, "max": MY_STICKERS, "packs": packs })))
}

#[derive(Deserialize)]
struct StickerReq {
    name: String,
    url: String,
}

async fn add_sticker(State(st): State<AppState>, u: AuthUser, Json(r): Json<StickerReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "sticker")?;
    let name = super::clean(&r.name, 32);
    if name.is_empty() || !crate::media::is_own(&r.url) || ![".png", ".webp", ".gif"].iter().any(|e| r.url.ends_with(e)) {
        return Err(AppError::bad_request("Autocollant invalide : donnez-lui un nom et une image PNG, WebP ou GIF"));
    }
    // Le compte et l'ajout dans la même requête : deux envois en même temps ne dépassent pas la limite.
    let mut tx = st.db.begin().await?;
    sqlx::query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE").bind(u.id).execute(&mut *tx).await?;
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM emojis WHERE owner_id = $1").bind(u.id).fetch_one(&mut *tx).await?;
    if n >= MY_STICKERS {
        return Err(AppError::bad_request(format!("Vous avez déjà {MY_STICKERS} autocollants : supprimez-en un pour continuer")));
    }
    sqlx::query("INSERT INTO emojis (owner_id, name, url, kind, creator_id) VALUES ($1, $2, $3, 'sticker', $1)").bind(u.id).bind(&name).bind(&r.url).execute(&mut *tx).await?;
    tx.commit().await?;
    stickers(State(st), u).await
}

async fn remove_sticker(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let done = sqlx::query("DELETE FROM emojis WHERE id = $1 AND owner_id = $2").bind(id).bind(u.id).execute(&st.db).await?;
    if done.rows_affected() == 0 {
        return Err(AppError::not_found("Autocollant introuvable"));
    }
    stickers(State(st), u).await
}

/// Autocollant personnel, du lapin, ou de saison récupéré.
pub async fn can_use_sticker(st: &AppState, uid: i64, id: i64) -> bool {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM emojis e WHERE e.id = $1 AND e.kind = 'sticker' AND (e.owner_id = $2 OR e.pack = 'lievre'
            OR EXISTS (SELECT 1 FROM hare_items h WHERE h.user_id = $2 AND h.code = 'saison:' || e.pack)))",
    )
    .bind(id)
    .bind(uid)
    .fetch_one(&st.db)
    .await
    .unwrap_or(false)
}

// ------------------------------------------------------------------ Saisons

/// Saison en cours (code, accessoire offert, dernier jour), heure de Paris.
fn season(d: NaiveDate) -> Option<(&'static str, &'static str, NaiveDate)> {
    let on = |y, m, day| NaiveDate::from_ymd_opt(y, m, day).unwrap_or(d);
    let y = d.year();
    match (d.month(), d.day()) {
        (12, _) => Some(("noel", "noel", on(y + 1, 1, 6))),
        (1, 1..=6) => Some(("noel", "noel", on(y, 1, 6))),
        (10, 15..) | (11, 1..=2) => Some(("halloween", "sorcier", on(y, 11, 2))),
        (6, 21..) | (7 | 8, _) => Some(("ete", "paille", on(y, 8, 31))),
        _ => None,
    }
}

fn now() -> Option<(&'static str, &'static str, NaiveDate)> {
    season(Utc::now().with_timezone(&chrono_tz::Europe::Paris).date_naive())
}

async fn season_state(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let Some((code, item, until)) = now() else { return Ok(Json(json!({ "season": null }))) };
    let (claimed, stickers): (bool, Value) = sqlx::query_as(
        "SELECT EXISTS (SELECT 1 FROM hare_items WHERE user_id = $1 AND code = 'saison:' || $2),
                (SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'url', url) ORDER BY id) FROM emojis WHERE pack = $2)",
    )
    .bind(u.id)
    .bind(code)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(json!({ "season": { "code": code, "item": item, "until": until, "claimed": claimed, "stickers": stickers } })))
}

async fn claim_season(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let (code, item, _) = now().ok_or_else(|| AppError::bad_request("Aucune saison en ce moment"))?;
    sqlx::query("INSERT INTO hare_items (user_id, code) VALUES ($1, 'saison:' || $2), ($1, $3) ON CONFLICT DO NOTHING").bind(u.id).bind(code).bind(item).execute(&st.db).await?;
    season_state(State(st), u).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn saisons() {
        let at = |y, m, d| season(NaiveDate::from_ymd_opt(y, m, d).unwrap()).map(|s| (s.0, s.2.to_string()));
        assert_eq!(at(2026, 12, 27), Some(("noel", "2027-01-06".into())));
        assert_eq!(at(2027, 1, 6), Some(("noel", "2027-01-06".into())));
        assert_eq!(at(2027, 1, 7), None);
        assert_eq!(at(2026, 10, 31), Some(("halloween", "2026-11-02".into())));
        assert_eq!(at(2026, 6, 20), None);
        assert_eq!(at(2026, 8, 31).unwrap().0, "ete");
    }
}
