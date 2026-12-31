//! Page publique d'un serveur (`/server/<nom>`) et vitrine (`/server`), lisibles sans compte.
//!
//! Désactivée au départ. Elle ne montre que ce que l'équipe a choisi, et jamais un message, sauf la
//! dernière annonce si l'équipe l'a demandé. Les serveurs boostés sont en haut de la vitrine.

use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use super::{audit, perm, require_perm, reviews::{self, RATING_SQL}};
use crate::{
    auth::AuthUser,
    cards::esc,
    community,
    error::{ApiResult, AppError},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/server-pages", get(showcase))
        .route("/server-pages/{slug}", get(public_page))
        .route("/server-pages/{slug}/join", post(join))
        .route("/servers/{id}/page", get(settings).put(save))
}

/// Pages de l'application, avec l'aperçu lu par Discord et les autres messageries.
pub fn page_routes() -> Router<AppState> {
    Router::new().route("/server", get(showcase_html)).route("/server/{slug}", get(page_html))
}

/// Étiquettes reconnues par chaque onglet de la vitrine (sans accent ni majuscule).
const THEMES: &[(&str, &[&str])] = &[
    ("jeux", &["jeux", "jeu", "gaming", "game", "jeux video", "esport", "competition"]),
    ("creatif", &["creatif", "art", "arts", "photo", "photographie", "dessin", "design", "ecriture", "video", "anime"]),
    ("etudes", &["etudes", "etude", "ecole", "lycee", "revisions", "langues", "sciences", "lecture"]),
    ("technologie", &["technologie", "tech", "informatique", "dev", "code", "programmation", "ia"]),
    ("musique", &["musique", "music", "rap", "rock", "chant"]),
];

const UNACCENT: &str = "translate(lower(x), 'àâäéèêëîïôöùûüç', 'aaaeeeeiioouuuc')";

fn not_found() -> AppError {
    AppError::not_found("Cette page n'existe pas ou n'est plus publique")
}

/// Serveur d'une page activée.
pub async fn page_server(st: &AppState, slug: &str) -> ApiResult<i64> {
    let id: Option<i64> = sqlx::query_scalar("SELECT server_id FROM server_pages WHERE slug = lower($1) AND enabled").bind(slug).fetch_optional(&st.db).await?;
    id.ok_or_else(not_found)
}

/// Peut-on demander à entrer sans invitation (serveur public ou page activée) ?
pub async fn open_to_all(st: &AppState, server_id: i64) -> ApiResult<bool> {
    Ok(sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM servers WHERE id = $1 AND is_public) OR EXISTS(SELECT 1 FROM server_pages WHERE server_id = $1 AND enabled)")
        .bind(server_id)
        .fetch_one(&st.db)
        .await?)
}

// ------------------------------------------------------------------ Vitrine

/// Place de chaque serveur sur la page d'accueil : le plus boosté d'abord, puis le plus grand.
/// Le serveur officiel est hors classement (place 0), toujours en tête.
pub const RANK_SQL: &str = "SELECT s.id AS server_id, CASE WHEN s.is_official THEN 0 ELSE row_number() OVER (PARTITION BY s.is_official ORDER BY s.boosts DESC, (SELECT count(*) FROM server_members WHERE server_id = s.id) DESC, s.name, s.id) END AS place
    FROM server_pages p JOIN servers s ON s.id = p.server_id
    WHERE p.enabled AND p.listed AND NOT EXISTS(SELECT 1 FROM showcase_removals r WHERE r.server_id = s.id)";

#[derive(Deserialize)]
struct ShowcaseQ {
    q: Option<String>,
    tag: Option<String>,
}

