//! Bot GitHub : annonce dans un salon les nouvelles des dépôts reliés (GitHub, GitLab ou Codeberg).
//!
//! Chaque dépôt a sa propre adresse secrète, à coller dans ses réglages sur GitHub (Webhooks).
//! GitLab envoie son propre jeton dans un en-tête ; son contenu est ramené à la forme de GitHub.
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
        .route("/hooks/{id}/{token}", post(incoming))
        .route("/hooks/{id}", post(incoming_gitlab))
        .route("/servers/{id}/github", get(list).post(create))
        .route("/servers/{id}/github/{rid}", patch(update).delete(remove))
        .route("/servers/{id}/github/{rid}/token", post(new_token))
}

/// Adresse à coller, et jeton à coller à côté pour GitLab.
fn address(st: &AppState, rid: i64, token: &str, forge: &str) -> (String, Option<String>) {
    let base = st.cfg.public_url.trim_end_matches('/');
    match forge {
        "gitlab" => (format!("{base}/api/hooks/{rid}"), Some(token.to_string())),
        "codeberg" => (format!("{base}/api/hooks/{rid}/{token}"), None),
        _ => (format!("{base}/api/github/{rid}/{token}"), None),
    }
}

/// Sites acceptés pour les liens et les photos des cartes.
const SITES: [&str; 3] = ["https://github.com/", "https://gitlab.com/", "https://codeberg.org/"];
const PHOTOS: [&str; 4] = ["https://avatars.githubusercontent.com/", "https://gitlab.com/uploads/", "https://secure.gravatar.com/avatar/", "https://codeberg.org/avatars/"];

/// « compte/depot », ou l'adresse du dépôt. GitLab permet des groupes dans des groupes.
fn clean_repo(raw: &str, forge: &str) -> Option<String> {
    let t = raw.trim();
    let t = t.strip_prefix("https://").unwrap_or(t);
    let t = t.strip_prefix("www.").unwrap_or(t);
    let host = match forge { "gitlab" => "gitlab.com/", "codeberg" => "codeberg.org/", _ => "github.com/" };
    let t = t.strip_prefix(host).unwrap_or(t).trim_end_matches('/');
    let t = t.strip_suffix(".git").unwrap_or(t);
    if forge == "gitlab" {
        let parts: Vec<&str> = t.split('/').collect();
        let ok = |s: &&str| !s.is_empty() && !s.starts_with(['.', '-']) && s.chars().all(|c| c.is_alphanumeric() || "-_.".contains(c));
        return ((2..=8).contains(&parts.len()) && t.len() <= 200 && !parts[0].contains('.') && parts.iter().all(ok)).then(|| t.to_string());
    }
    let (owner, name) = t.split_once('/')?;
    let ok = |s: &str, max: usize, extra: &str| (1..=max).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() || extra.contains(c));
    let sign = if forge == "codeberg" { "-_." } else { "-" };
    (ok(owner, 39, sign) && !matches!(owner, "github.com" | "gitlab.com" | "codeberg.org" | "." | "..") && ok(name, 100, "-_.") && name != "." && name != "..").then(|| format!("{owner}/{name}"))
}

// ------------------------------------------------------------------ Réglages

async fn list(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'channel_id', channel_id, 'repo', repo, 'forge', forge, 'events', events,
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
    #[serde(default)]
    forge: String,
    channel_id: i64,
}

