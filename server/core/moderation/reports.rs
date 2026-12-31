//! Signalements traités par l'équipe d'un serveur. Tous les signalements d'une même cible sont réunis dans
//! un « cas ». Le nom des personnes qui signalent n'est jamais montré au serveur ; les cas graves vont
//! toujours aussi à l'équipe Zouplin.

use axum::{
    extract::{Path, Query, State},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    notifications::{event, notify},
    servers::{self, perm},
    state::AppState,
    users::MINI_USER_SQL,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/reports", get(list))
        .route("/servers/{id}/reports/stats", get(stats))
        .route("/servers/{id}/reports/{gid}", get(one).post(act))
        .route("/servers/{id}/team", get(team_list))
}

/// Motifs graves : l'équipe Zouplin les reçoit toujours.
pub fn serious(reason: &str) -> bool {
    let r = reason.to_lowercase();
    r.contains("menace") || r.contains("illégal")
}

/// Membres qui traitent les signalements : gérer les messages, administrateur ou propriétaire (hors quarantaine).
pub async fn team(st: &AppState, server_id: i64) -> ApiResult<Vec<i64>> {
    Ok(sqlx::query_scalar(
        "SELECT m.user_id FROM server_members m JOIN servers s ON s.id = m.server_id JOIN users u ON u.id = m.user_id AND NOT u.is_bot
          WHERE m.server_id = $1 AND (s.owner_id = m.user_id
             OR (EXISTS(SELECT 1 FROM roles r WHERE r.server_id = $1 AND r.permissions & 132 <> 0
                         AND (r.is_default OR r.id IN (SELECT role_id FROM member_roles WHERE server_id = $1 AND user_id = m.user_id)))
                 AND NOT EXISTS(SELECT 1 FROM member_quarantine q WHERE q.server_id = $1 AND q.user_id = m.user_id)))",
    )
    .bind(server_id)
    .fetch_all(&st.db)
    .await?)
}

/// Prévient l'équipe : les personnes de garde, ou tout le monde si personne ne l'est.
/// Renvoie `true` quand toute l'équipe a été prévenue.
pub async fn alert_team(st: &AppState, server_id: i64, text: &str, tab: &str, except: &[i64]) -> ApiResult<bool> {
    let team = team(st, server_id).await?;
    let duty = super::duty::now(st, server_id).await?;
    let mut to: Vec<i64> = team.iter().copied().filter(|u| duty.contains(u) && !except.contains(u)).collect();
    let all = to.is_empty();
    if all {
        to = team.into_iter().filter(|u| !except.contains(u)).collect();
    }
    send_alert(st, server_id, &to, text, tab).await?;
    Ok(all)
}

async fn send_alert(st: &AppState, server_id: i64, to: &[i64], text: &str, tab: &str) -> ApiResult<()> {
    let name: String = sqlx::query_scalar("SELECT name FROM servers WHERE id = $1").bind(server_id).fetch_one(&st.db).await?;
    for uid in to.iter().take(100) {
        notify(st, *uid, "server_notice", json!({ "server_id": server_id, "server_name": name, "text": text, "tab": tab })).await;
    }
    Ok(())
}

async fn changed(st: &AppState, server_id: i64) {
    if let Ok(ids) = team(st, server_id).await {
        st.hub.send_users(&ids, &event("REPORTS_UPDATE", json!({ "server_id": server_id })));
    }
}

/// Range un signalement dans le cas de sa cible (créé au besoin) et prévient l'équipe à la première alerte.
#[allow(clippy::too_many_arguments)]
pub async fn attach(st: &AppState, report_id: i64, server_id: i64, target_type: &str, target_id: i64, target_user: i64, channel: Option<i64>, reason: &str, velox: bool) -> ApiResult<()> {
    let excerpt: String = if target_type == "message" {
        sqlx::query_scalar("SELECT CASE WHEN encrypted THEN '' ELSE left(content, 500) END FROM messages WHERE id = $1").bind(target_id).fetch_optional(&st.db).await?.unwrap_or_default()
    } else {
        String::new()
    };
    let (gid, new): (i64, bool) = sqlx::query_as(
        "INSERT INTO report_groups (server_id, target_type, target_id, target_user_id, channel_id, channel_name, excerpt, reason, velox)
         VALUES ($1,$2,$3,$4,$5, coalesce((SELECT name FROM channels WHERE id = $5), ''), $6,$7,$8)
         ON CONFLICT (server_id, target_type, target_id) WHERE status <> 'closed' DO UPDATE SET velox = report_groups.velox OR EXCLUDED.velox
         RETURNING id, xmax = 0",
    )
    .bind(server_id)
    .bind(target_type)
    .bind(target_id)
    .bind(target_user)
    .bind(channel)
    .bind(excerpt)
    .bind(reason)
    .bind(velox)
    .fetch_one(&st.db)
    .await?;
    sqlx::query("UPDATE reports SET group_id = $2 WHERE id = $1").bind(report_id).bind(gid).execute(&st.db).await?;
    if new && alert_team(st, server_id, &format!("Nouveau signalement : {}", reason.to_lowercase()), "reports", &[target_user]).await? {
        sqlx::query("UPDATE report_groups SET team_alerted = TRUE WHERE id = $1").bind(gid).execute(&st.db).await?;
    }
    changed(st, server_id).await;
    Ok(())
}

