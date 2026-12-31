//! Côté personne : sites connectés, révocation, demandes de suppression, historique.

use axum::{
    extract::{Path, State},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use super::{protocol::{close_sessions, duration_sql, history}, *};

/// Retire des accords et prépare une notification pour chaque site. `app` : un seul site, sinon tous.
async fn revoke(st: &AppState, user: Option<i64>, tester: Option<i64>, app: Option<i64>, cause: &str) -> ApiResult<usize> {
    let batch = Uuid::new_v4();
    let mut tx = st.db.begin().await?;
    let rows: Vec<(i64, String, i64)> = sqlx::query_as(
        "UPDATE identity_grants g SET revoked_at = now() FROM identity_subjects j
         WHERE j.sub = g.sub AND g.revoked_at IS NULL AND ($3::bigint IS NULL OR j.app_id = $3)
           AND (($1::bigint IS NOT NULL AND j.user_id = $1) OR ($2::bigint IS NOT NULL AND j.test_user_id = $2))
         RETURNING g.id, g.sub, j.app_id",
    )
    .bind(user)
    .bind(tester)
    .bind(app)
    .fetch_all(&mut *tx)
    .await?;
    for (gid, sub, app_id) in &rows {
        close_sessions(&mut tx, *gid).await?;
        enqueue_logout(&mut tx, *app_id, user, sub, cause, batch).await?;
    }
    tx.commit().await?;
    for (_, _, app_id) in &rows {
        history(st, *app_id, user, tester, None, if cause == "global" { "disconnect_all" } else { "revoked" }, &[]).await?;
    }
    Ok(rows.len())
}

async fn enqueue_logout(tx: &mut sqlx::Transaction<'_, sqlx::Postgres>, app: i64, user: Option<i64>, sub: &str, cause: &str, batch: Uuid) -> ApiResult<()> {
    sqlx::query(
        "INSERT INTO identity_events (app_id, user_id, kind, cause, batch, sub, status, done_at)
         SELECT id, $2, 'logout', $3, $4, $5, CASE WHEN logout_tested_at IS NULL THEN 'unsupported' ELSE 'pending' END, CASE WHEN logout_tested_at IS NULL THEN now() END
         FROM identity_apps WHERE id = $1",
    )
    .bind(app)
    .bind(user)
    .bind(cause)
    .bind(batch)
    .bind(sub)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Compte suspendu : ses sessions sur les sites sont fermées. Les accords restent, pour la fin de la suspension.
pub async fn suspend_user(st: &AppState, user_id: i64) -> ApiResult<()> {
    let batch = Uuid::new_v4();
    let mut tx = st.db.begin().await?;
    let rows: Vec<(i64, String, i64)> = sqlx::query_as("SELECT g.id, g.sub, j.app_id FROM identity_grants g JOIN identity_subjects j ON j.sub = g.sub WHERE j.user_id = $1 AND g.revoked_at IS NULL")
        .bind(user_id)
        .fetch_all(&mut *tx)
        .await?;
    for (gid, sub, app) in rows {
        close_sessions(&mut tx, gid).await?;
        enqueue_logout(&mut tx, app, Some(user_id), &sub, "suspended", batch).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Avant la suppression d'un compte : sites prévenus, applications du compte fermées. Les messages en
/// attente partent même après la suppression ; ils ne contiennent que l'identifiant propre au site.
pub async fn before_account_delete(st: &AppState, user_id: i64, erase: bool) -> ApiResult<()> {
    if erase {
        let apps: Vec<i64> = sqlx::query_scalar(
            "SELECT j.app_id FROM identity_subjects j JOIN identity_apps a ON a.id = j.app_id WHERE j.user_id = $1 AND a.status = 'active' AND a.erasure_tested_at IS NOT NULL
             AND NOT EXISTS(SELECT 1 FROM identity_erasures e WHERE e.app_id = j.app_id AND e.sub = j.sub AND e.finished_at IS NULL)",
        )
        .bind(user_id)
        .fetch_all(&st.db)
        .await?;
        for a in apps {
            create_erasure(st, a, Some(user_id), None).await?;
        }
    }
    revoke(st, Some(user_id), None, None, "account_deleted").await?;
    let owned: Vec<i64> = sqlx::query_scalar("SELECT id FROM identity_apps WHERE owner_id = $1 AND status <> 'deleted'").bind(user_id).fetch_all(&st.db).await?;
    for id in owned {
        delete_app(st, id).await?;
    }
    Ok(())
}

/// Supprime une application : accès coupés, adresses et identifiants effacés. La ligne reste, sans secret,
/// pour que l'historique et les demandes de suppression des personnes gardent un nom.
pub(super) async fn delete_app(st: &AppState, app: i64) -> ApiResult<()> {
    let mut tx = st.db.begin().await?;
    sqlx::query(
        "UPDATE identity_apps SET status = 'deleted', secret_hash = '', verified = FALSE, owner_id = NULL, logout_url = NULL, logout_tested_at = NULL, erasure_url = NULL, erasure_tested_at = NULL WHERE id = $1",
    )
    .bind(app)
    .execute(&mut *tx)
    .await?;
    for sql in [
        "DELETE FROM identity_redirects WHERE app_id = $1",
        "DELETE FROM identity_subjects WHERE app_id = $1",
        "DELETE FROM identity_test_users WHERE app_id = $1",
        "UPDATE identity_events SET status = 'no_response', done_at = now() WHERE app_id = $1 AND status = 'pending'",
        "UPDATE identity_erasures SET status = 'no_response', finished_at = now() WHERE app_id = $1 AND finished_at IS NULL",
    ] {
        sqlx::query(sql).bind(app).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(())
}

// ------------------------------------------------------------------ Consultation

/// État du système pour ce compte, sites connectés, demandes en cours et réponses à la dernière déconnexion globale.
pub async fn overview(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    person(&st, &u).await?;
    let sites: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(x ORDER BY x.active DESC, x.last_used DESC), '[]') FROM (
            SELECT a.id, a.name, a.website, a.logo_url, a.verified, a.status, g.revoked_at IS NULL AND NOT coalesce(g.expires_at <= now(), false) AS active,
                   g.expires_at, g.last_used, coalesce(p.name, CASE WHEN g.profile_id IS NULL THEN 'Profil principal' ELSE 'Profil supprimé' END) AS profile
            FROM identity_subjects j JOIN identity_apps a ON a.id = j.app_id
            JOIN LATERAL (SELECT * FROM identity_grants WHERE sub = j.sub ORDER BY id DESC LIMIT 1) g ON TRUE
            LEFT JOIN user_profiles p ON p.id = g.profile_id WHERE j.user_id = $1) x",
    )
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    let last: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('name', a.name, 'status', e.status, 'at', e.created_at) ORDER BY a.name), '[]') FROM identity_events e JOIN identity_apps a ON a.id = e.app_id
         WHERE e.batch = (SELECT batch FROM identity_events WHERE user_id = $1 AND cause = 'global' ORDER BY id DESC LIMIT 1)",
    )
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    let erasures: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('ref', 'VX-' || (1000 + e.id), 'app_id', a.id, 'name', a.name, 'status', e.status, 'at', e.created_at) ORDER BY e.id DESC), '[]')
         FROM identity_erasures e JOIN identity_apps a ON a.id = e.app_id WHERE e.user_id = $1",
    )
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(json!({"member": is_member(&st, u.id).await?, "sites": sites, "last_disconnect": last, "erasures": erasures})))
}

