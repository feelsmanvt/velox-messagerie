//! OpenID Connect : parcours avec code et PKCE (S256), jetons opaques, profil limité à l'accord.

use axum::{
    extract::{Form, Path, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use base64::{engine::general_purpose::STANDARD, engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::*;
use crate::{auth, security};

const CODE_SECS: f64 = 60.0;
const ACCESS_SECS: i64 = 900;
const ID_TOKEN_SECS: i64 = 300;

fn no_store(mut r: Response) -> Response {
    r.headers_mut().insert(header::CACHE_CONTROL, header::HeaderValue::from_static("no-store"));
    r
}

/// Erreur au format OAuth 2.0 (RFC 6749).
fn oauth_err(status: StatusCode, code: &str, desc: &str) -> Response {
    let mut r = (status, Json(json!({"error": code, "error_description": desc}))).into_response();
    if status == StatusCode::UNAUTHORIZED {
        let v = if code == "invalid_client" { "Basic realm=\"Zouplin Connect\"".to_string() } else { format!("Bearer error=\"{code}\"") };
        if let Ok(v) = v.parse() {
            r.headers_mut().insert(header::WWW_AUTHENTICATE, v);
        }
    }
    no_store(r)
}

pub async fn discovery(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    all_keys()?;
    let iss = issuer(&st);
    let mut scopes = vec!["openid", "profile"];
    scopes.extend(OPTIONAL);
    Ok(Json(json!({
        "issuer": iss,
        "authorization_endpoint": format!("{iss}{AUTHORIZE_PATH}"),
        "token_endpoint": format!("{iss}/api/oauth/token"),
        "userinfo_endpoint": format!("{iss}/api/oauth/userinfo"),
        "jwks_uri": format!("{iss}/api/oauth/jwks"),
        "revocation_endpoint": format!("{iss}/api/oauth/revoke"),
        "scopes_supported": scopes,
        "response_types_supported": ["code"],
        "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "subject_types_supported": ["pairwise"],
        "id_token_signing_alg_values_supported": ["RS256"],
        "token_endpoint_auth_methods_supported": ["client_secret_basic", "client_secret_post"],
        "revocation_endpoint_auth_methods_supported": ["client_secret_basic", "client_secret_post"],
        "code_challenge_methods_supported": ["S256"],
        "claims_supported": ["sub", "iss", "aud", "exp", "iat", "auth_time", "nonce", "sid", "amr", "name", "picture", "preferred_username", "email", "email_verified", "bio", "banner", "badges", "achievements", "member_since"],
        "prompt_values_supported": ["none", "login", "consent"],
        "authorization_response_iss_parameter_supported": true,
        "backchannel_logout_supported": true,
        "backchannel_logout_session_supported": false,
        "request_parameter_supported": false,
        "request_uri_parameter_supported": false,
        "service_documentation": format!("{iss}/docs/identity.html"),
    })))
}

pub async fn jwks() -> ApiResult<Json<Value>> {
    Ok(Json(json!({"keys": all_keys()?.iter().map(|k| k.jwk().clone()).collect::<Vec<_>>()})))
}

// ------------------------------------------------------------------ Page d'accord

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Params {
    client_id: String,
    redirect_uri: String,
    response_type: String,
    response_mode: String,
    scope: String,
    state: Option<String>,
    nonce: Option<String>,
    code_challenge: String,
    code_challenge_method: String,
    prompt: String,
    max_age: Option<String>,
    request: Option<String>,
    request_uri: Option<String>,
}

struct Valid {
    app: App,
    optional: Vec<String>,
}

/// Demande refusée sans rien renvoyer au site : son adresse ou son identité n'est pas sûre.
fn blocked(m: &str) -> AppError {
    AppError::new(StatusCode::BAD_REQUEST, "identity_blocked", m)
}

fn back(st: &AppState, p: &Params, pairs: &[(&str, &str)]) -> ApiResult<Value> {
    let mut u = url::Url::parse(&p.redirect_uri).map_err(|_| blocked("Adresse de retour invalide"))?;
    {
        let mut q = u.query_pairs_mut();
        for (k, v) in pairs {
            q.append_pair(k, v);
        }
        if let Some(s) = &p.state {
            q.append_pair("state", s);
        }
        q.append_pair("iss", &issuer(st));
    }
    Ok(json!({"redirect": u.as_str()}))
}

/// Vérifie le site, puis l'adresse de retour, puis le reste. Tant que l'adresse n'est pas reconnue,
/// aucune erreur n'est renvoyée vers elle.
async fn validate(st: &AppState, p: &Params) -> ApiResult<Result<Valid, Value>> {
    all_keys()?;
    let app = app_by_client(st, &p.client_id).await?.ok_or_else(|| blocked("Ce site n'est pas enregistré sur Zouplin Connect"))?;
    let known: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM identity_redirects WHERE app_id = $1 AND uri = $2)").bind(app.id).bind(&p.redirect_uri).fetch_one(&st.db).await?;
    if !known {
        return Err(blocked("L'adresse de retour n'est pas celle déclarée par ce site"));
    }
    // `localhost` ne sert qu'aux essais du développeur.
    if !app.test_mode && p.redirect_uri.starts_with("http://") {
        return Err(blocked("L'adresse de retour de ce site n'est pas protégée par HTTPS"));
    }
    if app.status != "active" {
        return Err(blocked("Ce site a été suspendu par l'équipe Zouplin"));
    }
    let owner_ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM users WHERE id = $1 AND NOT coalesce(GREATEST(banned_until, paused_until) > now(), false))").bind(app.owner_id).fetch_one(&st.db).await?;
    if !owner_ok {
        return Err(blocked("Le responsable de ce site n'a plus de compte Zouplin actif"));
    }
    if p.state.as_ref().is_some_and(|s| s.len() > 2000) {
        return Err(blocked("Demande trop longue"));
    }
    let fail = |code: &str, desc: &str| back(st, p, &[("error", code), ("error_description", desc)]).map(Err);
    if p.request.is_some() {
        return fail("request_not_supported", "request is not supported");
    }
    if p.request_uri.is_some() {
        return fail("request_uri_not_supported", "request_uri is not supported");
    }
    if p.response_type != "code" {
        return fail("unsupported_response_type", "only response_type=code is supported");
    }
    if !matches!(p.response_mode.as_str(), "" | "query") {
        return fail("invalid_request", "only response_mode=query is supported");
    }
    if p.code_challenge_method != "S256" || p.code_challenge.len() != 43 || B64.decode(&p.code_challenge).map(|b| b.len()) != Ok(32) {
        return fail("invalid_request", "PKCE with code_challenge_method=S256 is required");
    }
    if p.nonce.as_ref().is_some_and(|n| n.len() > 500) {
        return fail("invalid_request", "nonce is too long");
    }
    if p.max_age.as_ref().is_some_and(|m| m.parse::<u32>().is_err()) {
        return fail("invalid_request", "max_age must be a number of seconds");
    }
    let prompts: Vec<&str> = p.prompt.split_whitespace().collect();
    if prompts.iter().any(|x| !matches!(*x, "none" | "login" | "consent" | "select_account")) || (prompts.contains(&"none") && prompts.len() > 1) {
        return fail("invalid_request", "unsupported prompt value");
    }
    let asked: Vec<&str> = p.scope.split_whitespace().collect();
    if !asked.contains(&"openid") {
        return fail("invalid_scope", "scope must include openid");
    }
    let mut optional = Vec::new();
    for s in asked {
        if matches!(s, "openid" | "profile" | "offline_access") {
            continue;
        }
        if !OPTIONAL.contains(&s) || !app.scopes.iter().any(|x| x == s) {
            return fail("invalid_scope", "a requested scope is not enabled for this application");
        }
        if !optional.iter().any(|x| x == s) {
            optional.push(s.to_string());
        }
    }
    Ok(Ok(Valid { app, optional }))
}

#[derive(sqlx::FromRow)]
struct Grant {
    id: i64,
    profile_id: Option<i64>,
    scopes: Vec<String>,
    asked: Vec<String>,
}

const GRANT_OK: &str = "g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
    AND (g.profile_id IS NULL OR EXISTS(SELECT 1 FROM user_profiles p WHERE p.id = g.profile_id AND p.user_id = j.user_id))";

async fn valid_grant(st: &AppState, app_id: i64, user_id: i64) -> ApiResult<Option<Grant>> {
    Ok(sqlx::query_as(&format!(
        "SELECT g.id, g.profile_id, g.scopes, g.asked FROM identity_grants g JOIN identity_subjects j ON j.sub = g.sub WHERE j.app_id = $1 AND j.user_id = $2 AND {GRANT_OK}"
    ))
    .bind(app_id)
    .bind(user_id)
    .fetch_optional(&st.db)
    .await?)
}

struct Needs {
    /// "none", "code" (code à saisir) ou "setup" (2FA absente du compte).
    mfa: &'static str,
    password: bool,
    auth_time: DateTime<Utc>,
}

async fn needs(st: &AppState, u: &AuthUser, app: &App, p: &Params) -> ApiResult<Needs> {
    let (created, totp): (DateTime<Utc>, bool) =
        sqlx::query_as("SELECT s.created_at, u.totp_enabled FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1").bind(u.session_id).fetch_one(&st.db).await?;
    let too_old = p.max_age.as_ref().and_then(|m| m.parse::<i64>().ok()).is_some_and(|m| (Utc::now() - created).num_seconds() > m);
    Ok(Needs {
        mfa: if !app.require_mfa || app.test_mode || (totp && mfa_fresh(u)) { "none" } else if totp { "code" } else { "setup" },
        password: !app.test_mode && (too_old || p.prompt.split_whitespace().any(|x| x == "login")),
        auth_time: created,
    })
}

async fn access(st: &AppState, u: &AuthUser, app: &App) -> ApiResult<()> {
    person(st, u).await?;
    if app.test_mode && app.owner_id != Some(u.id) {
        return Err(blocked("Ce site est en cours d'essai : seul son développeur peut s'y connecter"));
    }
    if !is_member(st, u.id).await? {
        return Err(blocked("Zouplin Connect est en bêta privée : votre compte n'est pas encore invité"));
    }
    Ok(())
}

pub async fn prepare(State(st): State<AppState>, headers: HeaderMap, Json(p): Json<Params>) -> ApiResult<Json<Value>> {
    let v = match validate(&st, &p).await? {
        Ok(v) => v,
        Err(redirect) => return Ok(Json(redirect)),
    };
    let silent = p.prompt == "none";
    let user = match auth::bearer(&headers) {
        Some(t) => match auth::authenticate_token(&st, &t).await {
            Ok(u) => Some(u),
            Err(e) if e.status == StatusCode::UNAUTHORIZED => None,
            Err(e) => return Err(e),
        },
        None => None,
    };
    let Some(u) = user else {
        return Ok(Json(if silent { back(&st, &p, &[("error", "login_required")])? } else { json!({"app": v.app.public(), "login": true}) }));
    };
    if let Err(e) = access(&st, &u, &v.app).await {
        return if silent { Ok(Json(back(&st, &p, &[("error", "access_denied")])?)) } else { Err(e) };
    }
    let n = needs(&st, &u, &v.app, &p).await?;
    let grant = if v.app.test_mode { None } else { valid_grant(&st, v.app.id, u.id).await? };
    let known = grant.as_ref().is_some_and(|g| v.optional.iter().all(|s| g.asked.contains(s))) && !p.prompt.split_whitespace().any(|x| x == "consent");
    if silent {
        let err = if n.password { "login_required" } else if !known { "consent_required" } else if n.mfa != "none" { "interaction_required" } else { "" };
        if !err.is_empty() {
            return Ok(Json(back(&st, &p, &[("error", err)])?));
        }
        st.actions.check(&st.db, u.id, "identity_authorize")?;
        let g = grant.ok_or_else(AppError::internal)?;
        return Ok(Json(issue_code(&st, &p, &v, g.id, n.auth_time, v.app.require_mfa).await?));
    }
    let profiles: Value = sqlx::query_scalar(
        "SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'label', p.name, 'name', coalesce(p.display_name, u.username), 'avatar_url', p.avatar_url) ORDER BY p.active DESC, p.id)
                          FROM user_profiles p WHERE p.user_id = u.id),
                         jsonb_build_array(jsonb_build_object('id', NULL, 'label', 'Profil', 'name', coalesce(u.display_name, u.username), 'avatar_url', u.avatar_url)))
         FROM users u WHERE u.id = $1",
    )
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    let testers: Value = if v.app.test_mode {
        sqlx::query_scalar("SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'suspended', suspended) ORDER BY id), '[]') FROM identity_test_users WHERE app_id = $1").bind(v.app.id).fetch_one(&st.db).await?
    } else {
        json!([])
    };
    Ok(Json(json!({
        "app": v.app.public(), "username": u.username, "email": sqlx::query_scalar::<_, String>("SELECT email FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await?,
        "profiles": profiles, "testers": testers, "optional": v.optional, "known": known,
        "granted": grant.as_ref().map(|g| g.scopes.clone()).unwrap_or_default(),
        "profile_id": grant.as_ref().and_then(|g| g.profile_id),
        "mfa": n.mfa, "password": n.password,
    })))
}