async fn showcase(State(st): State<AppState>, Query(q): Query<ShowcaseQ>) -> ApiResult<Json<Value>> {
    // Les jokers de LIKE sont pris tels quels.
    let text = q.q.map(|t| t.trim().chars().filter(|c| !c.is_control()).take(60).collect::<String>().replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")).filter(|t| !t.is_empty());
    let tags: Option<Vec<&str>> = match q.tag.as_deref().filter(|t| !t.is_empty()) {
        None => None,
        Some(t) => Some(THEMES.iter().find(|x| x.0 == t).map(|x| x.1.to_vec()).ok_or_else(|| AppError::bad_request("Étiquette inconnue"))?),
    };
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(to_jsonb(x) - 'n' ORDER BY x.place), '[]') FROM (
            SELECT p.slug, s.name, CASE WHEN p.intro <> '' THEN p.intro ELSE s.description END AS intro, s.icon_url, s.banner_url, s.tags,
                   s.boosts, k.place, {RATING_SQL} AS rating, c.n, CASE WHEN p.show_members THEN c.n END AS members
              FROM server_pages p JOIN servers s ON s.id = p.server_id JOIN ({RANK_SQL}) k ON k.server_id = s.id
              CROSS JOIN LATERAL (SELECT count(*) AS n FROM server_members WHERE server_id = s.id) c
             WHERE ($1::text IS NULL OR s.name ILIKE '%' || $1 || '%' OR p.intro ILIKE '%' || $1 || '%' OR s.description ILIKE '%' || $1 || '%'
                    OR EXISTS(SELECT 1 FROM unnest(s.tags) x WHERE x ILIKE '%' || $1 || '%'))
               AND ($2::text[] IS NULL OR EXISTS(SELECT 1 FROM unnest(s.tags) x WHERE {UNACCENT} = ANY($2)))
             ORDER BY k.place LIMIT 120) x"
    ))
    .bind(text)
    .bind(tags)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

// ------------------------------------------------------------------ Page

#[derive(sqlx::FromRow)]
struct Page {
    server_id: i64,
    slug: String,
    intro: String,
    show_rules: bool,
    show_members: bool,
    show_channels: bool,
    show_announcement: bool,
    name: String,
    description: String,
    icon_url: Option<String>,
    banner_url: Option<String>,
    tags: Vec<String>,
    rules: String,
    year: i32,
}

async fn load(st: &AppState, slug: &str) -> ApiResult<Page> {
    sqlx::query_as(
        "SELECT p.server_id, p.slug, p.intro, p.show_rules, p.show_members, p.show_channels, p.show_announcement,
                s.name, coalesce(s.description, '') AS description, s.icon_url, s.banner_url, s.tags, coalesce(s.rules, '') AS rules,
                extract(year FROM s.created_at AT TIME ZONE 'Europe/Paris')::int AS year
           FROM server_pages p JOIN servers s ON s.id = p.server_id WHERE p.slug = lower($1) AND p.enabled",
    )
    .bind(slug)
    .fetch_optional(&st.db)
    .await?
    .ok_or_else(not_found)
}

async fn public_page(State(st): State<AppState>, Path(slug): Path<String>) -> ApiResult<Json<Value>> {
    let p = load(&st, &slug).await?;
    let mut out = json!({
        "slug": p.slug, "name": p.name, "intro": if p.intro.is_empty() { &p.description } else { &p.intro },
        "icon_url": p.icon_url, "banner_url": p.banner_url, "tags": p.tags, "year": p.year,
        "rating": reviews::summary(&st, p.server_id).await?,
    });
    if p.show_rules && !p.rules.trim().is_empty() {
        out["rules"] = json!(p.rules);
    }
    if p.show_members {
        let ids = super::member_ids(&st, p.server_id).await?;
        out["online"] = json!(ids.iter().filter(|id| st.hub.presence_of(**id) != "offline").count());
        out["members"] = json!(ids.len());
    }
    if p.show_channels {
        out["channels"] = sqlx::query_scalar(
            "SELECT coalesce(jsonb_agg(jsonb_build_object('name', x.name, 'kind', x.kind) ORDER BY x.p, x.position, x.id), '[]') FROM (
                SELECT c.id, c.name, CASE WHEN c.gallery THEN 'gallery' ELSE c.kind END AS kind, c.position, coalesce(k.position, -1) AS p
                  FROM channels c LEFT JOIN categories k ON k.id = c.category_id
                 WHERE c.server_id = $1 AND c.kind NOT IN ('counter', 'note') AND channel_is_public(c.id) ORDER BY 5, 4, 1 LIMIT 12) x",
        )
        .bind(p.server_id)
        .fetch_one(&st.db)
        .await?;
    }
    if p.show_announcement {
        out["announcement"] = last_announcement(&st, p.server_id).await?;
    }
    Ok(Json(out))
}

