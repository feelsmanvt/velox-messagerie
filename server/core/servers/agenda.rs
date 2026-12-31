//! Agenda à suivre : une adresse secrète et personnelle, à ajouter dans l'agenda de son téléphone.
//! Elle ne donne que les événements d'un serveur, et s'arrête dès que la personne n'en est plus membre.

use axum::{
    extract::{Path, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, Duration, Utc};
use rand::{distributions::Alphanumeric, Rng};
use serde::Deserialize;
use serde_json::{json, Value};

use super::member_perms;
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/servers/{id}/agenda", get(show).post(renew).patch(change))
}

/// Hors de `/api` : une adresse courte, lue par les agendas (Google, Apple, Outlook…).
pub fn page_routes() -> Router<AppState> {
    Router::new().route("/agenda/{file}", get(feed))
}

fn token() -> String {
    rand::thread_rng().sample_iter(&Alphanumeric).take(40).map(char::from).collect()
}

async fn view(st: &AppState, id: i64, uid: i64) -> ApiResult<Json<Value>> {
    member_perms(st, id, uid).await?.ok_or_else(|| AppError::forbidden("Non membre"))?;
    let (tok, mine): (String, bool) =
        sqlx::query_as("INSERT INTO calendar_feeds (token, server_id, user_id) VALUES ($1,$2,$3) ON CONFLICT (server_id, user_id) DO UPDATE SET server_id = EXCLUDED.server_id RETURNING token, mine_only")
            .bind(token())
            .bind(id)
            .bind(uid)
            .fetch_one(&st.db)
            .await?;
    Ok(Json(json!({"url": format!("{}/agenda/{tok}.ics", st.cfg.public_url.trim_end_matches('/')), "mine_only": mine})))
}

async fn show(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    view(&st, id, u.id).await
}

/// Nouvelle adresse : l'ancienne ne marche plus.
async fn renew(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    sqlx::query("UPDATE calendar_feeds SET token = $3 WHERE server_id = $1 AND user_id = $2").bind(id).bind(u.id).bind(token()).execute(&st.db).await?;
    view(&st, id, u.id).await
}

#[derive(Deserialize)]
struct Change {
    mine_only: bool,
}

async fn change(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Change>) -> ApiResult<Json<Value>> {
    sqlx::query("UPDATE calendar_feeds SET mine_only = $3 WHERE server_id = $1 AND user_id = $2").bind(id).bind(u.id).bind(r.mine_only).execute(&st.db).await?;
    view(&st, id, u.id).await
}

/// Texte iCalendar (RFC 5545) : caractères réservés échappés.
fn text(s: &str) -> String {
    s.replace('\\', "\\\\").replace(';', "\\;").replace(',', "\\,").replace("\r\n", "\\n").replace(['\n', '\r'], "\\n")
}

/// Lignes de 75 octets au plus, sans couper un caractère.
fn line(out: &mut String, s: &str) {
    let mut n = 0;
    for c in s.chars().filter(|c| !c.is_control()) {
        if n + c.len_utf8() > 74 {
            out.push_str("\r\n ");
            n = 1;
        }
        out.push(c);
        n += c.len_utf8();
    }
    out.push_str("\r\n");
}

type Row = (i64, String, String, String, DateTime<Utc>, Option<DateTime<Utc>>, Option<String>);

async fn feed(State(st): State<AppState>, Path(file): Path<String>) -> Response {
    let gone = || (StatusCode::NOT_FOUND, [(header::CACHE_CONTROL, "no-store")], "Agenda introuvable").into_response();
    let Some(tok) = file.strip_suffix(".ics").filter(|t| t.len() == 40 && t.bytes().all(|b| b.is_ascii_alphanumeric())) else { return gone() };
    let found: Option<(i64, i64, bool, String)> = sqlx::query_as(
        "SELECT f.server_id, f.user_id, f.mine_only, s.name FROM calendar_feeds f JOIN servers s ON s.id = f.server_id
           JOIN server_members m ON m.server_id = f.server_id AND m.user_id = f.user_id JOIN users u ON u.id = f.user_id WHERE f.token = $1",
    )
    .bind(tok)
    .fetch_optional(&st.db)
    .await
    .unwrap_or_default();
    let Some((sid, uid, mine, name)) = found else { return gone() };
    if st.actions.check(&st.db, uid, "agenda_read").is_err() {
        return (StatusCode::TOO_MANY_REQUESTS, "Réessayez plus tard").into_response();
    }
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT e.id, e.title, e.description, e.location, e.starts_at, e.ends_at,
                (SELECT c.name FROM channels c WHERE c.id = e.channel_id AND channel_perms($1, c.id, $2) & 1 <> 0)
           FROM events e WHERE e.server_id = $1 AND e.starts_at > now() - interval '60 days'
            AND (NOT $3 OR EXISTS(SELECT 1 FROM event_interests i WHERE i.event_id = e.id AND i.user_id = $2)) ORDER BY e.starts_at LIMIT 500",
    )
    .bind(sid)
    .bind(uid)
    .bind(mine)
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    let host = st.cfg.public_url.split("://").nth(1).unwrap_or("velox").split(['/', ':']).next().unwrap_or("velox").to_string();
    (
        [(header::CONTENT_TYPE, "text/calendar; charset=utf-8"), (header::CACHE_CONTROL, "private, max-age=900"), (header::X_CONTENT_TYPE_OPTIONS, "nosniff")],
        calendar(&name, &host, rows),
    )
        .into_response()
}

fn calendar(name: &str, host: &str, rows: Vec<Row>) -> String {
    let at = |d: DateTime<Utc>| d.format("%Y%m%dT%H%M%SZ").to_string();
    let mut o = String::new();
    for l in ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Zouplin//Agenda//FR", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H"] {
        line(&mut o, l);
    }
    line(&mut o, &format!("X-WR-CALNAME:{}", text(name)));
    for (id, title, desc, place, start, end, chan) in rows {
        line(&mut o, "BEGIN:VEVENT");
        line(&mut o, &format!("UID:event-{id}@{host}"));
        line(&mut o, &format!("DTSTAMP:{}", at(Utc::now())));
        line(&mut o, &format!("DTSTART:{}", at(start)));
        line(&mut o, &format!("DTEND:{}", at(end.filter(|e| *e > start).unwrap_or(start + Duration::hours(1)))));
        line(&mut o, &format!("SUMMARY:{}", text(&title)));
        if !desc.is_empty() {
            line(&mut o, &format!("DESCRIPTION:{}", text(&desc)));
        }
        let place = if place.is_empty() { chan.map(|c| format!("Zouplin, {name}, {c}")).unwrap_or_default() } else { place };
        if !place.is_empty() {
            line(&mut o, &format!("LOCATION:{}", text(&place)));
        }
        line(&mut o, "END:VEVENT");
    }
    line(&mut o, "END:VCALENDAR");
    o
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agenda_sans_injection_ni_ligne_trop_longue() {
        let now = Utc::now();
        let s = calendar("Club; photo", "x.test", vec![(1, "Sortie, lac\r\nATTACH:http://mal.test".into(), "é".repeat(200), String::new(), now, None, None)]);
        assert!(s.lines().all(|l| l.len() <= 75), "ligne trop longue");
        assert!(!s.lines().any(|l| l.starts_with("ATTACH")));
        assert!(s.contains("SUMMARY:Sortie\\, lac\\nATTACH"));
        assert!(s.contains("X-WR-CALNAME:Club\\; photo"));
    }
}
