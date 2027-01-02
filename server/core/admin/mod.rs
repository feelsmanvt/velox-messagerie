//! Panneau d'administration système (Owner — `feelsman`, ID 1).
//!
//! Aucune route ne donne accès au contenu des conversations privées : uniquement des
//! statistiques, la gestion des comptes, la santé de l'infrastructure et la modération.

use std::sync::atomic::Ordering;

use axum::{
    extract::{Path, Query, State},
    routing::{delete, get, patch, post, put},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::{staff, AuthUser},
    database,
    error::{ApiResult, AppError},
    notifications::event,
    state::AppState,
    users::PUBLIC_USER_SQL,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/admin/stats", get(stats))
        .route("/admin/users", get(search_users))
        .route("/admin/users/{id}", get(user_detail).delete(delete_user))
        .route("/admin/users/{id}/ban", post(ban_user))
        .route("/admin/users/{id}/unban", post(unban_user))
        .route("/admin/users/{id}/sessions", delete(kill_sessions))
        .route("/admin/users/{id}/staff", put(set_staff))
        .route("/admin/supporters", get(list_supporters).post(add_supporter))
        .route("/admin/staff", get(list_staff).post(give_staff))
        .route("/admin/staff/rights", get(staff_table))
        .route("/admin/supporters/{id}", delete(remove_supporter))
        .route("/admin/servers", get(list_servers))
        .route("/admin/performance", get(performance))
        .route("/admin/reports", get(list_reports))
        .route("/admin/reports/{id}", patch(update_report))
        .route("/admin/maintenance", get(get_maintenance).put(set_maintenance))
        .route("/admin/announcements", get(list_announcements).post(create_announcement))
        .route("/admin/announcements/{id}", delete(end_announcement))
        .route("/admin/versions", get(get_versions).put(set_versions))
        .route("/admin/security-events", get(security_events))
}

fn owner(u: &AuthUser) -> ApiResult<()> {
    if !u.is_owner() {
        return Err(AppError::forbidden("Réservé à l'Owner de Zouplin"));
    }
    Ok(())
}

async fn stats(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let v: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'users_total', (SELECT count(*) FROM users),
            'users_today', (SELECT count(*) FROM users WHERE created_at > now() - interval '1 day'),
            'users_week', (SELECT count(*) FROM users WHERE created_at > now() - interval '7 days'),
            'messages_total', (SELECT count(*) FROM messages),
            'messages_24h', (SELECT count(*) FROM messages WHERE created_at > now() - interval '1 day'),
            'messages_encrypted_share', (SELECT coalesce(round(100.0 * count(*) FILTER (WHERE encrypted) / NULLIF(count(*),0), 1), 0) FROM messages),
            'servers_total', (SELECT count(*) FROM servers),
            'servers_public', (SELECT count(*) FROM servers WHERE is_public),
            'groups_total', (SELECT count(*) FROM channels WHERE kind = 'group'),
            'dms_total', (SELECT count(*) FROM channels WHERE kind = 'dm'),
            'flames_active', (SELECT count(*) FROM flames WHERE status = 'active'),
            'flames_best', (SELECT coalesce(max(best), 0) FROM flames),
            'reports_open', (SELECT count(*) FROM reports WHERE velox AND status IN ('open','reviewing')),
            'banned_users', (SELECT count(*) FROM users WHERE banned_until > now()),
            'twofa_users', (SELECT count(*) FROM users WHERE totp_enabled),
            'signups_30d', (SELECT coalesce(jsonb_agg(jsonb_build_object('day', d, 'count', c) ORDER BY d), '[]') FROM
                (SELECT date_trunc('day', created_at)::date AS d, count(*) AS c FROM users WHERE created_at > now() - interval '30 days' GROUP BY 1) s),
            'messages_14d', (SELECT coalesce(jsonb_agg(jsonb_build_object('day', d, 'count', c) ORDER BY d), '[]') FROM
                (SELECT date_trunc('day', created_at)::date AS d, count(*) AS c FROM messages WHERE created_at > now() - interval '14 days' GROUP BY 1) s)
        )",
    )
    .fetch_one(&st.db)
    .await?;
    let mut v = v;
    v["online_users"] = json!(st.hub.online_users());
    v["ws_connections"] = json!(st.hub.connection_count());
    v["voice_participants"] = json!(st.voice.total_participants());
    v["messages_since_start"] = json!(st.messages_since_start.load(Ordering::Relaxed));
    v["uptime_secs"] = json!(st.started.elapsed().as_secs());
    Ok(Json(v))
}