/// Toutes les minutes : sans réponse au bout de 15 minutes, le reste de l'équipe est prévenu.
pub async fn tick(st: &AppState) {
    let late: Vec<(i64, i64, String, Option<i64>)> = sqlx::query_as(
        "UPDATE report_groups SET team_alerted = TRUE WHERE status = 'open' AND NOT team_alerted AND created_at < now() - interval '15 minutes'
         RETURNING id, server_id, reason, target_user_id",
    )
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    for (_, sid, reason, target) in late {
        let duty = super::duty::now(st, sid).await.unwrap_or_default();
        let Ok(team) = team(st, sid).await else { continue };
        let to: Vec<i64> = team.into_iter().filter(|u| !duty.contains(u) && Some(*u) != target).collect();
        let _ = send_alert(st, sid, &to, &format!("Un signalement attend une réponse depuis 15 minutes : {}", reason.to_lowercase()), "reports").await;
    }
}

/// Un cas, vu par une personne de l'équipe ($2). Le texte d'un salon qu'elle ne voit pas reste caché.
fn case_sql() -> String {
    format!(
        "jsonb_build_object('id', g.id, 'target_type', g.target_type, 'target_id', g.target_id, 'channel_id', g.channel_id, 'channel_name', g.channel_name,
            'reason', g.reason, 'status', g.status, 'outcome', g.outcome, 'velox', g.velox, 'created_at', g.created_at, 'assigned_at', g.assigned_at, 'closed_at', g.closed_at,
            'visible', v.ok, 'excerpt', CASE WHEN v.ok THEN g.excerpt ELSE '' END,
            'exists', g.target_type = 'user' OR EXISTS(SELECT 1 FROM messages m WHERE m.id = g.target_id),
            'count', (SELECT count(*) FROM reports r WHERE r.group_id = g.id),
            'target', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = g.target_user_id),
            'member', EXISTS(SELECT 1 FROM server_members m WHERE m.server_id = g.server_id AND m.user_id = g.target_user_id),
            'assignee', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = g.assignee_id))"
    )
}

/// Personne n'examine un cas qui le concerne.
const FROM_SQL: &str = "FROM report_groups g CROSS JOIN LATERAL (SELECT g.channel_id IS NULL OR channel_perms(g.server_id, g.channel_id, $2) & 1 <> 0 AS ok) v
    WHERE g.server_id = $1 AND g.target_user_id IS DISTINCT FROM $2";

async fn staff(st: &AppState, server_id: i64, user_id: i64) -> ApiResult<i64> {
    servers::require_perm(st, server_id, user_id, perm::MANAGE_MESSAGES).await
}

#[derive(Deserialize)]
struct ListQ {
    status: Option<String>,
}

async fn list(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Query(q): Query<ListQ>) -> ApiResult<Json<Value>> {
    staff(&st, id, u.id).await?;
    let closed = q.status.as_deref() == Some("closed");
    let items: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(x.c ORDER BY x.id DESC), '[]') FROM (SELECT g.id, {} AS c {FROM_SQL} AND (g.status = 'closed') = $3 ORDER BY g.id DESC LIMIT 100) x",
        case_sql()
    ))
    .bind(id)
    .bind(u.id)
    .bind(closed)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(json!({ "items": items })))
}