async fn create(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<NewRepo>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "webhook_admin")?;
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    check_channel(&st, id, r.channel_id, u.id).await?;
    let forge = match r.forge.as_str() {
        "" | "github" => "github",
        "gitlab" => "gitlab",
        "codeberg" => "codeberg",
        _ => return Err(AppError::bad_request("Site inconnu")),
    };
    let repo = clean_repo(&r.repo, forge).ok_or_else(|| AppError::bad_request("Écrivez le dépôt sous la forme compte/dépôt, ou collez son adresse"))?;
    let (n, known): (i64, i64) = sqlx::query_as("SELECT count(*), count(*) FILTER (WHERE lower(repo) = lower($2) AND forge = $3) FROM github_repos WHERE server_id = $1")
        .bind(id)
        .bind(&repo)
        .bind(forge)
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
    let rid: i64 = sqlx::query_scalar("INSERT INTO github_repos (server_id, channel_id, repo, events, token_hash, creator_id, forge) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id")
        .bind(id)
        .bind(r.channel_id)
        .bind(&repo)
        .bind(&events)
        .bind(crypto::sha256_hex(&token))
        .bind(u.id)
        .bind(forge)
        .fetch_one(&st.db)
        .await?;
    let (url, secret) = address(&st, rid, &token, forge);
    servers::audit(&st, id, u.id, "github_add", "github", Some(rid), json!({ "repo": repo, "channel_id": r.channel_id })).await;
    Ok(Json(json!({ "id": rid, "repo": repo, "forge": forge, "channel_id": r.channel_id, "events": events, "linked_at": null, "last_event_at": null, "url": url, "secret": secret })))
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
    let forge: String = sqlx::query_scalar("SELECT forge FROM github_repos WHERE id = $1").bind(rid).fetch_one(&st.db).await?;
    let (url, secret) = address(&st, rid, &token, &forge);
    Ok(Json(json!({ "url": url, "secret": secret })))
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
    receive(st, rid, token, headers, body, false).await
}

async fn incoming_gitlab(State(st): State<AppState>, Path(rid): Path<i64>, headers: HeaderMap, body: Bytes) -> ApiResult<Json<Value>> {
    let token = headers.get("x-gitlab-token").and_then(|h| h.to_str().ok()).unwrap_or("").to_string();
    receive(st, rid, token, headers, body, true).await
}