#[derive(Deserialize)]
struct SearchQ {
    q: Option<String>,
}

async fn search_users(State(st): State<AppState>, u: AuthUser, Query(q): Query<SearchQ>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let term = q.q.unwrap_or_default().trim().to_lowercase();
    let id: Option<i64> = term.trim_start_matches('#').parse().ok();
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'username', username, 'email', email, 'created_at', created_at,
            'level', level, 'messages_sent', messages_sent, 'totp_enabled', totp_enabled, 'banned_until', banned_until, 'ban_reason', ban_reason,
            'boost_server', boost_server) ORDER BY id), '[]')
         FROM (SELECT u.*,
            (SELECT s.name FROM user_boosts b JOIN servers s ON s.id = b.server_id WHERE b.user_id = u.id) AS boost_server
            FROM users u WHERE $1 = '' OR id = $2 OR lower(username) LIKE '%' || $1 || '%' OR lower(email) LIKE '%' || $1 || '%' ORDER BY id LIMIT 100) x",
    )
    .bind(&term)
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

async fn user_detail(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let sql = format!(
        "SELECT {PUBLIC_USER_SQL} || jsonb_build_object('email', u.email, 'messages_sent', u.messages_sent, 'totp_enabled', u.totp_enabled,
            'banned_until', u.banned_until, 'ban_reason', u.ban_reason, 'staff_role', u.staff_role, 'staff_rights', u.staff_rights,
            'servers', (SELECT count(*) FROM server_members WHERE user_id = u.id),
            'active_sessions', (SELECT count(*) FROM sessions WHERE user_id = u.id AND NOT revoked),
            'reports_against', (SELECT count(*) FROM reports WHERE target_type = 'user' AND target_id = u.id),
            'recent_logins', (SELECT coalesce(jsonb_agg(l ORDER BY l.created_at DESC), '[]') FROM
                (SELECT success, client, device, ip, created_at FROM login_history WHERE user_id = u.id ORDER BY created_at DESC LIMIT 10) l))
         FROM users u WHERE u.id = $1"
    );
    let v: Option<Value> = sqlx::query_scalar(&sql).bind(id).fetch_optional(&st.db).await?;
    let mut v = v.ok_or_else(|| AppError::not_found("Utilisateur introuvable"))?;
    v["presence"] = json!(st.hub.presence_of(id));
    let boost: Option<String> = sqlx::query_scalar("SELECT s.name FROM user_boosts b JOIN servers s ON s.id = b.server_id WHERE b.user_id = $1").bind(id).fetch_optional(&st.db).await?;
    v["boost_server"] = json!(boost);
    Ok(Json(v))
}

#[derive(Deserialize)]
struct BanReq {
    reason: String,
    /// Durée en heures ; absent = définitif.
    hours: Option<i64>,
}

async fn ban_user(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<BanReq>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    if id == 1 {
        return Err(AppError::bad_request("Impossible de suspendre le compte fondateur"));
    }
    sqlx::query(
        "UPDATE users SET ban_reason = $2,
            banned_until = CASE WHEN $3::bigint IS NULL THEN 'infinity'::timestamptz ELSE now() + make_interval(hours => $3::int) END
         WHERE id = $1",
    )
    .bind(id)
    .bind(&r.reason)
    .bind(r.hours)
    .execute(&st.db)
    .await?;
    st.hub.disconnect_user(id);
    crate::identity::suspend_user(&st, id).await?;
    // Ses bots sont coupés aussi (leurs jetons sont refusés tant que la suspension dure).
    for b in crate::features::botapi::owned_bots(&st, id).await {
        st.hub.disconnect_user(b);
    }
    // Le compte banni quitte tous les serveurs (sauf ceux qu'il a créés) : il n'apparaît plus dans les listes de membres.
    let left = leave_all_servers(&st, id).await?;
    crate::security::log_event(&st.db, "admin_ban", Some(id), "", json!({"reason": r.reason, "hours": r.hours, "servers_left": left}));
    crate::users::broadcast_user_update(&st, id).await;
    Ok(Json(json!({ "ok": true, "servers_left": left })))
}