async fn detail(st: &AppState, sid: i64, uid: i64, gid: i64) -> ApiResult<Value> {
    let v: Option<Value> = sqlx::query_scalar(&format!(
        "SELECT {} || jsonb_build_object(
            'said', (SELECT coalesce(jsonb_agg(left(r.details, 300) ORDER BY r.id), '[]') FROM (SELECT * FROM reports WHERE group_id = g.id AND btrim(details) <> '' ORDER BY id LIMIT 10) r),
            'report_id', (SELECT max(r.id) FROM reports r WHERE r.group_id = g.id AND r.snapshot IS NOT NULL),
            'joined_at', (SELECT joined_at FROM server_members m WHERE m.server_id = g.server_id AND m.user_id = g.target_user_id),
            'warns', (SELECT count(*) FROM mod_cases c WHERE c.server_id = g.server_id AND c.user_id = g.target_user_id AND c.kind = 'warn'),
            'quarantined', EXISTS(SELECT 1 FROM member_quarantine q WHERE q.server_id = g.server_id AND q.user_id = g.target_user_id),
            'notes', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'content', n.content, 'created_at', n.created_at,
                        'author', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = n.author_id)) ORDER BY n.id), '[]') FROM report_notes n WHERE n.group_id = g.id))
         {FROM_SQL} AND g.id = $3",
        case_sql()
    ))
    .bind(sid)
    .bind(uid)
    .bind(gid)
    .fetch_optional(&st.db)
    .await?;
    v.ok_or_else(|| AppError::not_found("Cas introuvable"))
}

