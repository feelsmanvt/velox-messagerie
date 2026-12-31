//! Espace développeur : applications, adresses, secret, notifications, comptes de test.

use axum::{
    extract::{Path, State},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use super::*;

const MAX_APPS: i64 = 10;
const MAX_REDIRECTS: usize = 10;
const MAX_TESTERS: i64 = 10;

async fn mine(st: &AppState, u: &AuthUser, id: i64) -> ApiResult<App> {
    member(st, u).await?;
    // Même réponse pour une application inexistante ou celle d'une autre personne.
    sqlx::query_as("SELECT * FROM identity_apps WHERE id = $1 AND owner_id = $2 AND status <> 'deleted'").bind(id).bind(u.id).fetch_optional(&st.db).await?.ok_or_else(|| AppError::not_found("Application introuvable"))
}

fn check_name(u: &AuthUser, raw: &str) -> ApiResult<String> {
    let n = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if !(2..=40).contains(&n.chars().count()) || n.chars().any(|c| c.is_control() || matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')) {
        return Err(AppError::bad_request("Le nom doit faire entre 2 et 40 caractères"));
    }
    // Un site ne peut pas se présenter comme Zouplin (accents, chiffres et séparateurs compris).
    let flat: String = n.to_lowercase().chars().filter_map(|c| match c {
        '0' => Some('o'), 'é' | 'è' | 'ê' | 'ë' | '3' => Some('e'), 'ô' | 'ö' | 'ò' | 'ó' => Some('o'), '1' | '|' => Some('l'),
        c if c.is_alphanumeric() => Some(c),
        _ => None,
    }).collect();
    if ["zouplin", "zouplln", "velox"].iter().any(|n| flat.contains(n)) && !u.is_owner() {
        return Err(AppError::bad_request("Le nom ne peut pas contenir « Zouplin »"));
    }
    Ok(n)
}

fn https_url(raw: &str, what: &str) -> ApiResult<String> {
    let raw = raw.trim();
    let ok = raw.len() <= 500 && url::Url::parse(raw).is_ok_and(|u| u.scheme() == "https" && u.host_str().is_some_and(|h| h.contains('.')) && u.username().is_empty() && u.password().is_none());
    if !ok {
        return Err(AppError::bad_request(format!("{what} : adresse https:// attendue")));
    }
    Ok(raw.to_string())
}

/// Adresse de retour : HTTPS, sans fragment ni identifiants. HTTP seulement vers la machine du développeur.
fn check_redirect(raw: &str) -> ApiResult<String> {
    let raw = raw.trim();
    let bad = || AppError::bad_request("Adresse de retour : https:// obligatoire (http://localhost seulement pour les essais), sans # ni *");
    let u = url::Url::parse(raw).map_err(|_| bad())?;
    let local = matches!(u.host_str(), Some("localhost" | "127.0.0.1"));
    if raw.len() > 500 || raw.contains(['*', '#', '\\', ' ']) || !u.username().is_empty() || u.password().is_some() || !(u.scheme() == "https" || (u.scheme() == "http" && local)) {
        return Err(bad());
    }
    Ok(raw.to_string())
}

fn check_scopes(list: &[String]) -> ApiResult<Vec<String>> {
    if list.iter().any(|s| !OPTIONAL.contains(&s.as_str())) {
        return Err(AppError::bad_request("Information inconnue"));
    }
    Ok(OPTIONAL.iter().filter(|s| list.iter().any(|x| x == **s)).map(|s| s.to_string()).collect())
}

/// Adresse vide : aucune. Sinon elle doit pouvoir être appelée sans risque.
fn check_hook(st: &AppState, raw: &Option<String>) -> ApiResult<Option<String>> {
    match raw.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(s) if hooks::valid_hook(st, s) => Ok(Some(s.to_string())),
        Some(_) => Err(AppError::bad_request("Adresse de réception : https:// sur un nom de domaine public, port standard")),
    }
}