/// Retire un compte de tous les serveurs dont il n'est pas propriétaire, en prévenant les membres.
async fn leave_all_servers(st: &AppState, id: i64) -> ApiResult<usize> {
    let sids: Vec<i64> = sqlx::query_scalar(
        "DELETE FROM server_members m USING servers s WHERE m.server_id = s.id AND m.user_id = $1 AND s.owner_id <> $1 RETURNING m.server_id",
    )
    .bind(id)
    .fetch_all(&st.db)
    .await?;
    for sid in &sids {
        st.hub.send_user(id, &crate::notifications::event("SERVER_DELETE", json!({"server_id": sid})));
        crate::servers::broadcast_server(st, *sid, crate::notifications::event("MEMBER_LEAVE", json!({"server_id": sid, "user_id": id}))).await;
    }
    Ok(sids.len())
}

/// Suppression définitive d'un compte par l'équipe : le pseudo et l'adresse e-mail redeviennent disponibles.
/// Ses serveurs (hors serveur officiel) sont supprimés ; ses messages restent, signés « Utilisateur supprimé ».
async fn delete_user(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    if id == 1 {
        return Err(AppError::bad_request("Impossible de supprimer le compte fondateur"));
    }
    let name: Option<String> = sqlx::query_scalar("SELECT username FROM users WHERE id = $1").bind(id).fetch_optional(&st.db).await?;
    let name = name.ok_or_else(|| AppError::not_found("Utilisateur introuvable"))?;
    st.hub.disconnect_user(id);
    leave_all_servers(&st, id).await?;
    let owned: Vec<(i64, Vec<i64>)> = sqlx::query_as(
        "SELECT s.id, coalesce(array_agg(m.user_id) FILTER (WHERE m.user_id IS NOT NULL), '{}') FROM servers s
         LEFT JOIN server_members m ON m.server_id = s.id WHERE s.owner_id = $1 AND NOT s.is_official GROUP BY s.id",
    )
    .bind(id)
    .fetch_all(&st.db)
    .await?;
    crate::features::botapi::delete_owned_bots(&st, id).await?;
    crate::identity::before_account_delete(&st, id, false).await?;
    let mut tx = st.db.begin().await?;
    sqlx::query("DELETE FROM servers WHERE owner_id = $1 AND NOT is_official").bind(id).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM users WHERE id = $1").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    for (sid, members) in owned {
        st.hub.send_users(&members, &crate::notifications::event("SERVER_DELETE", json!({"server_id": sid})));
    }
    crate::security::log_event(&st.db, "admin_delete_account", None, "", json!({"user_id": id, "username": name, "by": u.id}));
    tracing::info!(user_id = id, %name, "compte supprimé par l'équipe");
    Ok(Json(json!({ "ok": true, "username": name })))
}

async fn unban_user(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    sqlx::query("UPDATE users SET banned_until = NULL, ban_reason = NULL WHERE id = $1").bind(id).execute(&st.db).await?;
    // Il avait quitté les serveurs au bannissement : il retrouve au moins le serveur officiel.
    let _ = crate::servers::join_official_server(&st, id).await;
    crate::users::broadcast_user_update(&st, id).await;
    crate::security::log_event(&st.db, "admin_unban", Some(id), "", json!({}));
    Ok(Json(json!({ "ok": true })))
}

async fn kill_sessions(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    sqlx::query("UPDATE sessions SET revoked = TRUE WHERE user_id = $1").bind(id).execute(&st.db).await?;
    st.hub.disconnect_user(id);
    Ok(Json(json!({ "ok": true })))
}