pub async fn site(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    person(&st, &u).await?;
    let v: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id', a.id, 'name', a.name, 'website', a.website, 'privacy_url', a.privacy_url, 'logo_url', a.logo_url, 'verified', a.verified, 'status', a.status,
            'can_erase', a.erasure_tested_at IS NOT NULL AND a.status = 'active',
            'grant', (SELECT jsonb_build_object('profile_id', g.profile_id, 'scopes', g.scopes, 'asked', g.asked, 'duration', g.duration, 'expires_at', g.expires_at)
                      FROM identity_grants g WHERE g.sub = j.sub AND g.revoked_at IS NULL AND NOT coalesce(g.expires_at <= now(), false)),
            'profiles', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'label', p.name, 'name', coalesce(p.display_name, (SELECT username FROM users WHERE id = $1)), 'avatar_url', p.avatar_url) ORDER BY p.active DESC, p.id), '[]') FROM user_profiles p WHERE p.user_id = $1),
            'erasure', (SELECT jsonb_build_object('ref', 'VX-' || (1000 + e.id), 'status', e.status, 'reason', e.reason, 'created_at', e.created_at, 'received_at', e.received_at, 'finished_at', e.finished_at, 'deadline', e.deadline)
                        FROM identity_erasures e WHERE e.app_id = a.id AND e.user_id = $1 ORDER BY e.id DESC LIMIT 1),
            'history', (SELECT coalesce(jsonb_agg(jsonb_build_object('action', h.action, 'data', h.data, 'at', h.created_at) ORDER BY h.id DESC), '[]')
                        FROM (SELECT * FROM identity_history WHERE user_id = $1 AND app_id = a.id ORDER BY id DESC LIMIT 100) h))
         FROM identity_subjects j JOIN identity_apps a ON a.id = j.app_id WHERE j.user_id = $1 AND a.id = $2",
    )
    .bind(u.id)
    .bind(id)
    .fetch_optional(&st.db)
    .await?;
    if let Some(v) = v {
        return Ok(Json(v));
    }
    // Site supprimé : il reste l'historique et le suivi.
    Err(AppError::not_found("Site introuvable"))
}