#[derive(Deserialize)]
pub struct Decision {
    params: Params,
    allow: bool,
    /// Continuer avec l'accord déjà donné, sans rien changer.
    #[serde(default)]
    keep: bool,
    profile_id: Option<i64>,
    #[serde(default)]
    scopes: Vec<String>,
    #[serde(default)]
    duration: String,
    #[serde(default)]
    code: String,
    #[serde(default)]
    password: String,
    tester: Option<i64>,
}

/// Fin de l'accord en SQL. Seules ces durées existent : la valeur n'est jamais insérée telle quelle dans une requête.
pub(super) fn duration_sql(d: &str) -> ApiResult<&'static str> {
    Ok(match d {
        "hour" => "now() + interval '1 hour'",
        "week" => "now() + interval '7 days'",
        "month" => "now() + interval '30 days'",
        "year" => "now() + interval '1 year'",
        "forever" => "NULL::timestamptz",
        _ => return Err(AppError::bad_request("Durée invalide")),
    })
}

pub async fn decide(State(st): State<AppState>, u: AuthUser, Json(d): Json<Decision>) -> ApiResult<Json<Value>> {
    let v = match validate(&st, &d.params).await? {
        Ok(v) => v,
        Err(redirect) => return Ok(Json(redirect)),
    };
    access(&st, &u, &v.app).await?;
    if !d.allow {
        return Ok(Json(back(&st, &d.params, &[("error", "access_denied")])?));
    }
    st.actions.check(&st.db, u.id, "identity_authorize")?;
    let mut n = needs(&st, &u, &v.app, &d.params).await?;
    if n.password {
        let hash: String = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await?;
        // 403 et non 401 : la session Zouplin reste valable, l'interface ne doit pas déconnecter la personne.
        auth::check_own_password(&st, u.id, &d.password, &hash).map_err(|e| if e.status == StatusCode::UNAUTHORIZED { AppError::forbidden(e.message) } else { e })?;
        n.auth_time = Utc::now();
    }
    if n.mfa == "setup" {
        return Err(AppError::forbidden("Ce site exige la double authentification : activez-la d'abord dans Paramètres, Compte & sécurité"));
    }
    if n.mfa == "code" {
        auth::guarded_second_factor(&st, u.id, &d.code).await.map_err(|e| if e.status == StatusCode::UNAUTHORIZED { AppError::forbidden(e.message) } else { e })?;
        MFA_AT.insert(u.session_id, Instant::now());
    }

    // Mode test : une personne fictive, jamais le compte du développeur.
    if v.app.test_mode {
        let tid = d.tester.ok_or_else(|| AppError::bad_request("Choisissez un compte de test"))?;
        let suspended: bool = sqlx::query_scalar("SELECT suspended FROM identity_test_users WHERE id = $1 AND app_id = $2").bind(tid).bind(v.app.id).fetch_optional(&st.db).await?.ok_or_else(|| AppError::bad_request("Compte de test introuvable"))?;
        if suspended {
            return Ok(Json(back(&st, &d.params, &[("error", "access_denied"), ("error_description", "this test account is suspended")])?));
        }
        let scopes: Vec<String> = d.scopes.iter().filter(|s| v.optional.contains(s)).cloned().collect();
        let gid = save_grant(&st, &v, None, Some(tid), None, &scopes, "forever").await?.0;
        return Ok(Json(issue_code(&st, &d.params, &v, gid, Utc::now(), v.app.require_mfa).await?));
    }

    let existing = valid_grant(&st, v.app.id, u.id).await?;
    let gid = if d.keep {
        let g = existing.filter(|g| v.optional.iter().all(|s| g.asked.contains(s))).ok_or_else(|| AppError::conflict("Votre accord a changé : vérifiez les informations partagées"))?;
        if d.params.prompt.split_whitespace().any(|x| x == "consent") {
            return Err(AppError::bad_request("Ce site demande de confirmer les informations partagées"));
        }
        g.id
    } else {
        let profile = own_profile(&st, u.id, d.profile_id).await?;
        if d.scopes.iter().any(|s| !v.optional.contains(s)) {
            return Err(AppError::bad_request("Une information choisie n'a pas été demandée par ce site"));
        }
        let (gid, first) = save_grant(&st, &v, Some(u.id), None, profile, &d.scopes, &d.duration).await?;
        history(&st, v.app.id, Some(u.id), None, None, if existing.is_some() { "consent_changed" } else { "consent" }, &d.scopes).await?;
        if first {
            notify_user(&st, Some(u.id), &format!("Votre compte est maintenant relié à {} ({})", v.app.name, v.app.website)).await;
        }
        gid
    };
    Ok(Json(issue_code(&st, &d.params, &v, gid, n.auth_time, v.app.require_mfa).await?))
}