/// Dernière annonce d'un serveur dans un salon d'annonces que tout le monde voit : `{text, at}` ou null.
pub async fn last_announcement(st: &AppState, server_id: i64) -> ApiResult<Value> {
    let row: Option<(String, chrono::DateTime<chrono::Utc>)> = sqlx::query_as(
        "SELECT m.content, m.created_at FROM messages m JOIN channels c ON c.id = m.channel_id
          WHERE c.server_id = $1 AND c.kind = 'announcement' AND m.author_id IS NOT NULL AND m.kind <> 'system' AND m.content <> ''
            AND m.expires_at IS NULL AND c.id IS DISTINCT FROM (SELECT allies_channel_id FROM servers WHERE id = $1) AND channel_is_public(c.id)
          ORDER BY m.id DESC LIMIT 1",
    )
    .bind(server_id)
    .fetch_optional(&st.db)
    .await?;
    Ok(row.map_or(Value::Null, |(t, at)| json!({"text": super::announce::plain(&t).chars().take(400).collect::<String>(), "at": at})))
}

async fn join(State(st): State<AppState>, u: AuthUser, Path(slug): Path<String>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "join")?;
    let sid = page_server(&st, &slug).await?;
    Ok(Json(super::enter(&st, sid, u.id, "page publique").await?))
}

// ------------------------------------------------------------------ HTML

fn html_with(index: &str, title: &str, desc: &str, url: &str, image: Option<String>) -> String {
    let mut tags = vec![("og:type", "website".to_string()), ("og:site_name", "Zouplin".into()), ("og:title", title.into()), ("og:description", desc.into()), ("og:url", url.into())];
    if let Some(i) = image {
        tags.push(("og:image", i));
    }
    let head: String = tags.iter().map(|(k, v)| format!("<meta property=\"{k}\" content=\"{}\" />", esc(v))).collect();
    index.replacen("</head>", &format!("{head}<meta name=\"description\" content=\"{}\" /></head>", esc(desc)), 1)
}

async fn index_html(st: &AppState) -> Option<String> {
    tokio::fs::read_to_string(st.cfg.web_dist.as_ref()?.join("index.html")).await.ok()
}

async fn showcase_html(State(st): State<AppState>) -> Response {
    let Some(html) = index_html(&st).await else { return StatusCode::NOT_FOUND.into_response() };
    let url = format!("{}/server", st.cfg.public_url.trim_end_matches('/'));
    axum::response::Html(html_with(&html, "Trouver un serveur sur Zouplin", "Les serveurs publics de Zouplin, par thème.", &url, None)).into_response()
}

async fn page_html(State(st): State<AppState>, Path(slug): Path<String>) -> Response {
    let Some(html) = index_html(&st).await else { return StatusCode::NOT_FOUND.into_response() };
    let Ok(p) = load(&st, &slug).await else { return (StatusCode::NOT_FOUND, axum::response::Html(html)).into_response() };
    let base = st.cfg.public_url.trim_end_matches('/');
    let text = if p.intro.is_empty() { &p.description } else { &p.intro };
    let desc: String = if text.trim().is_empty() { "Un serveur sur Zouplin.".into() } else { text.chars().take(300).collect() };
    let image = p.icon_url.filter(|i| i.starts_with("/media/")).map(|i| format!("{base}{i}"));
    axum::response::Html(html_with(&html, &p.name, &desc, &format!("{base}/server/{}", p.slug), image)).into_response()
}

