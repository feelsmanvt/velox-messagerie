//! Comptes rendus de réunion : un réglage du salon vocal, coupé au départ. Pendant l'appel, tout le
//! monde voit un bandeau (les présences sont notées, jamais le son) et peut écrire. À la fin, le compte
//! rendu est ajouté en haut de la note choisie.

use axum::{
    extract::{Path, State},
    routing::{delete, get, post},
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
    users::MINI_USER_SQL,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/channels/{id}/meeting", get(show).post(start).put(settings))
        .route("/meetings/{id}/lines", post(add_line))
        .route("/meetings/{id}/lines/{lid}", delete(remove_line))
        .route("/meetings/{id}/end", post(end))
}

async fn voice_ctx(st: &AppState, uid: i64, id: i64) -> ApiResult<(ChannelCtx, i64)> {
    let ctx = messaging::channel_ctx(st, uid, id).await?;
    match ctx.server_id {
        Some(sid) if ctx.kind == "voice" || ctx.kind == "stage" => Ok((ctx, sid)),
        _ => Err(AppError::not_found("Salon vocal introuvable")),
    }
}

/// Réunion ouverte du salon, telle que la voient les personnes de l'appel.
async fn view(st: &AppState, cid: i64) -> ApiResult<Value> {
    let v: Option<Value> = sqlx::query_scalar(&format!(
        "SELECT jsonb_build_object('id', m.id, 'channel_id', m.channel_id, 'started_at', m.started_at, 'started_by', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = m.started_by),
            'present', (SELECT coalesce(jsonb_agg({MINI_USER_SQL} ORDER BY array_position(m.present, u.id)), '[]') FROM users u WHERE u.id = ANY(m.present)),
            'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'kind', l.kind, 'content', l.content, 'user_id', l.user_id) ORDER BY l.id), '[]') FROM meeting_lines l WHERE l.meeting_id = m.id),
            'note', (SELECT n.name FROM channels c JOIN channels n ON n.id = c.meeting_note_id WHERE c.id = m.channel_id))
         FROM meetings m WHERE m.channel_id = $1 AND m.ended_at IS NULL"
    ))
    .bind(cid)
    .fetch_optional(&st.db)
    .await?;
    Ok(v.unwrap_or(Value::Null))
}

/// Envoyé seulement aux personnes présentes dans l'appel.
async fn tell(st: &AppState, cid: i64) {
    if let Ok(m) = view(st, cid).await {
        st.hub.send_users(&super::room_members(st, cid), &event("MEETING_UPDATE", json!({ "channel_id": cid, "meeting": m })));
    }
}