/// L'accord porte toujours sur un profil précis : sans choix, celui affiché en ce moment dans Zouplin.
/// Changer ensuite de profil dans Zouplin ne montre donc pas le nouveau aux sites déjà reliés.
pub(super) async fn own_profile(st: &AppState, user: i64, id: Option<i64>) -> ApiResult<Option<i64>> {
    let found: Option<i64> = sqlx::query_scalar("SELECT id FROM user_profiles WHERE user_id = $1 AND CASE WHEN $2::bigint IS NULL THEN active ELSE id = $2 END LIMIT 1").bind(user).bind(id).fetch_optional(&st.db).await?;
    if id.is_some() && found.is_none() {
        return Err(AppError::bad_request("Profil introuvable"));
    }
    Ok(found)
}

/// Enregistre l'accord ; renvoie (accord, première connexion à ce site).
async fn save_grant(st: &AppState, v: &Valid, user: Option<i64>, tester: Option<i64>, profile: Option<i64>, chosen: &[String], duration: &str) -> ApiResult<(i64, bool)> {
    let end = duration_sql(duration)?;
    let mut tx = st.db.begin().await?;
    let created = sqlx::query("INSERT INTO identity_subjects (sub, app_id, user_id, test_user_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING")
        .bind(crypto::random_token(24))
        .bind(v.app.id)
        .bind(user)
        .bind(tester)
        .execute(&mut *tx)
        .await?
        .rows_affected()
        == 1;
    // Verrou : deux accords donnés en même temps ne créent pas deux lignes actives.
    let sub: String = sqlx::query_scalar("SELECT sub FROM identity_subjects WHERE app_id = $1 AND user_id IS NOT DISTINCT FROM $2 AND test_user_id IS NOT DISTINCT FROM $3 FOR UPDATE")
        .bind(v.app.id)
        .bind(user)
        .bind(tester)
        .fetch_one(&mut *tx)
        .await?;
    let old: Option<(i64, bool, Vec<String>, Vec<String>, Option<i64>)> = sqlx::query_as(
        "SELECT id, coalesce(expires_at <= now(), false), scopes, asked, profile_id FROM identity_grants WHERE sub = $1 AND revoked_at IS NULL FOR UPDATE",
    )
    .bind(&sub)
    .fetch_optional(&mut *tx)
    .await?;
    let id = match old {
        Some((id, false, scopes, asked, old_profile)) => {
            // Les informations non demandées cette fois gardent leur réglage.
            let mut all: Vec<String> = scopes.into_iter().filter(|s| !v.optional.contains(s)).collect();
            all.extend(chosen.iter().cloned());
            let mut seen: Vec<String> = asked.into_iter().filter(|s| !v.optional.contains(s)).collect();
            seen.extend(v.optional.iter().cloned());
            if old_profile != profile {
                // Autre profil présenté : les sessions ouvertes sous l'ancien sont fermées.
                close_sessions(&mut tx, id).await?;
            }
            sqlx::query(&format!("UPDATE identity_grants SET profile_id = $2, scopes = $3, asked = $4, duration = $5, expires_at = {end}, last_used = now() WHERE id = $1"))
                .bind(id)
                .bind(profile)
                .bind(&all)
                .bind(&seen)
                .bind(duration)
                .execute(&mut *tx)
                .await?;
            id
        }
        other => {
            if let Some((id, ..)) = other {
                close_sessions(&mut tx, id).await?;
                sqlx::query("UPDATE identity_grants SET revoked_at = now() WHERE id = $1").bind(id).execute(&mut *tx).await?;
            }
            sqlx::query_scalar(&format!("INSERT INTO identity_grants (sub, profile_id, scopes, asked, duration, expires_at) VALUES ($1,$2,$3,$4,$5,{end}) RETURNING id"))
                .bind(&sub)
                .bind(profile)
                .bind(chosen)
                .bind(&v.optional)
                .bind(duration)
                .fetch_one(&mut *tx)
                .await?
        }
    };
    tx.commit().await?;
    Ok((id, created))
}

