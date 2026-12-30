//! Salon saisonnier : ouvert entre deux dates, puis caché aux membres sans perdre ses messages.
//! Les personnes qui gèrent les salons ou le serveur le voient toujours (voir `channel_perms`).

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use super::{audit, broadcast_server, perm, require_channel_perm};
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    notifications::event,
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/servers/{id}/channels/{cid}/season", get(read).put(save).delete(clear))
}

/// Salon où annoncer les ouvertures : le premier salon d'annonces que tout le monde voit.
async fn news(st: &AppState, server_id: i64, except: i64) -> ApiResult<Option<(i64, String)>> {
    Ok(sqlx::query_as(
        "SELECT c.id, c.name FROM channels c JOIN servers s ON s.id = c.server_id
          WHERE c.server_id = $1 AND c.id <> $2 AND c.kind = 'announcement' AND c.id IS DISTINCT FROM s.allies_channel_id AND channel_is_public(c.id) ORDER BY c.position, c.id LIMIT 1",
    )
    .bind(server_id)
    .bind(except)
    .fetch_optional(&st.db)
    .await?)
}

async fn read(State(st): State<AppState>, u: AuthUser, Path((id, cid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    require_channel_perm(&st, id, cid, u.id, perm::MANAGE_CHANNELS).await?;
    let season: Option<Value> = sqlx::query_scalar("SELECT to_jsonb(s) FROM channel_seasons s WHERE channel_id = $1").bind(cid).fetch_optional(&st.db).await?;
    Ok(Json(json!({"season": season, "news": news(&st, id, cid).await?.map(|n| n.1)})))
}

#[derive(Deserialize)]
struct SeasonReq {
    opens_at: DateTime<Utc>,
    closes_at: DateTime<Utc>,
    #[serde(default)]
    yearly: bool,
    #[serde(default)]
    announce: bool,
}

/// Saison annuelle terminée : reportée aux mêmes dates, à la même heure de Paris, l'année suivante.
const NEXT_YEAR: &str = "UPDATE channel_seasons SET
    opens_at = ((opens_at AT TIME ZONE 'Europe/Paris') + interval '1 year') AT TIME ZONE 'Europe/Paris',
    closes_at = ((closes_at AT TIME ZONE 'Europe/Paris') + interval '1 year') AT TIME ZONE 'Europe/Paris'
  WHERE yearly AND closes_at <= now()";

async fn save(State(st): State<AppState>, u: AuthUser, Path((id, cid)): Path<(i64, i64)>, Json(r): Json<SeasonReq>) -> ApiResult<Json<Value>> {
    require_channel_perm(&st, id, cid, u.id, perm::MANAGE_CHANNELS).await?;
    let ok: bool = sqlx::query_scalar(
        "SELECT c.kind IN ('text', 'announcement', 'voice', 'stage', 'project', 'sheet', 'cards') AND c.parent_channel_id IS NULL AND NOT c.is_ticket AND c.temp_owner IS NULL AND NOT c.temp_creator
            AND s.welcome_channel_id IS DISTINCT FROM c.id FROM channels c JOIN servers s ON s.id = c.server_id WHERE c.id = $1",
    )
    .bind(cid)
    .fetch_one(&st.db)
    .await?;
    if !ok {
        return Err(AppError::bad_request("Ce salon ne peut pas être saisonnier"));
    }
    let now = Utc::now();
    if r.closes_at <= r.opens_at {
        return Err(AppError::bad_request("La fermeture doit venir après l'ouverture"));
    }
    if r.yearly && r.closes_at - r.opens_at >= Duration::days(365) {
        return Err(AppError::bad_request("Une saison qui revient chaque année doit durer moins d'un an"));
    }
    if (!r.yearly && r.closes_at <= now) || r.closes_at < now - Duration::days(366) || r.closes_at > now + Duration::days(1100) {
        return Err(AppError::bad_request("Choisissez des dates à venir"));
    }
    // L'annonce part au nom du serveur : il faut pouvoir écrire dans ce salon d'annonces.
    if r.announce {
        let ch = news(&st, id, cid).await?.ok_or_else(|| AppError::bad_request("Ce serveur n'a pas de salon d'annonces visible par tous"))?;
        if messaging::announce_channel(&st, id, Some(ch.0), u.id).await.is_none() {
            return Err(AppError::forbidden("Vous ne pouvez pas écrire dans le salon d'annonces"));
        }
    }
    sqlx::query(
        "INSERT INTO channel_seasons (channel_id, opens_at, closes_at, yearly, announce) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (channel_id) DO UPDATE SET opens_at = $2, closes_at = $3, yearly = $4, announce = $5",
    )
    .bind(cid)
    .bind(r.opens_at)
    .bind(r.closes_at)
    .bind(r.yearly)
    .bind(r.announce)
    .execute(&st.db)
    .await?;
    sqlx::query(&format!("{NEXT_YEAR} AND channel_id = $1")).bind(cid).execute(&st.db).await?;
    sqlx::query("UPDATE channels c SET season_closed = NOT (now() >= s.opens_at AND now() < s.closes_at) FROM channel_seasons s WHERE s.channel_id = c.id AND c.id = $1").bind(cid).execute(&st.db).await?;
    audit(&st, id, u.id, "channel_season", "channel", Some(cid), json!({"opens_at": r.opens_at, "closes_at": r.closes_at, "yearly": r.yearly})).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(json!({"ok": true})))
}

async fn clear(State(st): State<AppState>, u: AuthUser, Path((id, cid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    require_channel_perm(&st, id, cid, u.id, perm::MANAGE_CHANNELS).await?;
    sqlx::query("DELETE FROM channel_seasons WHERE channel_id = $1").bind(cid).execute(&st.db).await?;
    sqlx::query("UPDATE channels SET season_closed = FALSE WHERE id = $1").bind(cid).execute(&st.db).await?;
    audit(&st, id, u.id, "channel_season", "channel", Some(cid), json!({"removed": true})).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(json!({"ok": true})))
}

/// Toutes les minutes : ouvre et ferme les salons dont c'est la date.
pub async fn tick(st: &AppState) {
    if let Err(e) = run(st).await {
        tracing::warn!("salons saisonniers : {e:?}");
    }
}

async fn run(st: &AppState) -> ApiResult<()> {
    sqlx::query(NEXT_YEAR).execute(&st.db).await?;
    let changed: Vec<(i64, i64, bool, bool, String)> = sqlx::query_as(
        "UPDATE channels c SET season_closed = NOT c.season_closed FROM channel_seasons s
          WHERE s.channel_id = c.id AND c.season_closed = (now() >= s.opens_at AND now() < s.closes_at)
          RETURNING c.id, c.server_id, NOT c.season_closed, s.announce, to_char(s.closes_at AT TIME ZONE 'Europe/Paris', 'FMDD/MM')",
    )
    .fetch_all(&st.db)
    .await?;
    for (cid, sid, open, announce, until) in changed {
        broadcast_server(st, sid, event("SERVER_UPDATE", json!({"server_id": sid}))).await;
        if open && announce {
            if let Some((news, _)) = news(st, sid, cid).await? {
                let _ = messaging::post_system_message(st, news, &format!("Le salon <#{cid}> est ouvert jusqu'au {}.", day(&until)), vec![]).await;
            }
        }
    }
    Ok(())
}

/// « 02/01 » → « 2 janvier », « 1/12 » → « 1er décembre »
fn day(d: &str) -> String {
    const MONTHS: [&str; 12] = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
    let (a, b) = d.split_once('/').unwrap_or((d, ""));
    let month = b.parse::<usize>().ok().and_then(|m| MONTHS.get(m.wrapping_sub(1))).copied().unwrap_or("");
    let n = a.trim_start_matches('0');
    format!("{n}{} {month}", if n == "1" { "er" } else { "" })
}

#[cfg(test)]
mod tests {
    #[test]
    fn days() {
        assert_eq!(super::day("2/01"), "2 janvier");
        assert_eq!(super::day("01/12"), "1er décembre");
    }
}
