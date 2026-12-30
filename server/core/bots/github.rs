//! Bot GitHub : annonce dans un salon les nouvelles des dépôts reliés.
//!
//! Chaque dépôt a sa propre adresse secrète, à coller dans ses réglages sur GitHub (Webhooks).
//! Le message garde un texte simple (notifications, recherche, anciennes versions) et une carte
//! (`webhook.github`) que le client met en forme dans la langue de chacun.

use axum::{
    body::Bytes,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, patch, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    security::crypto,
    servers::{self, perm},
    state::AppState,
    webhooks::{self, check_channel},
};

/// Nouvelles que l'on peut cocher ; les cinq premières le sont au départ.
const EVENTS: [&str; 9] = ["push", "refs", "release", "pr", "issue", "comment", "star", "fork", "run"];
const DEFAULT_EVENTS: usize = 5;
const MAX_REPOS: i64 = 10;
/// Messages par minute et par dépôt.
const PER_MIN: u32 = 60;

pub fn routes() -> Router<AppState> {
    Router::new()
        // Reçu de GitHub : sans compte, le jeton de l'adresse fait foi.
        .route("/github/{id}/{token}", post(incoming))
        .route("/servers/{id}/github", get(list).post(create))
        .route("/servers/{id}/github/{rid}", patch(update).delete(remove))
        .route("/servers/{id}/github/{rid}/token", post(new_token))
}

fn address(st: &AppState, rid: i64, token: &str) -> String {
    format!("{}/api/github/{rid}/{token}", st.cfg.public_url.trim_end_matches('/'))
}

/// « compte/depot », ou l'adresse du dépôt sur GitHub.
fn clean_repo(raw: &str) -> Option<String> {
    let t = raw.trim();
    let t = t.strip_prefix("https://").unwrap_or(t);
    let t = t.strip_prefix("www.").unwrap_or(t);
    let t = t.strip_prefix("github.com/").unwrap_or(t).trim_end_matches('/');
    let t = t.strip_suffix(".git").unwrap_or(t);
    let (owner, name) = t.split_once('/')?;
    let ok = |s: &str, max: usize, extra: &str| (1..=max).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() || extra.contains(c));
    (ok(owner, 39, "-") && ok(name, 100, "-_.") && name != "." && name != "..").then(|| format!("{owner}/{name}"))
}

// ------------------------------------------------------------------ Réglages

async fn list(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'channel_id', channel_id, 'repo', repo, 'events', events,
            'linked_at', linked_at, 'last_event_at', last_event_at) ORDER BY id), '[]') FROM github_repos WHERE server_id = $1",
    )
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct NewRepo {
    repo: String,
    channel_id: i64,
}

async fn create(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<NewRepo>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "webhook_admin")?;
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    check_channel(&st, id, r.channel_id, u.id).await?;
    let repo = clean_repo(&r.repo).ok_or_else(|| AppError::bad_request("Écrivez le dépôt sous la forme compte/dépôt, ou collez son adresse GitHub"))?;
    let (n, known): (i64, i64) = sqlx::query_as("SELECT count(*), count(*) FILTER (WHERE lower(repo) = lower($2)) FROM github_repos WHERE server_id = $1")
        .bind(id)
        .bind(&repo)
        .fetch_one(&st.db)
        .await?;
    if known > 0 {
        return Err(AppError::bad_request("Ce dépôt est déjà dans la liste"));
    }
    if n >= MAX_REPOS {
        return Err(AppError::bad_request(format!("{MAX_REPOS} dépôts au plus par serveur")));
    }
    let token = crypto::random_token(32);
    let events: Vec<&str> = EVENTS[..DEFAULT_EVENTS].to_vec();
    let rid: i64 = sqlx::query_scalar("INSERT INTO github_repos (server_id, channel_id, repo, events, token_hash, creator_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id")
        .bind(id)
        .bind(r.channel_id)
        .bind(&repo)
        .bind(&events)
        .bind(crypto::sha256_hex(&token))
        .bind(u.id)
        .fetch_one(&st.db)
        .await?;
    servers::audit(&st, id, u.id, "github_add", "github", Some(rid), json!({ "repo": repo, "channel_id": r.channel_id })).await;
    Ok(Json(json!({ "id": rid, "repo": repo, "channel_id": r.channel_id, "events": events, "linked_at": null, "last_event_at": null, "url": address(&st, rid, &token) })))
}