pub(super) async fn close_sessions(tx: &mut sqlx::Transaction<'_, sqlx::Postgres>, grant_id: i64) -> ApiResult<()> {
    sqlx::query("UPDATE identity_sessions SET revoked_at = now() WHERE grant_id = $1 AND revoked_at IS NULL").bind(grant_id).execute(&mut **tx).await?;
    // Les codes pas encore échangés ne doivent plus ouvrir de session.
    sqlx::query("UPDATE identity_codes SET used_at = now() WHERE grant_id = $1 AND used_at IS NULL").bind(grant_id).execute(&mut **tx).await?;
    Ok(())
}

pub(super) async fn history(st: &AppState, app: i64, user: Option<i64>, tester: Option<i64>, session: Option<Uuid>, action: &str, data: &[String]) -> ApiResult<()> {
    sqlx::query("INSERT INTO identity_history (app_id, user_id, test_user_id, session_id, action, data) VALUES ($1,$2,$3,$4,$5,$6)")
        .bind(app)
        .bind(user)
        .bind(tester)
        .bind(session)
        .bind(action)
        .bind(data)
        .execute(&st.db)
        .await?;
    Ok(())
}

async fn issue_code(st: &AppState, p: &Params, v: &Valid, grant_id: i64, auth_time: DateTime<Utc>, mfa: bool) -> ApiResult<Value> {
    let code = crypto::random_token(32);
    sqlx::query(
        "INSERT INTO identity_codes (code_hash, app_id, grant_id, redirect_uri, challenge, nonce, scopes, auth_time, mfa, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() + make_interval(secs => $10))",
    )
    .bind(crypto::sha256_hex(&code))
    .bind(v.app.id)
    .bind(grant_id)
    .bind(&p.redirect_uri)
    .bind(&p.code_challenge)
    .bind(&p.nonce)
    .bind(&v.optional)
    .bind(auth_time)
    .bind(mfa)
    .bind(CODE_SECS)
    .execute(&st.db)
    .await?;
    back(st, p, &[("code", &code)])
}