async fn one(State(st): State<AppState>, u: AuthUser, Path((id, gid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    staff(&st, id, u.id).await?;
    Ok(Json(detail(&st, id, u.id, gid).await?))
}

#[derive(Deserialize)]
struct Act {
    /// take, pass, note, done (action faite depuis le cas), delete, velox, close, reopen
    action: String,
    user_id: Option<i64>,
    #[serde(default)]
    text: String,
    /// Fermé avec suite (true) ou sans suite.
    #[serde(default)]
    handled: bool,
}

async fn act(State(st): State<AppState>, u: AuthUser, Path((id, gid)): Path<(i64, i64)>, Json(r): Json<Act>) -> ApiResult<Json<Value>> {
    staff(&st, id, u.id).await?;
    let c = detail(&st, id, u.id, gid).await?;
    let closed = c["status"] == "closed";
    if closed && !matches!(r.action.as_str(), "note" | "velox") {
        return Err(AppError::conflict("Ce cas est déjà fermé"));
    }
    let text: String = r.text.trim().chars().take(1000).collect();
    let mut log: Option<(&str, String)> = None;
    match r.action.as_str() {
        "take" => {
            let n = sqlx::query("UPDATE report_groups SET status = 'taken', assignee_id = $2, assigned_at = now(), first_at = coalesce(first_at, now()) WHERE id = $1 AND (status = 'open' OR assignee_id IS NULL)")
                .bind(gid).bind(u.id).execute(&st.db).await?.rows_affected();
            if n == 0 {
                return Err(AppError::conflict("Une autre personne s'occupe déjà de ce cas"));
            }
        }
        "pass" => {
            let to = r.user_id.ok_or_else(|| AppError::bad_request("Choisissez une personne de l'équipe"))?;
            if !team(&st, id).await?.contains(&to) || c["target"]["id"].as_i64() == Some(to) {
                return Err(AppError::bad_request("Cette personne ne peut pas s'occuper de ce cas"));
            }
            sqlx::query("UPDATE report_groups SET status = 'taken', assignee_id = $2, assigned_at = now(), first_at = coalesce(first_at, now()) WHERE id = $1").bind(gid).bind(to).execute(&st.db).await?;
            log = Some(("action", "a passé le cas à une autre personne".into()));
            if to != u.id {
                send_alert(&st, id, &[to], &format!("On vous a confié un signalement : {}", c["reason"].as_str().unwrap_or("").to_lowercase()), "reports").await?;
            }
        }
        "note" => {
            if text.is_empty() {
                return Err(AppError::bad_request("Écrivez une note"));
            }
            log = Some(("note", text));
        }
        "done" => {
            // Trace de ce que la personne vient de faire (la sanction elle-même a ses propres contrôles).
            let what = match text.as_str() {
                "warn" => "a donné un avertissement",
                "timeout" => "a exclu ce membre temporairement",
                "isolate" => "a mis ce membre en quarantaine",
                "ban" => "a banni ce membre",
                _ => return Err(AppError::bad_request("Action inconnue")),
            };
            log = Some(("action", what.into()));
        }
        "delete" => {
            if c["target_type"] != "message" || c["exists"] != true {
                return Err(AppError::bad_request("Ce message est déjà supprimé"));
            }
            let (cid, mid) = (c["channel_id"].as_i64().unwrap_or(0), c["target_id"].as_i64().unwrap_or(0));
            let _ = messaging::delete_message(State(st.clone()), u.clone(), Path((cid, mid))).await?;
            log = Some(("action", "a supprimé le message".into()));
        }
        "velox" => {
            if c["velox"] == true {
                return Err(AppError::conflict("L'équipe Zouplin a déjà ce signalement"));
            }
            sqlx::query("WITH g AS (UPDATE report_groups SET velox = TRUE WHERE id = $1) UPDATE reports SET velox = TRUE, status = 'open' WHERE group_id = $1").bind(gid).execute(&st.db).await?;
            st.hub.send_user(crate::auth::OWNER_ID, &event("ADMIN_REPORT", json!({ "id": c["report_id"] })));
            log = Some(("action", "a transmis le cas à l'équipe Zouplin".into()));
        }
        "close" => {
            let n = sqlx::query("UPDATE report_groups SET status = 'closed', closed_at = now(), first_at = coalesce(first_at, now()), outcome = $2, assignee_id = coalesce(assignee_id, $3) WHERE id = $1 AND status <> 'closed'")
                .bind(gid).bind(if r.handled { "handled" } else { "none" }).bind(u.id).execute(&st.db).await?.rows_affected();
            if n == 0 {
                return Err(AppError::conflict("Ce cas est déjà fermé"));
            }
            // L'équipe Zouplin garde la main sur les signalements qu'elle a reçus.
            sqlx::query("UPDATE reports SET status = $2, handled_by = $3 WHERE group_id = $1 AND NOT velox").bind(gid).bind(if r.handled { "resolved" } else { "rejected" }).bind(u.id).execute(&st.db).await?;
            log = Some(("action", if r.handled { "a fermé le cas" } else { "a fermé le cas sans suite" }.into()));
            let (name, who): (String, Vec<i64>) = sqlx::query_as(
                "SELECT s.name, coalesce((SELECT array_agg(DISTINCT r.reporter_id) FROM reports r WHERE r.group_id = $2 AND r.reporter_id IS NOT NULL), '{}') FROM servers s WHERE s.id = $1",
            )
            .bind(id).bind(gid).fetch_one(&st.db).await?;
            for uid in who {
                notify(&st, uid, "server_notice", json!({ "server_id": id, "server_name": name, "text": "L'équipe a examiné votre signalement. Le cas est fermé, merci." })).await;
            }
        }
        _ => return Err(AppError::bad_request("Action inconnue")),
    }
    if let Some((kind, content)) = log {
        sqlx::query("INSERT INTO report_notes (group_id, author_id, kind, content) VALUES ($1,$2,$3,$4)").bind(gid).bind(u.id).bind(kind).bind(content).execute(&st.db).await?;
    }
    if r.action != "note" {
        servers::audit(&st, id, u.id, "report_update", "report", Some(gid), json!({ "action": r.action, "handled": r.handled })).await;
    }
    changed(&st, id).await;
    Ok(Json(detail(&st, id, u.id, gid).await?))
}

/// Équipe du serveur (choix de la personne à qui passer un cas, planning).
async fn team_list(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    staff(&st, id, u.id).await?;
    let ids = team(&st, id).await?;
    let v: Value = sqlx::query_scalar(&format!("SELECT coalesce(jsonb_agg({MINI_USER_SQL} ORDER BY lower(u.username)), '[]') FROM users u WHERE u.id = ANY($1)")).bind(&ids).fetch_one(&st.db).await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct StatsQ {
    days: Option<i32>,
}

/// Chiffres de l'équipe entière : jamais de classement entre les personnes.
async fn stats(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Query(q): Query<StatsQ>) -> ApiResult<Json<Value>> {
    staff(&st, id, u.id).await?;
    let days = q.days.unwrap_or(30).clamp(7, 365);
    let since: DateTime<Utc> = Utc::now() - chrono::Duration::days(days as i64);
    let v: Value = sqlx::query_scalar(
        "WITH g AS (SELECT * FROM report_groups WHERE server_id = $1 AND created_at >= $2)
         SELECT jsonb_build_object('total', (SELECT count(*) FROM g), 'closed', (SELECT count(*) FROM g WHERE status = 'closed'),
            'first_secs', (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_at - created_at)) FROM g WHERE first_at IS NOT NULL),
            'late', (SELECT count(*) FROM g WHERE status = 'closed' AND closed_at > created_at + interval '24 hours'),
            'weeks', (SELECT coalesce(jsonb_agg(jsonb_build_object('at', w, 'n', (SELECT count(*) FROM g WHERE date_trunc('week', created_at) = w)) ORDER BY w), '[]')
                        FROM generate_series(date_trunc('week', $2), date_trunc('week', now()), interval '7 days') w),
            'channels', (SELECT coalesce(jsonb_agg(jsonb_build_object('name', n, 'n', c) ORDER BY c DESC), '[]')
                        FROM (SELECT CASE WHEN channel_id IS NULL OR channel_perms($1, channel_id, $3) & 1 <> 0 THEN channel_name ELSE 'Salon privé' END n, count(*) c
                                FROM g WHERE target_type = 'message' GROUP BY 1 ORDER BY 2 DESC LIMIT 5) x))",
    )
    .bind(id)
    .bind(since)
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}