async fn list_servers(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(x ORDER BY x.member_count DESC), '[]') FROM (
            SELECT s.id, s.name, s.is_public, s.is_official, s.owner_id, s.created_at,
                (SELECT username FROM users WHERE id = s.owner_id) AS owner_username,
                (SELECT count(*) FROM server_members WHERE server_id = s.id) AS member_count,
                (SELECT count(*) FROM channels WHERE server_id = s.id) AS channel_count,
                (SELECT count(*) FROM messages m JOIN channels c ON c.id = m.channel_id WHERE c.server_id = s.id AND m.created_at > now() - interval '1 day') AS messages_24h
            FROM servers s) x",
    )
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

async fn performance(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let sys = tokio::task::spawn_blocking(|| {
        let mut s = sysinfo::System::new();
        s.refresh_cpu_usage();
        std::thread::sleep(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL);
        s.refresh_cpu_usage();
        s.refresh_memory();
        let pid = sysinfo::get_current_pid().ok();
        s.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
        let proc_mem = pid.and_then(|p| s.process(p)).map(|p| p.memory()).unwrap_or(0);
        json!({
            "cpu_percent": s.global_cpu_usage(),
            "cpu_count": s.cpus().len(),
            "memory_used": s.used_memory(),
            "memory_total": s.total_memory(),
            "process_memory": proc_mem,
            "load_average": sysinfo::System::load_average().one,
            "os": sysinfo::System::long_os_version(),
        })
    })
    .await
    .map_err(|_| AppError::internal())?;
    let t0 = std::time::Instant::now();
    let pg: Result<(String, i64, i64), _> = sqlx::query_as(
        "SELECT version(), pg_database_size(current_database()), (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database())",
    )
    .fetch_one(&st.db)
    .await;
    let latency = t0.elapsed().as_secs_f64() * 1000.0;
    let postgres = match pg {
        Ok((version, size, conns)) => json!({
            "status": "ok", "version": version, "database_size": size, "connections": conns,
            "pool_size": st.db.size(), "pool_idle": st.db.num_idle(), "latency_ms": latency,
        }),
        Err(e) => json!({ "status": "error", "error": e.to_string() }),
    };
    Ok(Json(json!({
        "system": sys,
        "postgres": postgres,
        "websocket": { "connections": st.hub.connection_count(), "online_users": st.hub.online_users() },
        "voice": {
            "participants": st.voice.total_participants(),
            "sfu_enabled": st.sfu.get().is_some(),
            "sfu_participants": match st.sfu.get() { Some(s) => s.participants().await, None => 0 },
            "sfu_udp_port": st.cfg.sfu_udp_port,
        },
        "push_subscriptions": sqlx::query_scalar::<_, i64>("SELECT count(*) FROM push_subscriptions").fetch_one(&st.db).await.unwrap_or(0),
        "uptime_secs": st.started.elapsed().as_secs(),
    })))
}

#[derive(Deserialize)]
struct ReportsQ {
    status: Option<String>,
}

/// Vrai si le signalement `r` vise la personne `$2` : son compte, son message, son serveur, son avis ou son site.
macro_rules! concerns {
    () => {
        "coalesce(r.target_user_id = $2 OR (r.target_type = 'user' AND r.target_id = $2)
            OR (r.target_type = 'message' AND EXISTS(SELECT 1 FROM messages WHERE id = r.target_id AND author_id = $2))
            OR (r.target_type = 'server' AND EXISTS(SELECT 1 FROM servers WHERE id = r.target_id AND owner_id = $2))
            OR (r.target_type = 'review' AND EXISTS(SELECT 1 FROM server_reviews WHERE id = r.target_id AND user_id = $2))
            OR (r.target_type = 'app' AND EXISTS(SELECT 1 FROM identity_apps WHERE id = r.target_id AND owner_id = $2)), FALSE)"
    };
}

/// Prévient l'équipe d'un nouveau signalement, sauf la personne visée.
pub async fn alert_report(st: &AppState, id: i64) {
    for uid in staff::holders(st, "reports").await.unwrap_or_default() {
        let hidden: bool = uid != crate::auth::OWNER_ID
            && sqlx::query_scalar(concat!("SELECT ", concerns!(), " FROM reports r WHERE r.id = $1")).bind(id).bind(uid).fetch_one(&st.db).await.unwrap_or(true);
        if !hidden {
            st.hub.send_user(uid, &event("ADMIN_REPORT", json!({ "id": id })));
        }
    }
}