// ------------------------------------------------------------------ Authentification du site

fn form_decode(s: &str) -> String {
    url::form_urlencoded::parse(format!("v={}", s.replace('&', "%26")).as_bytes()).next().map(|(_, v)| v.into_owned()).unwrap_or_default()
}

/// Identifiant et secret du site, par en-tête Basic ou dans le corps, jamais les deux.
async fn client(st: &AppState, headers: &HeaderMap, id: &Option<String>, secret: &Option<String>) -> Result<App, Response> {
    let bad = || oauth_err(StatusCode::UNAUTHORIZED, "invalid_client", "client authentication failed");
    if !enabled() {
        return Err(oauth_err(StatusCode::NOT_FOUND, "temporarily_unavailable", "Zouplin Connect is disabled"));
    }
    let basic = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Basic "));
    let (cid, sec) = match (basic, secret) {
        (Some(_), Some(_)) => return Err(oauth_err(StatusCode::BAD_REQUEST, "invalid_request", "use only one client authentication method")),
        (Some(b), None) => {
            let raw = STANDARD.decode(b.trim()).ok().and_then(|v| String::from_utf8(v).ok()).ok_or_else(bad)?;
            let (a, b) = raw.split_once(':').ok_or_else(bad)?;
            let cid = form_decode(a);
            if id.as_ref().is_some_and(|i| *i != cid) {
                return Err(bad());
            }
            (cid, form_decode(b))
        }
        (None, Some(s)) => (id.clone().unwrap_or_default(), s.clone()),
        _ => return Err(bad()),
    };
    let app = app_by_client(st, &cid).await.map_err(IntoResponse::into_response)?.ok_or_else(bad)?;
    // Comparaison d'empreintes d'un secret aléatoire de 256 bits.
    if app.secret_hash != crypto::sha256_hex(&sec) {
        return Err(bad());
    }
    if app.status != "active" {
        return Err(oauth_err(StatusCode::UNAUTHORIZED, "invalid_client", "this application is suspended"));
    }
    Ok(app)
}

// ------------------------------------------------------------------ Jetons

#[derive(Deserialize)]
pub struct TokenReq {
    grant_type: String,
    code: Option<String>,
    redirect_uri: Option<String>,
    code_verifier: Option<String>,
    refresh_token: Option<String>,
    client_id: Option<String>,
    client_secret: Option<String>,
}

#[derive(sqlx::FromRow)]
pub(super) struct Live {
    id: Uuid,
    client_id: String,
    asked: Vec<String>,
    granted: Vec<String>,
    profile_id: Option<i64>,
    expires_at: DateTime<Utc>,
    auth_time: DateTime<Utc>,
    mfa: bool,
    nonce: Option<String>,
    sub: String,
    user_id: Option<i64>,
    test_user_id: Option<i64>,
}

impl Live {
    fn scopes(&self) -> Vec<String> {
        self.asked.iter().filter(|s| self.granted.contains(s)).cloned().collect()
    }
}