#[derive(Deserialize)]
struct EditRepo {
    channel_id: Option<i64>,
    events: Option<Vec<String>>,
}

/// Dépôt de ce serveur : (nom, salon).
async fn find(st: &AppState, id: i64, rid: i64) -> ApiResult<(String, Option<i64>)> {
    sqlx::query_as("SELECT repo, channel_id FROM github_repos WHERE id = $1 AND server_id = $2")
        .bind(rid)
        .bind(id)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::not_found("Dépôt introuvable"))
}

async fn update(State(st): State<AppState>, u: AuthUser, Path((id, rid)): Path<(i64, i64)>, Json(r): Json<EditRepo>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let (repo, channel) = find(&st, id, rid).await?;
    if let Some(c) = r.channel_id.filter(|c| Some(*c) != channel) {
        check_channel(&st, id, c, u.id).await?;
    }
    if r.events.as_ref().is_some_and(|l| l.iter().any(|e| !EVENTS.contains(&e.as_str()))) {
        return Err(AppError::bad_request("Nouvelle inconnue"));
    }
    // Rangées dans l'ordre d'affichage, sans doublon.
    let events: Option<Vec<&str>> = r.events.map(|l| EVENTS.into_iter().filter(|e| l.iter().any(|x| x == e)).collect());
    sqlx::query("UPDATE github_repos SET channel_id = COALESCE($3, channel_id), events = COALESCE($4, events) WHERE id = $1 AND server_id = $2")
        .bind(rid)
        .bind(id)
        .bind(r.channel_id)
        .bind(&events)
        .execute(&st.db)
        .await?;
    servers::audit(&st, id, u.id, "github_update", "github", Some(rid), json!({ "repo": repo })).await;
    Ok(Json(json!({ "ok": true })))
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path((id, rid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let (repo, _) = find(&st, id, rid).await?;
    sqlx::query("DELETE FROM github_repos WHERE id = $1 AND server_id = $2").bind(rid).bind(id).execute(&st.db).await?;
    servers::audit(&st, id, u.id, "github_remove", "github", Some(rid), json!({ "repo": repo })).await;
    Ok(Json(json!({ "ok": true })))
}

/// Nouvelle adresse : l'ancienne cesse aussitôt de fonctionner, le dépôt est à relier de nouveau.
async fn new_token(State(st): State<AppState>, u: AuthUser, Path((id, rid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "webhook_admin")?;
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let (repo, channel) = find(&st, id, rid).await?;
    // Cette adresse permet de publier : il faut pouvoir écrire soi-même dans le salon.
    check_channel(&st, id, channel.ok_or_else(|| AppError::bad_request("Choisissez d'abord un salon"))?, u.id).await?;
    let token = crypto::random_token(32);
    sqlx::query("UPDATE github_repos SET token_hash = $3, github_id = NULL, linked_at = NULL WHERE id = $1 AND server_id = $2")
        .bind(rid)
        .bind(id)
        .bind(crypto::sha256_hex(&token))
        .execute(&st.db)
        .await?;
    servers::audit(&st, id, u.id, "github_token", "github", Some(rid), json!({ "repo": repo })).await;
    Ok(Json(json!({ "url": address(&st, rid, &token) })))
}

// ------------------------------------------------------------------ Réception

/// GitHub envoie du JSON, ou un formulaire dont le champ `payload` contient ce JSON (choix de départ).
fn payload(headers: &HeaderMap, body: &[u8]) -> Option<Value> {
    let form = headers.get("content-type").and_then(|h| h.to_str().ok()).is_some_and(|t| t.starts_with("application/x-www-form-urlencoded"));
    if form {
        let (_, v) = url::form_urlencoded::parse(body).find(|(k, _)| k == "payload")?;
        serde_json::from_str(&v).ok()
    } else {
        serde_json::from_slice(body).ok()
    }
}

async fn incoming(State(st): State<AppState>, Path((rid, token)): Path<(i64, String)>, headers: HeaderMap, body: Bytes) -> ApiResult<Json<Value>> {
    let ignored = || Ok(Json(json!({ "ok": true, "ignored": true })));
    // Pas de blocage par adresse IP : celles de GitHub sont partagées par tous les dépôts, et le
    // jeton (32 octets au hasard) ne se devine pas.
    let row: Option<(i64, Option<i64>, Option<i64>, Vec<String>)> =
        sqlx::query_as("SELECT server_id, channel_id, github_id, events FROM github_repos WHERE id = $1 AND token_hash = $2")
            .bind(rid)
            .bind(crypto::sha256_hex(&token))
            .fetch_optional(&st.db)
            .await?;
    let Some((sid, channel, known, events)) = row else { return Err(AppError::not_found("Adresse inconnue")) };
    if !webhooks::take_repo_slot(rid, PER_MIN) {
        return Err(AppError::too_many("Trop de nouvelles d'un coup pour ce dépôt"));
    }
    let v = payload(&headers, &body).ok_or_else(|| AppError::bad_request("Contenu illisible"))?;
    let ev = headers.get("x-github-event").and_then(|h| h.to_str().ok()).unwrap_or("");
    let (Some(gid), Some(full)) = (v["repository"]["id"].as_i64(), v["repository"]["full_name"].as_str().and_then(clean_repo)) else {
        return Err(AppError::bad_request("Ajoutez cette adresse dans les réglages d'un dépôt GitHub"));
    };
    // Une adresse sert à un seul dépôt.
    if known.is_some_and(|k| k != gid) {
        return Err(AppError::bad_request("Cette adresse est déjà reliée à un autre dépôt"));
    }
    sqlx::query("UPDATE github_repos SET github_id = $2, repo = $3, linked_at = COALESCE(linked_at, now()) WHERE id = $1 AND (linked_at IS NULL OR repo <> $3)")
        .bind(rid)
        .bind(gid)
        .bind(&full)
        .execute(&st.db)
        .await?;
    let Some(channel) = channel else { return ignored() };
    let Some((kind, card)) = card(ev, &v) else { return ignored() };
    if !events.iter().any(|e| e == kind) || super::config(&st, sid, "github").await.is_none() {
        return ignored();
    }
    if !webhooks::take_server_slot(sid) {
        return Err(AppError::too_many("Trop de messages d'un coup sur ce serveur"));
    }
    let text = webhooks::github_text(ev, &v).unwrap_or_default();
    let text: String = text.chars().take(3000).collect();
    let mid = messaging::post_webhook_message(&st, channel, &text, json!({ "id": rid, "name": "GitHub", "avatar_url": null, "source": "github_bot", "github": card })).await?;
    sqlx::query("UPDATE github_repos SET last_event_at = now() WHERE id = $1").bind(rid).execute(&st.db).await?;
    Ok(Json(json!({ "ok": true, "message_id": mid })))
}

fn cut(s: &str, n: usize) -> String {
    let mut t: String = s.chars().filter(|c| !c.is_control()).take(n).collect();
    if s.chars().count() > n {
        t.push('…');
    }
    t
}

/// Seulement une page de GitHub : la carte ne peut pas mener ailleurs.
fn page(v: &Value) -> Option<&str> {
    v.as_str().filter(|u| u.starts_with("https://github.com/") && u.len() <= 500)
}

/// Début d'une description, sans la mise en forme Markdown la plus voyante.
fn excerpt(v: &Value) -> Option<String> {
    let raw = v.as_str()?;
    let mut out = String::new();
    let mut hidden = false;
    for l in raw.lines() {
        let l = l.trim();
        // Commentaires HTML des modèles de description.
        if l.starts_with("<!--") {
            hidden = true;
        }
        if hidden {
            hidden = !l.contains("-->");
            continue;
        }
        let l = l.trim_start_matches(['#', '>', ' ']).replace("**", "").replace('`', "");
        if l.is_empty() || l.chars().all(|c| matches!(c, '-' | '=' | '*')) {
            continue;
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(&cut(&l, 300));
        if out.lines().count() >= 5 || out.chars().count() > 350 {
            break;
        }
    }
    (!out.is_empty()).then_some(out)
}

/// Nouvelle à annoncer : (case à cocher correspondante, carte). `None` : rien à dire.
fn card(ev: &str, v: &Value) -> Option<(&'static str, Value)> {
    let action = v["action"].as_str().unwrap_or("");
    let repo = &v["repository"];
    let text = |x: &Value, n: usize| cut(x.as_str().unwrap_or("").lines().next().unwrap_or(""), n);
    let (kind, mut c) = match ev {
        "push" => {
            let branch = v["ref"].as_str()?.strip_prefix("refs/heads/")?;
            let commits = v["commits"].as_array().filter(|l| !l.is_empty())?;
            let items: Vec<Value> = commits
                .iter()
                .take(5)
                .map(|c| {
                    let by = c["author"]["username"].as_str().or(c["author"]["name"].as_str()).unwrap_or("");
                    json!({ "id": cut(c["id"].as_str().unwrap_or(""), 7).trim_end_matches('…'), "url": page(&c["url"]), "text": text(&c["message"], 100), "by": cut(by, 40) })
                })
                .collect();
            ("push", json!({ "k": "push", "branch": cut(branch, 100), "n": commits.len(), "items": items, "url": page(&v["compare"]) }))
        }
        "create" | "delete" => {
            let k = match (ev, v["ref_type"].as_str()?) {
                ("create", "branch") => "branch_new",
                ("create", "tag") => "tag_new",
                ("delete", "branch") => "branch_del",
                ("delete", "tag") => "tag_del",
                _ => return None,
            };
            ("refs", json!({ "k": k, "ref": cut(v["ref"].as_str()?, 100), "url": page(&repo["html_url"]) }))
        }
        "release" if action == "published" => {
            let r = &v["release"];
            let name = r["name"].as_str().filter(|n| !n.trim().is_empty()).or(r["tag_name"].as_str()).unwrap_or("");
            ("release", json!({ "k": "release", "name": cut(name, 100), "body": excerpt(&r["body"]), "url": page(&r["html_url"]) }))
        }
        "pull_request" => {
            let p = &v["pull_request"];
            let act = match action {
                "opened" | "reopened" => action,
                "closed" if p["merged"] == json!(true) => "merged",
                "closed" => "closed",
                "ready_for_review" => "ready",
                _ => return None,
            };
            let body = if act == "opened" { excerpt(&p["body"]) } else { None };
            ("pr", json!({ "k": "pr", "act": act, "num": p["number"].as_i64()?, "name": text(&p["title"], 150), "body": body, "url": page(&p["html_url"]) }))
        }
        "issues" => {
            let act = Some(action).filter(|a| matches!(*a, "opened" | "closed" | "reopened"))?;
            let i = &v["issue"];
            let body = if act == "opened" { excerpt(&i["body"]) } else { None };
            ("issue", json!({ "k": "issue", "act": act, "num": i["number"].as_i64()?, "name": text(&i["title"], 150), "body": body, "url": page(&i["html_url"]) }))
        }
        "issue_comment" if action == "created" => {
            ("comment", json!({ "k": "comment", "num": v["issue"]["number"].as_i64()?, "name": text(&v["issue"]["title"], 150), "body": excerpt(&v["comment"]["body"]), "url": page(&v["comment"]["html_url"]) }))
        }
        // « watch » arrive en même temps pour la même étoile : ignoré.
        "star" if action == "created" => ("star", json!({ "k": "star", "n": repo["stargazers_count"].as_i64().unwrap_or(0), "url": page(&repo["html_url"]) })),
        "fork" => ("fork", json!({ "k": "fork", "name": text(&v["forkee"]["full_name"], 140), "url": page(&v["forkee"]["html_url"]) })),
        "workflow_run" if action == "completed" => {
            let w = &v["workflow_run"];
            let res = match w["conclusion"].as_str().unwrap_or("") {
                "success" => "ok",
                "cancelled" | "skipped" | "neutral" | "stale" => "off",
                _ => "ko",
            };
            ("run", json!({ "k": "run", "res": res, "name": text(&w["name"], 100), "branch": text(&w["head_branch"], 100), "url": page(&w["html_url"]) }))
        }
        _ => return None,
    };
    c["repo"] = json!(text(&repo["name"], 100));
    c["who"] = json!(cut(v["sender"]["login"].as_str().unwrap_or("GitHub"), 40));
    // Photo relayée par VELOX à l'affichage : GitHub ne voit pas qui lit le salon.
    c["avatar"] = json!(v["sender"]["avatar_url"].as_str().filter(|u| u.starts_with("https://avatars.githubusercontent.com/") && u.len() <= 300));
    Some((kind, c))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn noms_de_depot() {
        for s in ["club/site", " https://github.com/club/site/ ", "github.com/club/site.git", "https://www.github.com/club/site"] {
            assert_eq!(clean_repo(s).as_deref(), Some("club/site"), "{s}");
        }
        for s in ["club", "club/site/issues", "https://exemple.fr/club/site", "club/..", "a b/c", "/site", "club/", "club/<b>"] {
            assert!(clean_repo(s).is_none(), "{s}");
        }
    }

    #[test]
    fn cartes() {
        let base = |x: Value| {
            let mut v = json!({ "repository": { "id": 1, "name": "site", "full_name": "club/site", "html_url": "https://github.com/club/site" }, "sender": { "login": "lina", "avatar_url": "https://exemple.fr/a.png" } });
            v.as_object_mut().unwrap().extend(x.as_object().unwrap().clone());
            v
        };
        let (k, c) = card("push", &base(json!({ "ref": "refs/heads/main", "compare": "javascript:alert(1)", "commits": vec![json!({ "id": "abcdef123456", "message": "Un\ndeux", "url": "https://github.com/club/site/commit/a", "author": { "name": "Lina" } }); 7] }))).unwrap();
        assert_eq!((k, c["n"].as_i64(), c["items"].as_array().unwrap().len()), ("push", Some(7), 5));
        assert_eq!(c["items"][0]["id"], "abcdef1");
        assert_eq!(c["items"][0]["text"], "Un");
        // Ni lien ni photo hors de GitHub.
        assert!(c["url"].is_null() && c["avatar"].is_null());
        assert!(card("push", &base(json!({ "ref": "refs/tags/v1", "commits": [{}] }))).is_none());
        assert!(card("push", &base(json!({ "ref": "refs/heads/x", "commits": [] }))).is_none());
        assert!(card("watch", &base(json!({ "action": "started" }))).is_none());
        assert!(card("check_run", &base(json!({}))).is_none());
        let pr = |a: &str, m: bool| card("pull_request", &base(json!({ "action": a, "pull_request": { "number": 3, "title": "T", "merged": m } }))).map(|c| c.1["act"].clone());
        assert_eq!(pr("closed", true), Some(json!("merged")));
        assert_eq!(pr("closed", false), Some(json!("closed")));
        assert_eq!(pr("labeled", false), None);
    }

    #[test]
    fn extraits() {
        assert_eq!(excerpt(&json!("<!-- modèle\nà remplir -->\n## Titre\n\n**Gras** et `code`\n---")).unwrap(), "Titre\nGras et code");
        assert!(excerpt(&json!("\n\n")).is_none());
        assert!(excerpt(&json!(null)).is_none());
    }

    #[test]
    fn formulaire_ou_json() {
        let mut h = HeaderMap::new();
        assert_eq!(payload(&h, br#"{"a":1}"#).unwrap()["a"], 1);
        h.insert("content-type", "application/x-www-form-urlencoded".parse().unwrap());
        assert_eq!(payload(&h, b"payload=%7B%22a%22%3A2%7D").unwrap()["a"], 2);
        assert!(payload(&h, br#"{"a":1}"#).is_none());
    }
}