#[derive(Deserialize)]
pub struct SiteEdit {
    scopes: Vec<String>,
    profile_id: Option<i64>,
    /// Absente : la durée ne change pas.
    duration: Option<String>,
}

pub async fn update_site(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<SiteEdit>) -> ApiResult<Json<Value>> {
    person(&st, &u).await?;
    let end = r.duration.as_deref().map(duration_sql).transpose()?;
    let chosen = super::protocol::own_profile(&st, u.id, r.profile_id).await?;
    let mut tx = st.db.begin().await?;
    let g: Option<(i64, Vec<String>, Option<i64>)> = sqlx::query_as(
        "SELECT g.id, g.asked, g.profile_id FROM identity_grants g JOIN identity_subjects j ON j.sub = g.sub WHERE j.user_id = $1 AND j.app_id = $2 AND g.revoked_at IS NULL AND NOT coalesce(g.expires_at <= now(), false) FOR UPDATE OF g",
    )
    .bind(u.id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let (gid, asked, profile) = g.ok_or_else(|| AppError::not_found("Aucun accord en cours avec ce site"))?;
    if r.scopes.iter().any(|s| !asked.contains(s)) {
        return Err(AppError::bad_request("Cette information n'a pas été demandée par ce site"));
    }
    let mut scopes = r.scopes.clone();
    scopes.sort();
    scopes.dedup();
    let set_end = end.map(|e| format!(", expires_at = {e}")).unwrap_or_default();
    sqlx::query(&format!("UPDATE identity_grants SET scopes = $2, profile_id = $3, duration = coalesce($4, duration){set_end} WHERE id = $1"))
        .bind(gid)
        .bind(&scopes)
        .bind(chosen)
        .bind(&r.duration)
        .execute(&mut *tx)
        .await?;
    if profile != chosen {
        close_sessions(&mut tx, gid).await?;
    }
    tx.commit().await?;
    history(&st, id, Some(u.id), None, None, "consent_changed", &scopes).await?;
    Ok(Json(json!({"ok": true})))
}

pub async fn revoke_site(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    person(&st, &u).await?;
    if revoke(&st, Some(u.id), None, Some(id), "revoked").await? == 0 {
        return Err(AppError::not_found("Aucun accord en cours avec ce site"));
    }
    Ok(Json(json!({"ok": true})))
}

pub async fn disconnect_all(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    person(&st, &u).await?;
    let n = revoke(&st, Some(u.id), None, None, "global").await?;
    Ok(Json(json!({"ok": true, "sites": n})))
}

pub(super) async fn revoke_all(st: &AppState, user: i64, cause: &str) -> ApiResult<usize> {
    revoke(st, Some(user), None, None, cause).await
}

pub(super) async fn revoke_tester(st: &AppState, app: i64, tester: i64) -> ApiResult<usize> {
    revoke(st, None, Some(tester), Some(app), "revoked").await
}

// ------------------------------------------------------------------ Suppression des données chez un site

pub(super) async fn create_erasure(st: &AppState, app: i64, user: Option<i64>, tester: Option<i64>) -> ApiResult<i64> {
    let mut tx = st.db.begin().await?;
    let row: Option<(String, bool)> = sqlx::query_as(
        "SELECT j.sub, a.erasure_tested_at IS NOT NULL AND a.status = 'active' FROM identity_subjects j JOIN identity_apps a ON a.id = j.app_id
         WHERE j.app_id = $1 AND (($2::bigint IS NOT NULL AND j.user_id = $2) OR ($3::bigint IS NOT NULL AND j.test_user_id = $3))",
    )
    .bind(app)
    .bind(user)
    .bind(tester)
    .fetch_optional(&mut *tx)
    .await?;
    let (sub, ok) = row.ok_or_else(|| AppError::not_found("Vous ne vous êtes jamais connecté à ce site"))?;
    if !ok {
        return Err(AppError::bad_request("Ce site ne reçoit pas les demandes de Zouplin : écrivez-lui depuis sa page de confidentialité"));
    }
    let id: Option<i64> = sqlx::query_scalar("INSERT INTO identity_erasures (app_id, user_id, sub) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id").bind(app).bind(user).bind(&sub).fetch_optional(&mut *tx).await?;
    let id = id.ok_or_else(|| AppError::conflict("Une demande est déjà en cours pour ce site"))?;
    sqlx::query("INSERT INTO identity_events (app_id, user_id, kind, cause, sub, erasure_id) VALUES ($1,$2,'erasure','request',$3,$4)").bind(app).bind(user).bind(&sub).bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    history(st, app, user, tester, None, "erasure_requested", &[]).await?;
    Ok(id)
}

#[derive(Deserialize)]
pub struct EraseReq {
    /// Retirer aussi l'accès : action séparée, seulement si la personne l'a cochée.
    #[serde(default)]
    revoke: bool,
}

pub async fn request_erasure(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<EraseReq>) -> ApiResult<Json<Value>> {
    person(&st, &u).await?;
    st.actions.check(&st.db, u.id, "identity_erasure")?;
    let eid = create_erasure(&st, id, Some(u.id), None).await?;
    if r.revoke {
        revoke(&st, Some(u.id), None, Some(id), "revoked").await?;
    }
    Ok(Json(json!({"ref": erasure_ref(eid)})))
}

#[derive(Deserialize)]
pub struct ReportReq {
    reason: String,
    #[serde(default)]
    details: String,
}

/// Même table et même suivi que les autres signalements. Possible avant toute connexion au site.
pub async fn report(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<ReportReq>) -> ApiResult<Json<Value>> {
    person(&st, &u).await?;
    st.actions.check(&st.db, u.id, "report")?;
    let reason = r.reason.trim();
    if reason.is_empty() || reason.len() > 200 || r.details.len() > 4000 {
        return Err(AppError::bad_request("Motif invalide"));
    }
    let rid: Option<i64> = sqlx::query_scalar(
        "INSERT INTO reports (reporter_id, target_type, target_id, reason, details) SELECT $1, 'app', id, $3, $4 FROM identity_apps WHERE id = $2 AND status <> 'deleted' RETURNING id",
    )
    .bind(u.id)
    .bind(id)
    .bind(reason)
    .bind(&r.details)
    .fetch_optional(&st.db)
    .await?;
    let rid = rid.ok_or_else(|| AppError::not_found("Site introuvable"))?;
    st.hub.send_user(OWNER_ID, &json!({"t": "ADMIN_REPORT", "d": {"id": rid}}));
    Ok(Json(json!({"id": rid})))
}

/// Données d'Identity dans l'archive « Mes données ».
pub async fn export(st: &AppState, user_id: i64) -> ApiResult<Value> {
    Ok(sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'sites', (SELECT coalesce(jsonb_agg(jsonb_build_object('site', a.name, 'website', a.website, 'sub', j.sub, 'scopes', g.scopes, 'created_at', g.created_at, 'expires_at', g.expires_at, 'revoked_at', g.revoked_at)), '[]')
                      FROM identity_subjects j JOIN identity_apps a ON a.id = j.app_id JOIN identity_grants g ON g.sub = j.sub WHERE j.user_id = $1),
            'history', (SELECT coalesce(jsonb_agg(jsonb_build_object('site', a.name, 'action', h.action, 'data', h.data, 'at', h.created_at) ORDER BY h.id), '[]') FROM identity_history h JOIN identity_apps a ON a.id = h.app_id WHERE h.user_id = $1),
            'erasure_requests', (SELECT coalesce(jsonb_agg(jsonb_build_object('site', a.name, 'status', e.status, 'reason', e.reason, 'created_at', e.created_at, 'finished_at', e.finished_at)), '[]') FROM identity_erasures e JOIN identity_apps a ON a.id = e.app_id WHERE e.user_id = $1),
            'applications', (SELECT coalesce(jsonb_agg(to_jsonb(a) - 'secret_hash'), '[]') FROM identity_apps a WHERE a.owner_id = $1))",
    )
    .bind(user_id)
    .fetch_one(&st.db)
    .await?)
}