/// Session encore valable. Tout est relu à chaque usage : révocation, expiration, suspension du compte
/// ou du site et suppression du profil prennent effet dès la demande suivante.
async fn live(st: &AppState, session: Uuid) -> ApiResult<Option<Live>> {
    Ok(sqlx::query_as(&format!(
        "SELECT s.id, a.client_id, s.scopes AS asked, g.scopes AS granted, g.profile_id, LEAST(s.expires_at, coalesce(g.expires_at, s.expires_at)) AS expires_at,
                s.auth_time, s.mfa, s.nonce, j.sub, j.user_id, j.test_user_id
         FROM identity_sessions s JOIN identity_grants g ON g.id = s.grant_id JOIN identity_subjects j ON j.sub = g.sub JOIN identity_apps a ON a.id = j.app_id
         LEFT JOIN users u ON u.id = j.user_id LEFT JOIN identity_test_users t ON t.id = j.test_user_id
         WHERE s.id = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND {GRANT_OK} AND a.status = 'active'
           AND NOT coalesce(GREATEST(u.banned_until, u.paused_until) > now(), false) AND NOT coalesce(t.suspended, false) AND (j.test_user_id IS NULL OR a.test_mode)"
    ))
    .bind(session)
    .fetch_optional(&st.db)
    .await?)
}

/// Ferme la session d'un code ou d'un jeton utilisé deux fois : il a pu être volé.
async fn reuse(st: &AppState, app: &App, session: Uuid, what: &str) -> ApiResult<()> {
    sqlx::query("UPDATE identity_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL").bind(session).execute(&st.db).await?;
    security::log_event(&st.db, "identity_token_reuse", None, "", json!({"app": app.id, "what": what}));
    Ok(())
}

pub async fn token(State(st): State<AppState>, headers: HeaderMap, body: Result<Form<TokenReq>, axum::extract::rejection::FormRejection>) -> Response {
    let Ok(Form(r)) = body else { return oauth_err(StatusCode::BAD_REQUEST, "invalid_request", "form body expected, each parameter once") };
    let app = match client(&st, &headers, &r.client_id, &r.client_secret).await {
        Ok(a) => a,
        Err(e) => return e,
    };
    let res = match r.grant_type.as_str() {
        "authorization_code" => exchange(&st, &app, &r).await,
        "refresh_token" => refresh(&st, &app, &r).await,
        _ => return oauth_err(StatusCode::BAD_REQUEST, "unsupported_grant_type", "authorization_code or refresh_token expected"),
    };
    match res {
        Ok(Some(v)) => no_store(Json(v).into_response()),
        Ok(None) => oauth_err(StatusCode::BAD_REQUEST, "invalid_grant", "the code or token is invalid, expired, revoked or already used"),
        Err(e) => e.into_response(),
    }
}

#[derive(sqlx::FromRow)]
struct Code {
    grant_id: i64,
    redirect_uri: String,
    challenge: String,
    nonce: Option<String>,
    scopes: Vec<String>,
    auth_time: DateTime<Utc>,
    mfa: bool,
}