// ------------------------------------------------------------------ Réglages

/// Nom d'adresse proposé d'après le nom du serveur.
fn slugify(name: &str) -> String {
    let mut out = String::new();
    for c in name.to_lowercase().chars() {
        let c = match c {
            'à' | 'â' | 'ä' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'î' | 'ï' => 'i',
            'ô' | 'ö' => 'o',
            'ù' | 'û' | 'ü' => 'u',
            'ç' => 'c',
            c if c.is_ascii_alphanumeric() => c,
            _ => '-',
        };
        if c != '-' || !(out.is_empty() || out.ends_with('-')) {
            out.push(c);
        }
    }
    out.truncate(32);
    out.trim_matches('-').to_string()
}

async fn settings(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let row: Option<Value> = sqlx::query_scalar("SELECT to_jsonb(p) - 'updated_at' FROM server_pages p WHERE server_id = $1").bind(id).fetch_optional(&st.db).await?;
    let (name, desc): (String, String) = sqlx::query_as("SELECT name, coalesce(description, '') FROM servers WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    let removed: Option<String> = sqlx::query_scalar("SELECT reason FROM showcase_removals WHERE server_id = $1").bind(id).fetch_optional(&st.db).await?;
    let mut out = row.unwrap_or_else(|| {
        json!({"server_id": id, "enabled": false, "slug": slugify(&name), "intro": desc, "show_rules": true, "show_members": true,
               "show_channels": true, "show_announcement": false, "listed": true})
    });
    out["removed"] = json!(removed);
    Ok(Json(out))
}

#[derive(Deserialize)]
struct SaveReq {
    enabled: bool,
    slug: String,
    intro: String,
    show_rules: bool,
    show_members: bool,
    show_channels: bool,
    show_announcement: bool,
    listed: bool,
}

async fn save(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<SaveReq>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let slug = community::check_vanity(&r.slug).map_err(|e| AppError::bad_request(e.replace("Le lien court", "L'adresse")))?;
    let intro = r.intro.trim();
    if intro.chars().count() > 1000 {
        return Err(AppError::bad_request("Présentation : 1000 caractères maximum"));
    }
    // Le lien court d'un autre serveur : son adresse prêterait à confusion.
    let taken: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM server_pages WHERE slug = $1 AND server_id <> $2) OR EXISTS(SELECT 1 FROM servers WHERE vanity = $1 AND id <> $2)")
        .bind(&slug)
        .bind(id)
        .fetch_one(&st.db)
        .await?;
    if taken {
        return Err(AppError::conflict("Cette adresse est déjà prise"));
    }
    sqlx::query(
        "INSERT INTO server_pages (server_id, enabled, slug, intro, show_rules, show_members, show_channels, show_announcement, listed)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (server_id) DO UPDATE SET enabled = $2, slug = $3, intro = $4, show_rules = $5, show_members = $6,
            show_channels = $7, show_announcement = $8, listed = $9, updated_at = now()",
    )
    .bind(id)
    .bind(r.enabled)
    .bind(&slug)
    .bind(intro)
    .bind(r.show_rules)
    .bind(r.show_members)
    .bind(r.show_channels)
    .bind(r.show_announcement)
    .bind(r.listed)
    .execute(&st.db)
    .await?;
    audit(&st, id, u.id, "page_update", "server", Some(id), json!({"enabled": r.enabled, "slug": slug, "listed": r.listed})).await;
    settings(State(st), u, Path(id)).await
}

#[cfg(test)]
mod tests {
    #[test]
    fn slugs() {
        assert_eq!(super::slugify("Club photo"), "club-photo");
        assert_eq!(super::slugify("  L'Été à Paris !! "), "l-ete-a-paris");
        assert_eq!(super::slugify("日本"), "");
    }
}