/// Rappels (15 et 25 jours), demandes sans réponse après 30 jours, ménage.
pub(super) async fn housekeeping(st: &AppState) -> ApiResult<()> {
    sqlx::query(
        "WITH r AS (UPDATE identity_erasures SET reminders = reminders + 1
                    WHERE finished_at IS NULL AND ((reminders = 0 AND created_at < now() - interval '15 days') OR (reminders = 1 AND created_at < now() - interval '25 days'))
                    RETURNING id, app_id, user_id, sub)
         INSERT INTO identity_events (app_id, user_id, kind, cause, sub, erasure_id) SELECT app_id, user_id, 'erasure', 'reminder', sub, id FROM r",
    )
    .execute(&st.db)
    .await?;
    let late: Vec<(i64, Option<i64>, String)> = sqlx::query_as(
        "UPDATE identity_erasures e SET status = 'no_response', finished_at = now() FROM identity_apps a WHERE a.id = e.app_id AND e.finished_at IS NULL AND e.deadline < now() RETURNING e.id, e.user_id, a.name",
    )
    .fetch_all(&st.db)
    .await?;
    for (id, user, name) in late {
        notify_user(st, user, &format!("{name} n'a pas répondu à votre demande de suppression {}", erasure_ref(id))).await;
    }
    for sql in [
        "DELETE FROM identity_codes WHERE expires_at < now() - interval '1 day'",
        "DELETE FROM identity_tokens WHERE expires_at < now() - interval '1 day'",
        "DELETE FROM identity_sessions WHERE expires_at < now() - interval '30 days'",
        "DELETE FROM identity_history WHERE created_at < now() - interval '12 months'",
        "DELETE FROM identity_events WHERE status <> 'pending' AND created_at < now() - interval '12 months'",
    ] {
        sqlx::query(sql).execute(&st.db).await?;
    }
    Ok(())
}