async fn exchange(st: &AppState, app: &App, r: &TokenReq) -> ApiResult<Option<Value>> {
    let (Some(code), Some(uri), Some(verifier)) = (&r.code, &r.redirect_uri, &r.code_verifier) else { return Ok(None) };
    let hash = crypto::sha256_hex(code);
    let mut tx = st.db.begin().await?;
    let c: Option<Code> = sqlx::query_as(
        "UPDATE identity_codes SET used_at = now() WHERE code_hash = $1 AND app_id = $2 AND used_at IS NULL AND expires_at > now()
         RETURNING grant_id, redirect_uri, challenge, nonce, scopes, auth_time, mfa",
    )
    .bind(&hash)
    .bind(app.id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(c) = c else {
        drop(tx);
        let used: Option<Option<Uuid>> = sqlx::query_scalar("SELECT session_id FROM identity_codes WHERE code_hash = $1 AND app_id = $2 AND used_at IS NOT NULL").bind(&hash).bind(app.id).fetch_optional(&st.db).await?;
        if let Some(Some(sid)) = used {
            reuse(st, app, sid, "code").await?;
        }
        return Ok(None);
    };
    let ok = (43..=128).contains(&verifier.len()) && B64.encode(Sha256::digest(verifier.as_bytes())) == c.challenge && *uri == c.redirect_uri;
    if !ok {
        // Le code est consommé : on ne peut pas essayer plusieurs preuves.
        tx.commit().await?;
        return Ok(None);
    }
    let sid = Uuid::new_v4();
    // FOR SHARE : une révocation simultanée passe avant ou après, jamais au milieu.
    let grant: Option<i64> = sqlx::query_scalar("SELECT id FROM identity_grants WHERE id = $1 AND revoked_at IS NULL FOR SHARE").bind(c.grant_id).fetch_optional(&mut *tx).await?;
    if grant.is_none() {
        tx.commit().await?;
        return Ok(None);
    }
    sqlx::query(
        "INSERT INTO identity_sessions (id, grant_id, scopes, auth_time, mfa, nonce, expires_at) SELECT $1, g.id, $3, $4, $5, $6,
            LEAST(now() + make_interval(secs => $7), coalesce(g.expires_at, 'infinity')) FROM identity_grants g WHERE g.id = $2",
    )
    .bind(sid)
    .bind(c.grant_id)
    .bind(&c.scopes)
    .bind(c.auth_time)
    .bind(c.mfa)
    .bind(&c.nonce)
    .bind(app.session_secs as f64)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE identity_codes SET session_id = $2 WHERE code_hash = $1").bind(&hash).bind(sid).execute(&mut *tx).await?;
    sqlx::query("UPDATE identity_grants SET last_used = now() WHERE id = $1").bind(c.grant_id).execute(&mut *tx).await?;
    tx.commit().await?;
    let Some(l) = live(st, sid).await? else { return Ok(None) };
    history(st, app.id, l.user_id, l.test_user_id, Some(sid), "login", &[]).await?;
    Ok(Some(tokens(st, &l, true).await?))
}

async fn refresh(st: &AppState, app: &App, r: &TokenReq) -> ApiResult<Option<Value>> {
    let Some(tok) = &r.refresh_token else { return Ok(None) };
    let hash = crypto::sha256_hex(tok);
    const MINE: &str = "s.id = t.session_id AND g.id = s.grant_id AND j.sub = g.sub AND j.app_id = $2";
    let sid: Option<Uuid> = sqlx::query_scalar(&format!(
        "UPDATE identity_tokens t SET used_at = now() FROM identity_sessions s, identity_grants g, identity_subjects j
         WHERE t.token_hash = $1 AND t.kind = 'refresh' AND t.used_at IS NULL AND t.expires_at > now() AND {MINE} RETURNING t.session_id"
    ))
    .bind(&hash)
    .bind(app.id)
    .fetch_optional(&st.db)
    .await?;
    let Some(sid) = sid else {
        let used: Option<Uuid> = sqlx::query_scalar(&format!(
            "SELECT t.session_id FROM identity_tokens t, identity_sessions s, identity_grants g, identity_subjects j WHERE t.token_hash = $1 AND t.kind = 'refresh' AND t.used_at IS NOT NULL AND {MINE}"
        ))
        .bind(&hash)
        .bind(app.id)
        .fetch_optional(&st.db)
        .await?;
        if let Some(sid) = used {
            reuse(st, app, sid, "refresh_token").await?;
        }
        return Ok(None);
    };
    match live(st, sid).await? {
        Some(l) => Ok(Some(tokens(st, &l, false).await?)),
        None => Ok(None),
    }
}

async fn tokens(st: &AppState, l: &Live, first: bool) -> ApiResult<Value> {
    let (access, refresh) = (crypto::random_token(32), crypto::random_token(32));
    let now = Utc::now();
    let access_end = (now + chrono::Duration::seconds(ACCESS_SECS)).min(l.expires_at);
    sqlx::query("INSERT INTO identity_tokens (token_hash, session_id, kind, expires_at) VALUES ($1,$2,'access',$3), ($4,$2,'refresh',$5)")
        .bind(crypto::sha256_hex(&access))
        .bind(l.id)
        .bind(access_end)
        .bind(crypto::sha256_hex(&refresh))
        .bind(l.expires_at)
        .execute(&st.db)
        .await?;
    let mut claims = json!({
        "iss": issuer(st), "sub": l.sub, "aud": l.client_id, "iat": now.timestamp(), "exp": now.timestamp() + ID_TOKEN_SECS,
        "auth_time": l.auth_time.timestamp(), "sid": l.id, "at_hash": B64.encode(&Sha256::digest(access.as_bytes())[..16]),
    });
    if l.mfa {
        claims["amr"] = json!(["pwd", "otp", "mfa"]);
    }
    if let (true, Some(n)) = (first, &l.nonce) {
        claims["nonce"] = json!(n);
    }
    let mut scope = vec!["openid".to_string(), "profile".to_string()];
    scope.extend(l.scopes());
    Ok(json!({
        "access_token": access, "token_type": "Bearer", "expires_in": (access_end - now).num_seconds(),
        "refresh_token": refresh, "id_token": signer()?.sign("JWT", &claims)?, "scope": scope.join(" "),
        "session_expires_at": l.expires_at.timestamp(),
    }))
}

// ------------------------------------------------------------------ Profil transmis

pub async fn userinfo(State(st): State<AppState>, headers: HeaderMap) -> Response {
    let deny = || oauth_err(StatusCode::UNAUTHORIZED, "invalid_token", "the access token is invalid, expired or revoked");
    if !enabled() {
        return oauth_err(StatusCode::NOT_FOUND, "temporarily_unavailable", "Zouplin Connect is disabled");
    }
    let Some(tok) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")) else { return deny() };
    let res: ApiResult<Option<Value>> = async {
        let sid: Option<Uuid> = sqlx::query_scalar("SELECT session_id FROM identity_tokens WHERE token_hash = $1 AND kind = 'access' AND expires_at > now()").bind(crypto::sha256_hex(tok.trim())).fetch_optional(&st.db).await?;
        let Some(sid) = sid else { return Ok(None) };
        let Some(l) = live(&st, sid).await? else { return Ok(None) };
        Ok(Some(claims(&st, &l).await?))
    }
    .await;
    match res {
        Ok(Some(v)) => no_store(Json(v).into_response()),
        Ok(None) => deny(),
        Err(e) => e.into_response(),
    }
}

async fn claims(st: &AppState, l: &Live) -> ApiResult<Value> {
    let scopes = l.scopes();
    let has = |s: &str| scopes.iter().any(|x| x == s);
    let all: Value = if let Some(tid) = l.test_user_id {
        sqlx::query_scalar("SELECT profile || jsonb_build_object('name', name) FROM identity_test_users WHERE id = $1").bind(tid).fetch_one(&st.db).await?
    } else {
        // Le profil choisi n'emprunte rien aux autres : sans nom affiché, c'est le pseudo, comme dans le choix proposé.
        sqlx::query_scalar(
            "SELECT jsonb_build_object(
                'name', CASE WHEN p.id IS NULL THEN coalesce(u.display_name, u.username) ELSE coalesce(p.display_name, u.username) END,
                'picture', CASE WHEN p.id IS NULL THEN u.avatar_url ELSE p.avatar_url END,
                'banner', CASE WHEN p.id IS NULL THEN u.banner_url ELSE p.banner_url END,
                'bio', CASE WHEN p.id IS NULL THEN u.bio ELSE p.bio END,
                'username', u.username, 'email', u.email, 'email_verified', u.email_verified, 'member_since', to_char(u.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'),
                'badges', to_jsonb(array_remove(ARRAY[CASE WHEN u.id = 1 THEN 'owner' END, CASE WHEN u.supporter_since IS NOT NULL THEN 'supporter' END, CASE WHEN u.tester THEN 'tester' END, u.staff_role], NULL)),
                'achievements', (SELECT coalesce(jsonb_agg(a.code ORDER BY a.unlocked_at), '[]') FROM achievements a WHERE a.user_id = u.id))
             FROM users u LEFT JOIN user_profiles p ON p.id = $2 AND p.user_id = u.id WHERE u.id = $1",
        )
        .bind(l.user_id)
        .bind(l.profile_id)
        .fetch_one(&st.db)
        .await?
    };
    let abs = |v: &Value| v.as_str().map(|s| if s.starts_with('/') { json!(format!("{}{s}", issuer(st))) } else { json!(s) }).unwrap_or(Value::Null);
    let mut out = json!({"sub": l.sub, "name": all["name"]});
    let mut sent = vec!["name".to_string()];
    let pic = abs(&all["picture"]);
    if !pic.is_null() {
        out["picture"] = pic;
        sent.push("picture".into());
    }
    if has("username") {
        out["preferred_username"] = all["username"].clone();
    }
    if has("banner") {
        out["banner"] = abs(&all["banner"]);
    }
    if has("email") {
        out["email"] = all["email"].clone();
        out["email_verified"] = json!(all["email_verified"] == true);
    }
    if has("achievements") && l.user_id.is_some() {
        let codes: Vec<&str> = all["achievements"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
        out["achievements"] = json!(crate::users::ACHIEVEMENTS.iter().filter(|a| codes.contains(&a.0)).map(|a| json!({"code": a.0, "name": a.1})).collect::<Vec<_>>());
    } else if has("achievements") {
        out["achievements"] = all["achievements"].clone();
    }
    for s in ["bio", "badges", "member_since"] {
        if has(s) {
            out[s] = all[s].clone();
        }
    }
    sent.extend(scopes);
    // Historique : noms des informations réellement transmises pendant cette session.
    sqlx::query("UPDATE identity_history SET data = (SELECT array_agg(DISTINCT x) FROM unnest(data || $2::text[]) x) WHERE session_id = $1 AND action = 'login' AND NOT data @> $2::text[]")
        .bind(l.id)
        .bind(&sent)
        .execute(&st.db)
        .await?;
    Ok(out)
}

// ------------------------------------------------------------------ Révocation et suppression, côté site

#[derive(Deserialize)]
pub struct RevokeReq {
    token: Option<String>,
    client_id: Option<String>,
    client_secret: Option<String>,
}

/// RFC 7009 : ferme la session du jeton s'il appartient à ce site. La réponse ne dit pas s'il existait.
pub async fn revoke(State(st): State<AppState>, headers: HeaderMap, body: Result<Form<RevokeReq>, axum::extract::rejection::FormRejection>) -> Response {
    let Ok(Form(r)) = body else { return oauth_err(StatusCode::BAD_REQUEST, "invalid_request", "form body expected") };
    let app = match client(&st, &headers, &r.client_id, &r.client_secret).await {
        Ok(a) => a,
        Err(e) => return e,
    };
    let Some(tok) = r.token else { return oauth_err(StatusCode::BAD_REQUEST, "invalid_request", "token is required") };
    let done = sqlx::query(
        "UPDATE identity_sessions s SET revoked_at = now() FROM identity_tokens t, identity_grants g, identity_subjects j
         WHERE t.token_hash = $1 AND s.id = t.session_id AND g.id = s.grant_id AND j.sub = g.sub AND j.app_id = $2 AND s.revoked_at IS NULL",
    )
    .bind(crypto::sha256_hex(tok))
    .bind(app.id)
    .execute(&st.db)
    .await;
    match done {
        Ok(_) => no_store(StatusCode::OK.into_response()),
        Err(e) => AppError::from(e).into_response(),
    }
}

#[derive(Deserialize)]
pub struct ErasureAnswer {
    status: String,
    #[serde(default)]
    reason: String,
    client_id: Option<String>,
    client_secret: Option<String>,
}

pub async fn erasure_answer(State(st): State<AppState>, headers: HeaderMap, Path(reference): Path<String>, body: Result<Form<ErasureAnswer>, axum::extract::rejection::FormRejection>) -> Response {
    let Ok(Form(r)) = body else { return oauth_err(StatusCode::BAD_REQUEST, "invalid_request", "form body expected") };
    let app = match client(&st, &headers, &r.client_id, &r.client_secret).await {
        Ok(a) => a,
        Err(e) => return e,
    };
    let Some(id) = parse_ref(&reference) else { return oauth_err(StatusCode::NOT_FOUND, "not_found", "unknown request") };
    match answer(&st, &app, id, &r.status, &r.reason).await {
        Ok(()) => no_store(Json(json!({"ok": true})).into_response()),
        Err(e) => e.into_response(),
    }
}