async fn show(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let (ctx, sid) = voice_ctx(&st, u.id, id).await?;
    let (note, team): (Option<i64>, bool) = sqlx::query_as("SELECT meeting_note_id, meeting_team_only FROM channels WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    let inside = super::current_room(&st, u.id) == Some(id);
    // Le nom de la note n'est donné qu'à une personne qui la voit.
    let sees = match note {
        Some(n) => servers::channel_perms(&st, sid, n, u.id).await? & perm::VIEW_CHANNELS != 0,
        None => false,
    };
    Ok(Json(json!({
        "enabled": note.is_some(), "note_id": note.filter(|_| sees), "team_only": team,
        "can_start": note.is_some() && may_start(&ctx, team),
        "meeting": if inside { view(&st, id).await? } else { Value::Null },
    })))
}

fn may_start(ctx: &ChannelCtx, team: bool) -> bool {
    ctx.can(if team { perm::MANAGE_MESSAGES } else { perm::SEND_MESSAGES })
}

#[derive(Deserialize)]
struct Settings {
    /// Note de destination ; `null` coupe les comptes rendus.
    note_id: Option<i64>,
    #[serde(default)]
    team_only: bool,
}

async fn settings(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Settings>) -> ApiResult<Json<Value>> {
    let (ctx, sid) = voice_ctx(&st, u.id, id).await?;
    if !ctx.can(perm::MANAGE_CHANNELS) {
        return Err(AppError::forbidden("Il faut la permission « Gérer les salons »"));
    }
    if let Some(n) = r.note_id {
        // On ne fait pas écrire Zouplin dans une note que l'on ne pourrait pas modifier soi-même.
        let note = messaging::channel_ctx(&st, u.id, n).await.ok().filter(|c| c.server_id == Some(sid) && c.kind == "note" && (c.can(perm::EDIT_NOTES) || c.can(perm::MANAGE_NOTES)));
        if note.is_none() {
            return Err(AppError::bad_request("Choisissez une note de ce serveur que vous pouvez modifier"));
        }
    }
    sqlx::query("UPDATE channels SET meeting_note_id = $2, meeting_team_only = $3 WHERE id = $1").bind(id).bind(r.note_id).bind(r.team_only).execute(&st.db).await?;
    servers::audit(&st, sid, u.id, "channel_update", "channel", Some(id), json!({ "meetings": r.note_id.is_some() })).await;
    Ok(Json(json!({ "ok": true })))
}

/// Il faut être dans l'appel : les présences et le bandeau n'ont de sens que là.
fn inside(st: &AppState, uid: i64, cid: i64) -> ApiResult<()> {
    if super::current_room(st, uid) == Some(cid) {
        Ok(())
    } else {
        Err(AppError::forbidden("Rejoignez d'abord l'appel"))
    }
}

async fn start(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let (ctx, sid) = voice_ctx(&st, u.id, id).await?;
    messaging::server_write_guard(&st, sid, u.id).await?;
    inside(&st, u.id, id)?;
    let (on, team): (bool, bool) = sqlx::query_as("SELECT meeting_note_id IS NOT NULL, meeting_team_only FROM channels WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    if !on || !may_start(&ctx, team) {
        return Err(AppError::forbidden("Les comptes rendus ne sont pas ouverts ici, ou vous ne pouvez pas en commencer"));
    }
    st.actions.check(&st.db, u.id, "meeting")?;
    let done = sqlx::query("INSERT INTO meetings (channel_id, started_by, present) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING").bind(id).bind(u.id).bind(super::room_members(&st, id)).execute(&st.db).await?;
    if done.rows_affected() == 0 {
        return Err(AppError::conflict("Un compte rendu est déjà en cours"));
    }
    tell(&st, id).await;
    Ok(Json(view(&st, id).await?))
}

/// Une personne rejoint l'appel : sa présence est notée (elle voit le bandeau en arrivant).
pub fn on_join(st: &AppState, cid: i64, uid: i64) {
    let st = st.clone();
    tokio::spawn(async move {
        let done = sqlx::query("UPDATE meetings SET present = CASE WHEN $2 = ANY(present) THEN present ELSE present || $2 END WHERE channel_id = $1 AND ended_at IS NULL").bind(cid).bind(uid).execute(&st.db).await;
        if done.is_ok_and(|r| r.rows_affected() > 0) {
            tell(&st, cid).await;
        }
    });
}

async fn open(st: &AppState, uid: i64, id: i64) -> ApiResult<(ChannelCtx, i64, Option<i64>)> {
    let gone = || AppError::not_found("Ce compte rendu est terminé");
    let (cid, by): (i64, Option<i64>) = sqlx::query_as("SELECT channel_id, started_by FROM meetings WHERE id = $1 AND ended_at IS NULL").bind(id).fetch_optional(&st.db).await?.ok_or_else(gone)?;
    let (ctx, sid) = voice_ctx(st, uid, cid).await.map_err(|_| gone())?;
    messaging::server_write_guard(st, sid, uid).await?;
    inside(st, uid, cid)?;
    Ok((ctx, cid, by))
}

#[derive(Deserialize)]
struct Line {
    kind: String,
    content: String,
}

async fn add_line(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Line>) -> ApiResult<Json<Value>> {
    let (_, cid, _) = open(&st, u.id, id).await?;
    st.actions.check(&st.db, u.id, "meeting_line")?;
    let text = crate::social::clean(&r.content, 500);
    if text.is_empty() || !matches!(r.kind.as_str(), "decision" | "todo" | "note") {
        return Err(AppError::bad_request("Écrivez une ligne"));
    }
    let done = sqlx::query("INSERT INTO meeting_lines (meeting_id, user_id, kind, content) SELECT $1,$2,$3,$4 WHERE (SELECT count(*) FROM meeting_lines WHERE meeting_id = $1) < 200").bind(id).bind(u.id).bind(&r.kind).bind(&text).execute(&st.db).await?;
    if done.rows_affected() == 0 {
        return Err(AppError::bad_request("200 lignes au maximum par compte rendu"));
    }
    tell(&st, cid).await;
    Ok(Json(view(&st, cid).await?))
}

async fn remove_line(State(st): State<AppState>, u: AuthUser, Path((id, lid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    let (ctx, cid, by) = open(&st, u.id, id).await?;
    let any = by == Some(u.id) || ctx.can(perm::MANAGE_MESSAGES);
    let done = sqlx::query("DELETE FROM meeting_lines WHERE id = $1 AND meeting_id = $2 AND ($4 OR user_id = $3)").bind(lid).bind(id).bind(u.id).bind(any).execute(&st.db).await?;
    if done.rows_affected() == 0 {
        return Err(AppError::forbidden("Vous pouvez retirer seulement vos lignes"));
    }
    tell(&st, cid).await;
    Ok(Json(view(&st, cid).await?))
}

async fn end(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let (ctx, cid, by) = open(&st, u.id, id).await?;
    if by != Some(u.id) && !ctx.can(perm::MANAGE_MESSAGES) {
        return Err(AppError::forbidden("Seule la personne qui a commencé ce compte rendu, ou l'équipe, peut le terminer"));
    }
    finish(&st, id).await?;
    tell(&st, cid).await;
    Ok(Json(json!({ "ok": true })))
}

/// Un nom ou une ligne reste une simple ligne de texte dans la note.
fn plain(s: &str) -> String {
    s.chars().flat_map(|c| if matches!(c, '*' | '_' | '`' | '[' | ']' | '#' | '<' | '>' | '|' | '\\') { vec!['\\', c] } else { vec![c] }).collect()
}

fn markdown(at: DateTime<Utc>, end: DateTime<Utc>, room: &str, names: &[String], lines: &[(String, String)]) -> String {
    const MONTHS: [&str; 12] = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
    let (a, b) = (at.with_timezone(&chrono_tz::Europe::Paris), end.with_timezone(&chrono_tz::Europe::Paris));
    let month = MONTHS[a.format("%m").to_string().parse::<usize>().unwrap_or(1) - 1];
    let mut out = format!("## Réunion du {} {month} {}\n\n{}, de {} à {}.\n\n**Présents ({})** : {}\n", a.format("%-d"), a.format("%Y"), plain(room), a.format("%H:%M"), b.format("%H:%M"), names.len(), names.iter().map(|n| plain(n)).collect::<Vec<_>>().join(", "));
    for (kind, title, mark) in [("decision", "Décisions", "- "), ("todo", "À faire", "- [ ] "), ("note", "Notes", "- ")] {
        let of: Vec<&String> = lines.iter().filter(|l| l.0 == kind).map(|l| &l.1).collect();
        if !of.is_empty() {
            out.push_str(&format!("\n### {title}\n\n"));
            of.iter().for_each(|l| out.push_str(&format!("{mark}{}\n", plain(l))));
        }
    }
    out
}

/// Range le compte rendu dans la note, puis le ferme. En cas d'échec il reste ouvert : rien n'est perdu.
async fn finish(st: &AppState, id: i64) -> ApiResult<()> {
    // Une seule fin à la fois (bouton et départ de la dernière personne).
    let mut tx = st.db.begin().await?;
    let row: Option<(i64, Option<i64>, Vec<i64>, DateTime<Utc>)> =
        sqlx::query_as("SELECT channel_id, started_by, present, started_at FROM meetings WHERE id = $1 AND ended_at IS NULL FOR UPDATE SKIP LOCKED").bind(id).fetch_optional(&mut *tx).await?;
    let Some((cid, by, present, at)) = row else { return Ok(()) };
    let (room, note): (String, Option<i64>) = sqlx::query_as("SELECT name, meeting_note_id FROM channels WHERE id = $1").bind(cid).fetch_one(&mut *tx).await?;
    if let Some(note) = note {
        let names: Vec<String> = sqlx::query_scalar("SELECT coalesce(display_name, username) FROM users WHERE id = ANY($1) ORDER BY array_position($1, id)").bind(&present).fetch_all(&mut *tx).await?;
        let lines: Vec<(String, String)> = sqlx::query_as("SELECT kind, content FROM meeting_lines WHERE meeting_id = $1 ORDER BY id").bind(id).fetch_all(&mut *tx).await?;
        crate::features::notebook::prepend(st, note, by, &markdown(at, Utc::now(), &room, &names, &lines)).await?;
    }
    sqlx::query("UPDATE meetings SET ended_at = now() WHERE id = $1").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

/// Appel vide : le compte rendu se termine tout seul (chaque minute, une minute de battement au moins).
pub async fn tick(st: &AppState) {
    let open: Vec<(i64, i64)> = sqlx::query_as("SELECT id, channel_id FROM meetings WHERE ended_at IS NULL AND started_at < now() - interval '1 minute'").fetch_all(&st.db).await.unwrap_or_default();
    for (id, cid) in open {
        if super::room_members(st, cid).is_empty() {
            if let Err(e) = finish(st, id).await {
                tracing::warn!("compte rendu {id} : {e:?}");
            }
        }
    }
    // Les brouillons rangés dans la note ne restent pas en double.
    let _ = sqlx::query("DELETE FROM meetings WHERE ended_at < now() - interval '1 day'").execute(&st.db).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mise_en_forme() {
        let t = |s: &str| s.parse::<DateTime<Utc>>().unwrap();
        let m = markdown(t("2026-12-27T17:00:00Z"), t("2026-12-27T17:30:00Z"), "Conférence", &["Lina".into(), "**Noé**".into()], &[("todo".into(), "réserver [[x]]".into())]);
        assert!(m.starts_with("## Réunion du 27 décembre 2026\n\nConférence, de 18:00 à 18:30."));
        assert!(m.contains("**Présents (2)** : Lina, \\*\\*Noé\\*\\*") && m.contains("- [ ] réserver \\[\\[x\\]\\]") && !m.contains("Décisions"));
    }
}