async fn full(st: &AppState, a: &App) -> ApiResult<Value> {
    let q = |sql: &'static str| sqlx::query_scalar::<_, Value>(sql).bind(a.id);
    let redirects = q("SELECT coalesce(jsonb_agg(uri ORDER BY uri), '[]') FROM identity_redirects WHERE app_id = $1").fetch_one(&st.db).await?;
    let testers = q("SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'suspended', suspended, 'profile', profile) ORDER BY id), '[]') FROM identity_test_users WHERE app_id = $1").fetch_one(&st.db).await?;
    // Le développeur voit l'identifiant propre à son application, jamais le compte Zouplin.
    let events = q("SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'cause', cause, 'status', status, 'attempts', attempts, 'at', created_at) ORDER BY id DESC), '[]') FROM (SELECT * FROM identity_events WHERE app_id = $1 ORDER BY id DESC LIMIT 20) e").fetch_one(&st.db).await?;
    let erasures = q("SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'ref', 'VX-' || (1000 + id), 'sub', sub, 'status', status, 'at', created_at, 'deadline', deadline) ORDER BY id), '[]') FROM identity_erasures WHERE app_id = $1 AND finished_at IS NULL").fetch_one(&st.db).await?;
    let stats = q("SELECT jsonb_build_object('logins', (SELECT count(*) FROM identity_history WHERE app_id = $1 AND action = 'login' AND user_id IS NOT NULL AND created_at > now() - interval '30 days'),
        'people', (SELECT count(DISTINCT user_id) FROM identity_history WHERE app_id = $1 AND action = 'login' AND created_at > now() - interval '30 days'),
        'grants', (SELECT count(*) FROM identity_grants g JOIN identity_subjects j ON j.sub = g.sub WHERE j.app_id = $1 AND j.user_id IS NOT NULL AND g.revoked_at IS NULL AND NOT coalesce(g.expires_at <= now(), false)))").fetch_one(&st.db).await?;
    let mut v = a.public();
    for (k, x) in [
        ("client_id", json!(a.client_id)), ("secret_created_at", json!(a.secret_created_at)), ("scopes", json!(a.scopes)), ("require_mfa", json!(a.require_mfa)),
        ("session_secs", json!(a.session_secs)), ("status_reason", json!(a.status_reason)), ("logout_url", json!(a.logout_url)), ("logout_tested_at", json!(a.logout_tested_at)),
        ("erasure_url", json!(a.erasure_url)), ("erasure_tested_at", json!(a.erasure_tested_at)), ("created_at", json!(a.created_at)),
        ("redirects", redirects), ("testers", testers), ("events", events), ("erasures", erasures), ("stats", stats), ("issuer", json!(issuer(st))),
    ] {
        v[k] = x;
    }
    Ok(v)
}

pub async fn list(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    member(&st, &u).await?;
    let l: Vec<App> = sqlx::query_as("SELECT * FROM identity_apps WHERE owner_id = $1 AND status <> 'deleted' ORDER BY id").bind(u.id).fetch_all(&st.db).await?;
    Ok(Json(json!(l.iter().map(App::public).collect::<Vec<_>>())))
}

pub async fn detail(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let a = mine(&st, &u, id).await?;
    Ok(Json(full(&st, &a).await?))
}

#[derive(Deserialize)]
pub struct NewApp {
    name: String,
    website: String,
    privacy_url: String,
    redirect: String,
}