/// L'Owner voit tout. Un grade ne voit ni qui a signalé, ni la copie des messages, ni ce qui le vise.
async fn list_reports(State(st): State<AppState>, u: AuthUser, Query(q): Query<ReportsQ>) -> ApiResult<Json<Value>> {
    staff::require(&st, &u, "reports").await?;
    let mut v: Value = sqlx::query_scalar(concat!(
        "SELECT coalesce(jsonb_agg((to_jsonb(r) - 'snapshot') || jsonb_build_object('reporter', (SELECT username FROM users WHERE id = r.reporter_id),
            'target_label', CASE r.target_type
                WHEN 'user' THEN (SELECT username FROM users WHERE id = r.target_id)
                WHEN 'server' THEN (SELECT name FROM servers WHERE id = r.target_id)
                WHEN 'review' THEN (SELECT 'Avis de ' || u.username || ' sur ' || s.name || ' (' || v.stars || '/5) : ' || left(v.content, 300)
                                      FROM server_reviews v JOIN users u ON u.id = v.user_id JOIN servers s ON s.id = v.server_id WHERE v.id = r.target_id)
                WHEN 'app' THEN (SELECT 'Site ' || name || ' (' || website || ')' FROM identity_apps WHERE id = r.target_id)
                ELSE 'Message #' || r.target_id END) ORDER BY r.id DESC), '[]')
         FROM reports r WHERE r.velox AND ($1::text IS NULL OR r.status = $1) AND NOT ",
        concerns!()
    ))
    .bind(q.status)
    .bind((!u.is_owner()).then_some(u.id))
    .fetch_one(&st.db)
    .await?;
    if !u.is_owner() {
        for r in v.as_array_mut().into_iter().flatten().filter_map(Value::as_object_mut) {
            r.remove("reporter");
            r.remove("reporter_id");
        }
    }
    Ok(Json(v))
}

#[derive(Deserialize)]
struct ReportUpdate {
    status: String,
}

async fn update_report(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<ReportUpdate>) -> ApiResult<Json<Value>> {
    staff::require(&st, &u, "reports").await?;
    if !matches!(r.status.as_str(), "open" | "reviewing" | "resolved" | "rejected") {
        return Err(AppError::bad_request("Statut invalide"));
    }
    let old: Option<(String, Option<i64>)> = sqlx::query_as(concat!("SELECT r.status, r.reporter_id FROM reports r WHERE r.id = $1 AND r.velox AND NOT ", concerns!()))
        .bind(id)
        .bind((!u.is_owner()).then_some(u.id))
        .fetch_optional(&st.db)
        .await?;
    let (before, reporter) = old.ok_or_else(|| AppError::not_found("Signalement introuvable"))?;
    sqlx::query("UPDATE reports SET status = $2, handled_by = $3 WHERE id = $1 AND velox").bind(id).bind(&r.status).bind(u.id).execute(&st.db).await?;
    // La personne qui a signalé reçoit la décision, une seule fois (règles de la communauté).
    let closed = |s: &str| matches!(s, "resolved" | "rejected");
    if let Some(uid) = reporter.filter(|_| closed(&r.status) && !closed(&before)) {
        let text = if r.status == "resolved" {
            "L'équipe Zouplin a traité votre signalement et a agi. Merci."
        } else {
            "L'équipe Zouplin a examiné votre signalement : ce contenu ne va pas contre les règles. Pour demander une nouvelle lecture, écrivez à l'adresse de contact des règles de la communauté."
        };
        let official: Option<i64> = sqlx::query_scalar("SELECT id FROM servers WHERE is_official LIMIT 1").fetch_optional(&st.db).await?;
        crate::notifications::notify(&st, uid, "server_notice", json!({ "server_id": official, "server_name": "Zouplin", "text": text })).await;
    }
    Ok(Json(json!({ "ok": true })))
}

async fn get_maintenance(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    owner(&u)?;
    Ok(Json(database::get_config(&st.db, "maintenance").await?))
}