async fn receive(st: AppState, rid: i64, token: String, headers: HeaderMap, body: Bytes, gitlab: bool) -> ApiResult<Json<Value>> {
    let ignored = || Ok(Json(json!({ "ok": true, "ignored": true })));
    // Pas de blocage par adresse IP : celles de GitHub sont partagées par tous les dépôts, et le
    // jeton (32 octets au hasard) ne se devine pas.
    let row: Option<(i64, Option<i64>, Option<i64>, Vec<String>, String)> =
        sqlx::query_as("SELECT server_id, channel_id, github_id, events, forge FROM github_repos WHERE id = $1 AND token_hash = $2 AND (forge = 'gitlab') = $3")
            .bind(rid)
            .bind(crypto::sha256_hex(&token))
            .bind(gitlab)
            .fetch_optional(&st.db)
            .await?;
    let Some((sid, channel, known, events, forge)) = row else { return Err(AppError::not_found("Adresse inconnue")) };
    if !webhooks::take_repo_slot(rid, PER_MIN) {
        return Err(AppError::too_many("Trop de nouvelles d'un coup pour ce dépôt"));
    }
    let mut v = payload(&headers, &body).ok_or_else(|| AppError::bad_request("Contenu illisible"))?;
    let name = match forge.as_str() { "gitlab" => "GitLab", "codeberg" => "Codeberg", _ => "GitHub" };
    let mut ev = headers.get("x-github-event").or(headers.get("x-forgejo-event")).or(headers.get("x-gitea-event")).and_then(|h| h.to_str().ok()).unwrap_or("").to_string();
    if gitlab {
        (ev, v) = from_gitlab(&v);
    } else if forge == "codeberg" && v["compare"].is_null() {
        v["compare"] = v["compare_url"].clone();
    }
    let ev = ev.as_str();
    let (Some(gid), Some(full)) = (v["repository"]["id"].as_i64(), v["repository"]["full_name"].as_str().and_then(|r| clean_repo(r, &forge))) else {
        return Err(AppError::bad_request(format!("Ajoutez cette adresse dans les réglages d'un dépôt {name}")));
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
    let Some((kind, mut card)) = card(ev, &v) else { return ignored() };
    card["forge"] = json!(forge);
    if !events.iter().any(|e| e == kind) || super::config(&st, sid, "github").await.is_none() {
        return ignored();
    }
    if !webhooks::take_server_slot(sid) {
        return Err(AppError::too_many("Trop de messages d'un coup sur ce serveur"));
    }
    let text = webhooks::github_text(ev, &v).unwrap_or_default();
    let text: String = text.chars().take(3000).collect();
    let mid = messaging::post_webhook_message(&st, channel, &text, json!({ "id": rid, "name": name, "avatar_url": null, "source": "github_bot", "github": card })).await?;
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

/// Seulement une page des sites reliés : la carte ne peut pas mener ailleurs.
fn page(v: &Value) -> Option<&str> {
    v.as_str().filter(|u| SITES.iter().any(|s| u.starts_with(s)) && u.len() <= 500)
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

/// Contenu de GitLab ramené à la forme de GitHub : (nouvelle, contenu). Le reste du bot est commun.
fn from_gitlab(v: &Value) -> (String, Value) {
    let p = &v["project"];
    let web = p["web_url"].as_str().unwrap_or("");
    let s = |x: &Value| x.as_str().unwrap_or("").to_string();
    let a = &v["object_attributes"];
    let zero = |x: &Value| x.as_str().is_some_and(|t| !t.is_empty() && t.chars().all(|c| c == '0'));
    let photo = |x: &Value| x.as_str().map(|u| if u.starts_with("/uploads/") { format!("https://gitlab.com{u}") } else { u.to_string() });
    let (login, avatar) = if v["user"].is_object() { (s(&v["user"]["username"]), photo(&v["user"]["avatar_url"])) } else { (s(&v["user_username"]), photo(&v["user_avatar"])) };
    let mut o = json!({
        "repository": { "id": p["id"], "name": p["name"], "full_name": p["path_with_namespace"], "html_url": p["web_url"] },
        "sender": { "login": if login.is_empty() { "GitLab".to_string() } else { login }, "avatar_url": avatar },
    });
    let action = match a["action"].as_str().unwrap_or("") { "open" => "opened", "close" | "merge" => "closed", "reopen" => "reopened", _ => "" };
    let kind = v["object_kind"].as_str().unwrap_or("");
    let ev = match kind {
        "push" | "tag_push" => {
            let full = s(&v["ref"]);
            let short = full.trim_start_matches("refs/heads/").trim_start_matches("refs/tags/").to_string();
            let tag = kind == "tag_push";
            if tag || zero(&v["before"]) || zero(&v["after"]) {
                o["ref"] = json!(short);
                o["ref_type"] = json!(if tag { "tag" } else { "branch" });
                if zero(&v["after"]) { "delete" } else { "create" }
            } else {
                o["ref"] = json!(full);
                o["compare"] = json!(format!("{web}/-/compare/{}...{}", s(&v["before"]), s(&v["after"])));
                // GitLab n'envoie que les 20 derniers commits, le plus récent à la fin.
                o["commits"] = v["commits"].as_array().map(|l| l.iter().take(20).map(|c| json!({ "id": c["id"], "message": c["message"], "url": c["url"], "author": { "name": c["author"]["name"] } })).collect::<Vec<_>>()).unwrap_or_default().into();
                "push"
            }
        }
        "release" if v["action"] == json!("create") => {
            o["action"] = json!("published");
            o["release"] = json!({ "name": v["name"], "tag_name": v["tag"], "body": v["description"], "html_url": v["url"] });
            "release"
        }
        "merge_request" => {
            o["action"] = json!(action);
            o["pull_request"] = json!({ "number": a["iid"], "title": a["title"], "body": a["description"], "html_url": a["url"], "merged": a["action"] == json!("merge") });
            "pull_request"
        }
        // Un ticket confidentiel arrive avec un autre type d'événement, mais le même contenu.
        "issue" if v["event_type"] != json!("confidential_issue") && a["confidential"] != json!(true) => {
            o["action"] = json!(action);
            o["issue"] = json!({ "number": a["iid"], "title": a["title"], "body": a["description"], "html_url": a["url"] });
            "issues"
        }
        "note" if v["event_type"] != json!("confidential_note") && a["internal"] != json!(true) => {
            let on = if v["merge_request"].is_object() { &v["merge_request"] } else { &v["issue"] };
            o["action"] = json!("created");
            o["issue"] = json!({ "number": on["iid"], "title": on["title"] });
            o["comment"] = json!({ "body": a["note"], "html_url": a["url"] });
            "issue_comment"
        }
        "pipeline" => {
            let end = match a["status"].as_str().unwrap_or("") { "success" => "success", "failed" => "failure", "canceled" | "skipped" => "cancelled", _ => "" };
            if end.is_empty() {
                "ping"
            } else {
                o["action"] = json!("completed");
                o["workflow_run"] = json!({ "conclusion": end, "name": "Pipeline", "head_branch": a["ref"], "html_url": format!("{web}/-/pipelines/{}", a["id"]) });
                "workflow_run"
            }
        }
        _ => "ping",
    };
    (ev.to_string(), o)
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
    // Photo relayée par Zouplin à l'affichage : GitHub ne voit pas qui lit le salon.
    c["avatar"] = json!(v["sender"]["avatar_url"].as_str().filter(|u| PHOTOS.iter().any(|s| u.starts_with(s)) && u.len() <= 300));
    Some((kind, c))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn noms_de_depot() {
        for s in ["club/site", " https://github.com/club/site/ ", "github.com/club/site.git", "https://www.github.com/club/site"] {
            assert_eq!(clean_repo(s, "github").as_deref(), Some("club/site"), "{s}");
        }
        for s in ["club", "club/site/issues", "https://exemple.fr/club/site", "club/..", "a b/c", "/site", "club/", "club/<b>"] {
            assert!(clean_repo(s, "github").is_none(), "{s}");
        }
        assert_eq!(clean_repo("https://gitlab.com/club/sous-groupe/site.git", "gitlab").as_deref(), Some("club/sous-groupe/site"));
        assert_eq!(clean_repo("codeberg.org/club/site", "codeberg").as_deref(), Some("club/site"));
        for (s, f) in [("https://exemple.fr/club/site", "gitlab"), ("club/../site", "gitlab"), ("site", "gitlab"), ("github.com/club", "codeberg")] {
            assert!(clean_repo(s, f).is_none(), "{s}");
        }
    }

    #[test]
    fn contenu_gitlab() {
        let base = |x: Value| {
            let mut v = json!({ "project": { "id": 7, "name": "site", "path_with_namespace": "club/site", "web_url": "https://gitlab.com/club/site" }, "user_username": "lina", "user_avatar": "https://secure.gravatar.com/avatar/a" });
            v.as_object_mut().unwrap().extend(x.as_object().unwrap().clone());
            v
        };
        let run = |x: Value| { let (ev, v) = from_gitlab(&base(x)); card(&ev, &v) };
        let zeros = "0".repeat(40);
        let (k, c) = run(json!({ "object_kind": "push", "ref": "refs/heads/main", "before": "a1", "after": "b2", "commits": [{ "id": "abcdef123456", "message": "Un", "url": "https://gitlab.com/club/site/-/commit/a", "author": { "name": "Lina", "email": "secret@example.test" } }] })).unwrap();
        assert_eq!((k, c["branch"].as_str(), c["who"].as_str(), c["url"].as_str()), ("push", Some("main"), Some("lina"), Some("https://gitlab.com/club/site/-/compare/a1...b2")));
        assert!(c["avatar"].is_string() && !c.to_string().contains("secret@"));
        assert_eq!(run(json!({ "object_kind": "push", "ref": "refs/heads/x", "before": zeros, "after": "b" })).unwrap().1["k"], "branch_new");
        assert_eq!(run(json!({ "object_kind": "tag_push", "ref": "refs/tags/v1", "before": "a", "after": zeros })).unwrap().1["k"], "tag_del");
        let mr = |a: &str| run(json!({ "object_kind": "merge_request", "object_attributes": { "iid": 3, "title": "T", "action": a } })).map(|c| c.1["act"].clone());
        assert_eq!((mr("merge"), mr("close"), mr("update")), (Some(json!("merged")), Some(json!("closed")), None));
        assert!(run(json!({ "object_kind": "issue", "event_type": "confidential_issue", "object_attributes": { "iid": 3, "title": "T", "action": "open" } })).is_none());
        assert_eq!(run(json!({ "object_kind": "pipeline", "object_attributes": { "id": 1, "ref": "main", "status": "failed" } })).unwrap().1["res"], "ko");
        assert!(run(json!({ "object_kind": "pipeline", "object_attributes": { "id": 1, "ref": "main", "status": "running" } })).is_none());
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