pub async fn create(State(st): State<AppState>, u: AuthUser, Json(r): Json<NewApp>) -> ApiResult<Json<Value>> {
    member(&st, &u).await?;
    let (name, site, privacy, redirect) = (check_name(&u, &r.name)?, https_url(&r.website, "Site")?, https_url(&r.privacy_url, "Page de confidentialité")?, check_redirect(&r.redirect)?);
    st.actions.check(&st.db, u.id, "identity_app")?;
    let secret = format!("vxs_{}", crypto::random_token(32));
    let mut tx = st.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(4244, hashtext($1::bigint::text))").bind(u.id).execute(&mut *tx).await?;
    if sqlx::query_scalar::<_, i64>("SELECT count(*) FROM identity_apps WHERE owner_id = $1 AND status <> 'deleted'").bind(u.id).fetch_one(&mut *tx).await? >= MAX_APPS {
        return Err(AppError::bad_request("10 applications au maximum"));
    }
    let id: i64 = sqlx::query_scalar("INSERT INTO identity_apps (client_id, owner_id, name, website, privacy_url, secret_hash) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id")
        .bind(format!("vx_{}", crypto::random_token(15)))
        .bind(u.id)
        .bind(&name)
        .bind(&site)
        .bind(&privacy)
        .bind(crypto::sha256_hex(&secret))
        .fetch_one(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO identity_redirects (app_id, uri) VALUES ($1,$2)").bind(id).bind(&redirect).execute(&mut *tx).await?;
    // Trois personnes fictives pour essayer les cas courants.
    for (n, p, s) in [
        ("Testeur complet", json!({"username": "testeur-complet", "bio": "Compte de test Zouplin.", "badges": ["supporter", "tester"], "achievements": [{"code": "first_message", "name": "Premier message"}], "member_since": "2026-01-15", "email": "complet@example.test", "email_verified": true}), false),
        ("Testeur minimal", json!({"username": "testeur-minimal", "bio": "", "badges": [], "achievements": [], "member_since": "2026-06-01", "email": "minimal@example.test", "email_verified": false}), false),
        ("Testeur suspendu", json!({"username": "testeur-suspendu", "bio": "", "badges": [], "achievements": [], "member_since": "2026-03-10", "email": "suspendu@example.test", "email_verified": true}), true),
    ] {
        sqlx::query("INSERT INTO identity_test_users (app_id, name, profile, suspended) VALUES ($1,$2,$3,$4)").bind(id).bind(n).bind(p).bind(s).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    audit(&st, u.id, "app_created", Some(id), json!({"name": name})).await;
    let a = mine(&st, &u, id).await?;
    let mut v = full(&st, &a).await?;
    v["secret"] = json!(secret);
    Ok(Json(v))
}

#[derive(Deserialize)]
pub struct EditApp {
    name: String,
    website: String,
    privacy_url: String,
    logo_url: Option<String>,
    scopes: Vec<String>,
    require_mfa: bool,
    session_secs: i32,
    test_mode: bool,
    redirects: Vec<String>,
    logout_url: Option<String>,
    erasure_url: Option<String>,
}

pub async fn update(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<EditApp>) -> ApiResult<Json<Value>> {
    let a = mine(&st, &u, id).await?;
    st.actions.check(&st.db, u.id, "identity_edit")?;
    let (name, site, privacy) = (check_name(&u, &r.name)?, https_url(&r.website, "Site")?, https_url(&r.privacy_url, "Page de confidentialité")?);
    let logo = r.logo_url.filter(|l| !l.is_empty());
    if logo.as_ref().is_some_and(|l| l.len() > 300 || !l.starts_with("/media/") || l.contains("..") || ![".png", ".jpg", ".jpeg", ".webp", ".gif"].iter().any(|e| l.to_lowercase().ends_with(e))) {
        return Err(AppError::bad_request("Logo : image envoyée sur Zouplin attendue"));
    }
    if ![3600, 86400, 604800, 2592000].contains(&r.session_secs) {
        return Err(AppError::bad_request("Durée des sessions invalide"));
    }
    let mut redirects = r.redirects.iter().map(|x| check_redirect(x)).collect::<ApiResult<Vec<_>>>()?;
    redirects.sort();
    redirects.dedup();
    if redirects.is_empty() || redirects.len() > MAX_REDIRECTS {
        return Err(AppError::bad_request("Entre 1 et 10 adresses de retour"));
    }
    if !r.test_mode && !redirects.iter().any(|x| x.starts_with("https://")) {
        return Err(AppError::bad_request("Ajoutez une adresse de retour https:// avant de quitter le mode test"));
    }
    let scopes = check_scopes(&r.scopes)?;
    let (logout, erasure) = (check_hook(&st, &r.logout_url)?, check_hook(&st, &r.erasure_url)?);
    let mut tx = st.db.begin().await?;
    let mut old: Vec<String> = sqlx::query_scalar("SELECT uri FROM identity_redirects WHERE app_id = $1").bind(id).fetch_all(&mut *tx).await?;
    old.sort();
    // La vérification porte sur ce que voient les personnes et sur l'endroit où elles sont renvoyées.
    let keep = a.name == name && a.website == site && a.privacy_url == privacy && a.logo_url == logo && old == redirects;
    sqlx::query(
        "UPDATE identity_apps SET name = $2, website = $3, privacy_url = $4, logo_url = $5, scopes = $6, require_mfa = $7, session_secs = $8, test_mode = $9, verified = verified AND $10,
            logout_tested_at = CASE WHEN logout_url IS NOT DISTINCT FROM $11 THEN logout_tested_at END, logout_url = $11,
            erasure_tested_at = CASE WHEN erasure_url IS NOT DISTINCT FROM $12 THEN erasure_tested_at END, erasure_url = $12
         WHERE id = $1",
    )
    .bind(id)
    .bind(&name)
    .bind(&site)
    .bind(&privacy)
    .bind(&logo)
    .bind(&scopes)
    .bind(r.require_mfa)
    .bind(r.session_secs)
    .bind(r.test_mode)
    .bind(keep)
    .bind(&logout)
    .bind(&erasure)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM identity_redirects WHERE app_id = $1").bind(id).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO identity_redirects (app_id, uri) SELECT $1, unnest($2::text[])").bind(id).bind(&redirects).execute(&mut *tx).await?;
    tx.commit().await?;
    audit(&st, u.id, "app_updated", Some(id), json!({"verification_lost": a.verified && !keep})).await;
    let a = mine(&st, &u, id).await?;
    Ok(Json(full(&st, &a).await?))
}

pub async fn remove(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let a = mine(&st, &u, id).await?;
    super::account::delete_app(&st, id).await?;
    audit(&st, u.id, "app_deleted", Some(id), json!({"name": a.name})).await;
    Ok(Json(json!({"ok": true})))
}

/// Nouveau secret, montré une seule fois. L'ancien est refusé aussitôt.
pub async fn rotate_secret(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    mine(&st, &u, id).await?;
    st.actions.check(&st.db, u.id, "identity_edit")?;
    let secret = format!("vxs_{}", crypto::random_token(32));
    sqlx::query("UPDATE identity_apps SET secret_hash = $2, secret_created_at = now() WHERE id = $1").bind(id).bind(crypto::sha256_hex(&secret)).execute(&st.db).await?;
    audit(&st, u.id, "secret_rotated", Some(id), json!({})).await;
    Ok(Json(json!({"secret": secret})))
}

pub async fn test_hook(State(st): State<AppState>, u: AuthUser, Path((id, kind)): Path<(i64, String)>) -> ApiResult<Json<Value>> {
    let a = mine(&st, &u, id).await?;
    let (url, col) = match kind.as_str() {
        "logout" => (a.logout_url, "logout"),
        "erasure" => (a.erasure_url, "erasure"),
        _ => return Err(AppError::not_found("Adresse inconnue")),
    };
    let url = url.ok_or_else(|| AppError::bad_request("Enregistrez d'abord une adresse"))?;
    st.actions.check(&st.db, u.id, "identity_hook")?;
    hooks::test_url(&st, &a.client_id, col, &url).await?;
    // L'adresse a pu changer pendant l'essai : seule celle essayée est validée.
    sqlx::query(&format!("UPDATE identity_apps SET {col}_tested_at = now() WHERE id = $1 AND {col}_url = $2")).bind(id).bind(&url).execute(&st.db).await?;
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
pub struct Answer {
    status: String,
    #[serde(default)]
    reason: String,
}

pub async fn answer_erasure(State(st): State<AppState>, u: AuthUser, Path((id, eid)): Path<(i64, i64)>, Json(r): Json<Answer>) -> ApiResult<Json<Value>> {
    let a = mine(&st, &u, id).await?;
    answer(&st, &a, eid, &r.status, &r.reason).await?;
    Ok(Json(json!({"ok": true})))
}

// ------------------------------------------------------------------ Comptes de test

#[derive(Deserialize)]
pub struct NewTester {
    name: String,
    #[serde(default)]
    suspended: bool,
}

pub async fn add_tester(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<NewTester>) -> ApiResult<Json<Value>> {
    mine(&st, &u, id).await?;
    st.actions.check(&st.db, u.id, "identity_edit")?;
    let name = r.name.trim();
    if !(2..=40).contains(&name.chars().count()) {
        return Err(AppError::bad_request("Le nom doit faire entre 2 et 40 caractères"));
    }
    if sqlx::query_scalar::<_, i64>("SELECT count(*) FROM identity_test_users WHERE app_id = $1").bind(id).fetch_one(&st.db).await? >= MAX_TESTERS {
        return Err(AppError::bad_request("10 comptes de test au maximum"));
    }
    let tag = crypto::random_code(6);
    sqlx::query("INSERT INTO identity_test_users (app_id, name, suspended, profile) VALUES ($1,$2,$3,$4)")
        .bind(id)
        .bind(name)
        .bind(r.suspended)
        .bind(json!({"username": format!("test-{tag}"), "bio": "", "badges": [], "achievements": [], "member_since": "2026-01-01", "email": format!("{tag}@example.test"), "email_verified": true}))
        .execute(&st.db)
        .await?;
    Ok(Json(json!({"ok": true})))
}

pub async fn remove_tester(State(st): State<AppState>, u: AuthUser, Path((id, tid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    mine(&st, &u, id).await?;
    sqlx::query("DELETE FROM identity_test_users WHERE id = $1 AND app_id = $2").bind(tid).bind(id).execute(&st.db).await?;
    Ok(Json(json!({"ok": true})))
}

/// Essai des notifications : retirer l'accès d'un compte de test, ou demander la suppression de ses données.
pub async fn tester_action(State(st): State<AppState>, u: AuthUser, Path((id, tid, action)): Path<(i64, i64, String)>) -> ApiResult<Json<Value>> {
    mine(&st, &u, id).await?;
    st.actions.check(&st.db, u.id, "identity_hook")?;
    if !sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM identity_test_users WHERE id = $1 AND app_id = $2)").bind(tid).bind(id).fetch_one(&st.db).await? {
        return Err(AppError::not_found("Compte de test introuvable"));
    }
    match action.as_str() {
        "revoke" => {
            if super::account::revoke_tester(&st, id, tid).await? == 0 {
                return Err(AppError::bad_request("Ce compte de test n'est pas connecté"));
            }
            Ok(Json(json!({"ok": true})))
        }
        "erase" => Ok(Json(json!({"ref": erasure_ref(super::account::create_erasure(&st, id, None, Some(tid)).await?)}))),
        _ => Err(AppError::not_found("Action inconnue")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn someone(id: i64) -> AuthUser {
        AuthUser { id, username: "x".into(), session_id: Uuid::nil() }
    }

    #[test]
    fn adresses_de_retour() {
        for ok in ["https://site.example/retour", "https://site.example/retour?a=1", "http://localhost:3000/cb", "http://127.0.0.1/cb"] {
            assert!(check_redirect(ok).is_ok(), "{ok}");
        }
        for ko in ["http://site.example/cb", "javascript:alert(1)", "https://site.example/#x", "https://*.site.example/cb", "https://a:b@site.example/", "http://localhost.evil.example/cb", "data:text/html,x", "https://site.example\\@evil.example/", "", "/retour"] {
            assert!(check_redirect(ko).is_err(), "{ko}");
        }
    }

    #[test]
    fn nom_velox_reserve() {
        for ko in ["Zouplin", "Z0uplin", "Zoup1in", "Zoupl1n", "VELOX", "Support Vel0x", "V-E-L-O-X", "Vélox officiel", "Ve\u{200b}lox", "x"] {
            assert!(check_name(&someone(2), ko).is_err(), "{ko}");
        }
        assert!(check_name(&someone(2), "Forge des Blocs").is_ok());
        assert!(check_name(&someone(1), "Zouplin Démo").is_ok());
    }
}