#[derive(Deserialize)]
struct MaintenanceReq {
    enabled: bool,
    #[serde(default)]
    message: String,
}

async fn set_maintenance(State(st): State<AppState>, u: AuthUser, Json(r): Json<MaintenanceReq>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let v = json!({ "enabled": r.enabled, "message": r.message });
    database::set_config(&st.db, "maintenance", &v).await?;
    st.maintenance.store(r.enabled, Ordering::Relaxed);
    *st.maintenance_message.write().await = r.message.clone();
    st.hub.broadcast(&event("MAINTENANCE", v.clone()));
    crate::security::log_event(&st.db, "maintenance", Some(u.id), "", v.clone());
    Ok(Json(v))
}

async fn list_announcements(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let v: Value = sqlx::query_scalar("SELECT coalesce(jsonb_agg(a ORDER BY a.id DESC), '[]') FROM announcements a").fetch_one(&st.db).await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct AnnouncementReq {
    title: String,
    body: String,
    #[serde(default = "info")]
    level: String,
}
fn info() -> String {
    "info".into()
}

async fn create_announcement(State(st): State<AppState>, u: AuthUser, Json(r): Json<AnnouncementReq>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    if !matches!(r.level.as_str(), "info" | "warning" | "critical") || r.title.trim().is_empty() {
        return Err(AppError::bad_request("Annonce invalide"));
    }
    let v: Value = sqlx::query_scalar("INSERT INTO announcements (author_id, title, body, level) VALUES ($1,$2,$3,$4) RETURNING to_jsonb(announcements)")
        .bind(u.id)
        .bind(r.title.trim())
        .bind(&r.body)
        .bind(&r.level)
        .fetch_one(&st.db)
        .await?;
    st.hub.broadcast(&event("ANNOUNCEMENT", v.clone()));
    Ok(Json(v))
}

async fn end_announcement(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    sqlx::query("UPDATE announcements SET active = FALSE WHERE id = $1").bind(id).execute(&st.db).await?;
    st.hub.broadcast(&event("ANNOUNCEMENT_END", json!({"id": id})));
    Ok(Json(json!({ "ok": true })))
}

async fn get_versions(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    owner(&u)?;
    Ok(Json(database::get_config(&st.db, "versions").await?))
}

async fn set_versions(State(st): State<AppState>, u: AuthUser, Json(v): Json<Value>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    for p in ["web", "windows", "android"] {
        if !v[p]["current"].is_string() || !v[p]["minimum"].is_string() {
            return Err(AppError::bad_request("Format attendu : { web|windows|android: { current, minimum } }"));
        }
    }
    database::set_config(&st.db, "versions", &v).await?;
    st.hub.broadcast(&event("VERSIONS_UPDATE", v.clone()));
    Ok(Json(v))
}

async fn security_events(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(e ORDER BY e.id DESC), '[]') FROM (SELECT * FROM security_events ORDER BY id DESC LIMIT 300) e",
    )
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

// ------------------------------------------------------------------ Grades d'équipe et badge Soutien

#[derive(Deserialize)]
struct StaffReq {
    /// Grade affiché à côté du nom (« Support », « Modérateur »…) ; vide ou absent = aucun.
    role: Option<String>,
    /// Droits cochés, seulement pour un nom libre : les modèles ont des droits fixes.
    #[serde(default)]
    rights: Vec<String>,
}

async fn set_staff(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<StaffReq>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let role = r.role.map(|x| x.trim().to_string()).filter(|x| !x.is_empty());
    if role.as_ref().is_some_and(|x| x.chars().count() > 24 || x.contains(['<', '>'])) {
        return Err(AppError::bad_request("Grade invalide (24 caractères maximum)"));
    }
    if r.rights.iter().any(|x| !staff::RIGHTS.contains(&x.as_str())) {
        return Err(AppError::bad_request("Droit inconnu"));
    }
    let role = role.map(|x| staff::preset(&x).map_or(x, |p| p.0.to_string()));
    let ticked: Vec<String> = match &role {
        Some(x) if staff::preset(x).is_none() => staff::RIGHTS.iter().filter(|k| r.rights.iter().any(|t| t == *k)).map(|k| k.to_string()).collect(),
        _ => vec![],
    };
    let r = sqlx::query("UPDATE users SET staff_role = $2, staff_rights = $3 WHERE id = $1").bind(id).bind(&role).bind(&ticked).execute(&st.db).await?;
    if r.rows_affected() == 0 {
        return Err(AppError::not_found("Utilisateur introuvable"));
    }
    crate::users::broadcast_user_update(&st, id).await;
    crate::security::log_event(&st.db, "admin_staff_role", Some(id), "", json!({"role": role, "rights": ticked}));
    // Ses menus changent tout de suite ; seul son propre compte reçoit la liste de ses droits.
    st.hub.send_user(id, &event("STAFF_RIGHTS", json!({ "rights": staff::rights(&st, id).await? })));
    Ok(Json(json!({ "ok": true, "role": role })))
}

/// Compte désigné par son identifiant (« 12 », « #12 ») ou son @.
pub async fn find_user(st: &AppState, term: &str) -> ApiResult<i64> {
    let term = term.trim().trim_start_matches(['@', '#']).to_lowercase();
    let id: Option<i64> = sqlx::query_scalar("SELECT id FROM users WHERE id::text = $1 OR lower(username) = $1 ORDER BY (id::text = $1) DESC LIMIT 1")
        .bind(&term)
        .fetch_optional(&st.db)
        .await?;
    id.ok_or_else(|| AppError::not_found("Aucun compte avec cet identifiant ou ce @"))
}

#[derive(Deserialize)]
struct GiveStaffReq {
    user: String,
    role: Option<String>,
    #[serde(default)]
    rights: Vec<String>,
}

async fn give_staff(State(st): State<AppState>, u: AuthUser, Json(r): Json<GiveStaffReq>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let id = find_user(&st, &r.user).await?;
    set_staff(State(st), u, Path(id), Json(StaffReq { role: r.role, rights: r.rights })).await
}

/// Modèles de grades et droits à cocher.
async fn staff_table(u: AuthUser) -> ApiResult<Json<Value>> {
    owner(&u)?;
    Ok(Json(staff::table()))
}

async fn list_staff(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'username', username, 'display_name', display_name,
            'avatar_url', avatar_url, 'staff', staff_role, 'ticked', staff_rights) ORDER BY staff_role, username), '[]')
         FROM users WHERE staff_role IS NOT NULL",
    )
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct SupporterReq {
    /// Identifiant numérique, « #12 » ou « @pseudo ».
    user: String,
}

/// Badge Soutien : un merci aux personnes qui ont donné, sans aucun avantage.
async fn add_supporter(State(st): State<AppState>, u: AuthUser, Json(r): Json<SupporterReq>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let id = find_user(&st, &r.user).await?;
    let new = sqlx::query("UPDATE users SET supporter_since = now() WHERE id = $1 AND supporter_since IS NULL AND NOT is_bot").bind(id).execute(&st.db).await?.rows_affected() == 1;
    if !new {
        return Err(AppError::conflict("Ce compte a déjà le badge Soutien, ou c'est un bot"));
    }
    crate::servers::give_badge_roles(&st, id).await;
    crate::users::broadcast_user_update(&st, id).await;
    crate::notifications::notify(&st, id, "supporter", json!({})).await;
    crate::security::log_event(&st.db, "admin_supporter_add", Some(id), "", json!({}));
    let username: String = sqlx::query_scalar("SELECT username FROM users WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    Ok(Json(json!({ "id": id, "username": username })))
}

async fn remove_supporter(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    sqlx::query("UPDATE users SET supporter_since = NULL WHERE id = $1").bind(id).execute(&st.db).await?;
    crate::servers::remove_supporter_role(&st, id).await;
    crate::users::broadcast_user_update(&st, id).await;
    crate::security::log_event(&st.db, "admin_supporter_remove", Some(id), "", json!({}));
    Ok(Json(json!({ "ok": true })))
}

async fn list_supporters(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'username', username, 'display_name', display_name,
            'avatar_url', avatar_url, 'since', supporter_since) ORDER BY supporter_since DESC), '[]')
         FROM users WHERE supporter_since IS NOT NULL",
    )
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}
