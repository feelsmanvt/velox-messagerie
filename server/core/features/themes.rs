//! Galerie de thèmes : thèmes CSS partagés par la communauté et installables en un clic.
//! Le CSS est filtré (pas d'import externe, d'URL distante, d'expression ou de `behavior`) :
//! un thème ne peut ni charger de ressource extérieure ni suivre ses utilisateurs.

use axum::{
    extract::{Path, Query, State},
    routing::{get, post},
    Json, Router,
};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    state::AppState,
    users::MINI_USER_SQL,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/themes", get(list).post(publish))
        .route("/themes/{id}", get(one).patch(update).delete(remove))
        .route("/themes/{id}/install", post(install))
}

/// Fichier hébergé sur Zouplin : `/media/…` ou `https://<adresse publique>/media/…` (sans remontée « .. »).
fn own_media(u: &str, origins: &[&str]) -> bool {
    if u.contains("..") || u.contains('\\') {
        return false;
    }
    if u.starts_with("/media/") {
        return true;
    }
    origins.iter().any(|o| {
        let o = o.trim_end_matches('/').to_lowercase();
        !o.is_empty() && u.strip_prefix(&o).is_some_and(|rest| rest.starts_with("/media/"))
    })
}

static COMMENT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)/\*.*?\*/").unwrap());
static DATA_URL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)url\(\s*"data:image/[^"]*"\s*\)|url\(\s*'data:image/[^']*'\s*\)|url\(\s*data:image/[^)]*\)"#).unwrap());
static QUOTED: Lazy<Regex> = Lazy::new(|| Regex::new(r#""([^"]*)"|'([^']*)'"#).unwrap());
static ATTR_SELECTOR: Lazy<Regex> = Lazy::new(|| Regex::new(r"\[[^\]{};]*\]").unwrap());

/// Décode les échappements CSS (`\72`, `\000072 `, `\@`) pour analyser le texte réellement interprété.
fn css_unescape(css: &str) -> String {
    let mut out = String::with_capacity(css.len());
    let mut it = css.chars().peekable();
    while let Some(c) = it.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        let mut hex = String::new();
        while hex.len() < 6 && it.peek().is_some_and(|h| h.is_ascii_hexdigit()) {
            hex.push(it.next().unwrap_or('0'));
        }
        if hex.is_empty() {
            match it.next() {
                Some('\n') | None => {}
                Some(x) => out.push(x),
            }
        } else {
            if it.peek().is_some_and(|w| w.is_whitespace()) {
                it.next();
            }
            out.push(u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32).unwrap_or('\u{fffd}'));
        }
    }
    out
}
/// Fonctions qui chargent une adresse écrite en simple texte, sans url().
static TEXT_URL_FN: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\b(image-set|src|image)\(").unwrap());
static WALLPAPER: Lazy<Regex> = Lazy::new(|| Regex::new(r"--wallpaper\s*:\s*([^;}]*)").unwrap());
static URL_FN: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)url\s*\(\s*['\x22]?([^'\x22)]*)").unwrap());

/// Instructions et fonctions qui chargent une ressource ou exécutent du code.
fn check_loads(css: &str, origins: &[&str]) -> ApiResult<()> {
    let lower = css.to_lowercase();
    for bad in ["@import", "expression(", "behavior:", "-moz-binding", "javascript:", "</style", "@font-face"] {
        // « scroll-behavior: » et « overscroll-behavior: » sont inoffensifs.
        let found = if bad == "behavior:" { lower.replace("scroll-behavior:", "").contains(bad) } else { lower.contains(bad) };
        if found {
            return Err(AppError::bad_request(format!("Instruction interdite dans un thème : {bad}")));
        }
    }
    if let Some(c) = TEXT_URL_FN.captures(css) {
        return Err(AppError::bad_request(format!("Fonction interdite dans un thème : {}() — utilisez url()", &c[1])));
    }
    for c in URL_FN.captures_iter(css) {
        let u = c[1].trim().to_lowercase();
        if !(u.starts_with("data:image/") || own_media(&u, origins) || u.starts_with('#')) {
            return Err(AppError::bad_request("Un thème ne peut charger que des fichiers envoyés sur Zouplin (images, GIF, vidéos de fond) ou intégrés (data:image)"));
        }
    }
    Ok(())
}

/// Refuse un CSS qui chargerait une ressource extérieure ou exécuterait du code.
/// Les fichiers hébergés sur Zouplin sont acceptés, en chemin (`/media/…`) ou en adresse complète
/// (`https://<adresse publique de Zouplin>/media/…`, ce qu'écrit le bouton « Fond d'écran »).
pub fn check_css_for(css: &str, origins: &[&str]) -> ApiResult<()> {
    if css.len() > 50_000 {
        return Err(AppError::bad_request("Thème trop long (50 000 caractères au maximum)"));
    }
    // Les commentaires et les échappements CSS (« u\72l( », « \40import ») servent à masquer
    // une instruction au filtre : on analyse le texte une fois les échappements décodés et les
    // commentaires retirés (le CSS enregistré, lui, n'est pas modifié).
    let decoded = css_unescape(css);
    // Un « /* » placé dans un texte ("/*") n'ouvre pas de commentaire pour le navigateur : ce qui suit
    // serait chargé mais invisible ici. Le CSS complet, commentaires compris, est donc contrôlé aussi.
    check_loads(&decoded, origins)?;
    let stripped = COMMENT.replace_all(&decoded, " ");
    let css: &str = &stripped;
    check_loads(css, origins)?;
    let lower = css.to_lowercase();
    // Toute adresse écrite en texte (image-set("…"), src("…"), …) doit aussi être un fichier Zouplin.
    // Mis de côté d'abord : images intégrées (url("data:image/svg+xml,…xmlns='http://…'…")) et
    // sélecteurs d'attribut (a[href^="https://"]), qui ne chargent rien.
    let no_data = DATA_URL.replace_all(css, " ");
    let no_attr = ATTR_SELECTOR.replace_all(&no_data, " ");
    for c in QUOTED.captures_iter(&no_attr) {
        let s = c.get(1).or_else(|| c.get(2)).map(|m| m.as_str()).unwrap_or("").trim().to_lowercase();
        if (s.contains("//") || s.starts_with("http")) && !own_media(&s, origins) {
            return Err(AppError::bad_request("Un thème ne peut charger que des fichiers envoyés sur Zouplin"));
        }
    }
    // Fond d'écran écrit sans url() : --wallpaper: "…" ou adresse nue.
    // (espaces, retours à la ligne et commentaires compris).
    for c in WALLPAPER.captures_iter(&lower) {
        let v = c[1].trim().trim_matches(|c| c == '"' || c == '\'');
        if v.starts_with("url(") || v.is_empty() || v == "none" {
            continue;
        }
        if !(v.starts_with("data:image/") || own_media(v, origins)) {
            return Err(AppError::bad_request("Le fond d'écran d'un thème doit être un fichier envoyé sur Zouplin"));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct ListQ {
    q: Option<String>,
    /// popular | recent | mine
    sort: Option<String>,
}

async fn list(State(st): State<AppState>, u: AuthUser, Query(q): Query<ListQ>) -> ApiResult<Json<Value>> {
    let order = match q.sort.as_deref() {
        Some("recent") => "t.created_at DESC",
        _ => "t.installs DESC, t.created_at DESC",
    };
    let mine = q.sort.as_deref() == Some("mine");
    let sql = format!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'description', t.description, 'colors', t.colors,
            'wallpaper', substring(t.css from '--wallpaper:\\s*url\\(\\s*\\x22?([^\\x22)]+)'),
            'installs', t.installs, 'created_at', t.created_at, 'updated_at', t.updated_at, 'hidden', t.hidden,
            'installed', EXISTS(SELECT 1 FROM theme_installs i WHERE i.theme_id = t.id AND i.user_id = $1),
            'author', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = t.author_id)) ORDER BY {order}), '[]')
         FROM (SELECT * FROM themes t WHERE (NOT t.hidden OR t.author_id = $1) AND ($2::text IS NULL OR t.name ILIKE '%' || $2 || '%' OR t.description ILIKE '%' || $2 || '%')
               AND (NOT $3 OR t.author_id = $1) ORDER BY {order} LIMIT 100) t"
    );
    let v: Value = sqlx::query_scalar(&sql).bind(u.id).bind(q.q.filter(|x| !x.trim().is_empty())).bind(mine).fetch_one(&st.db).await?;
    Ok(Json(v))
}

async fn one(State(st): State<AppState>, _u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let v: Option<Value> = sqlx::query_scalar(&format!(
        "SELECT to_jsonb(t) || jsonb_build_object('author', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = t.author_id)) FROM themes t WHERE id = $1 AND NOT hidden"
    ))
    .bind(id)
    .fetch_optional(&st.db)
    .await?;
    Ok(Json(v.ok_or_else(|| AppError::not_found("Thème introuvable"))?))
}

#[derive(Deserialize)]
struct ThemeReq {
    name: Option<String>,
    description: Option<String>,
    css: Option<String>,
    /// 3 couleurs d'aperçu (#rrggbb).
    colors: Option<Vec<String>>,
}

fn clean_colors(c: &Option<Vec<String>>) -> Option<Value> {
    c.as_ref().map(|l| {
        Value::Array(
            l.iter()
                .filter(|x| x.len() == 7 && x.starts_with('#') && x[1..].chars().all(|c| c.is_ascii_hexdigit()))
                .take(4)
                .map(|x| json!(x))
                .collect(),
        )
    })
}

/// Couleurs par défaut de l'éditeur : si elles n'ont pas été changées, on prend celles du CSS.
const DEFAULT_COLORS: [&str; 3] = ["#7c5cff", "#16161d", "#ffffff"];
static VAR_HEX: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)--(accent|bg|bg2|bg3|text)\s*:\s*(#[0-9a-f]{3,8})\b").unwrap());

/// Couleurs d'aperçu lues dans le CSS du thème : accent, fonds, texte (première valeur de chaque variable).
fn css_colors(css: &str) -> Vec<String> {
    let mut found: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    for c in VAR_HEX.captures_iter(css) {
        let hex = c[2].to_lowercase();
        let full = match hex.len() {
            4 => format!("#{0}{0}{1}{1}{2}{2}", &hex[1..2], &hex[2..3], &hex[3..4]),
            7 => hex,
            9 => hex[..7].to_string(),
            _ => continue,
        };
        found.entry(c[1].to_lowercase()).or_insert(full);
    }
    ["accent", "bg", "bg2", "text"].iter().filter_map(|k| found.get(*k).cloned()).collect()
}

/// Couleurs à enregistrer : celles choisies, sauf si ce sont celles par défaut et que le CSS en déclare.
fn preview_colors(chosen: &Option<Vec<String>>, css: Option<&str>) -> Option<Value> {
    let untouched = chosen.as_ref().is_none_or(|c| c.is_empty() || c.iter().map(|x| x.to_lowercase()).eq(DEFAULT_COLORS.iter().map(|x| x.to_string())));
    if untouched {
        if let Some(css) = css {
            let derived = css_colors(css);
            if derived.len() >= 2 {
                return clean_colors(&Some(derived));
            }
        }
    }
    clean_colors(chosen)
}

async fn publish(State(st): State<AppState>, u: AuthUser, Json(r): Json<ThemeReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "theme_publish")?;
    let name: String = r.name.unwrap_or_default().trim().chars().take(40).collect();
    let css = r.css.unwrap_or_default();
    if name.chars().count() < 2 || css.trim().is_empty() {
        return Err(AppError::bad_request("Un nom (2 caractères au moins) et du CSS sont nécessaires"));
    }
    check_css_for(&css, &[&st.cfg.public_url])?;
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM themes WHERE author_id = $1").bind(u.id).fetch_one(&st.db).await?;
    if n >= 20 {
        return Err(AppError::bad_request("20 thèmes publiés au maximum"));
    }
    let v: Value = sqlx::query_scalar("INSERT INTO themes (author_id, name, description, css, colors) VALUES ($1,$2,$3,$4,$5) RETURNING to_jsonb(themes)")
        .bind(u.id)
        .bind(&name)
        .bind(r.description.unwrap_or_default().trim().chars().take(300).collect::<String>())
        .bind(&css)
        .bind(preview_colors(&r.colors, Some(&css)).unwrap_or(json!([])))
        .fetch_one(&st.db)
        .await?;
    Ok(Json(v))
}

async fn update(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<ThemeReq>) -> ApiResult<Json<Value>> {
    if let Some(css) = &r.css {
        check_css_for(css, &[&st.cfg.public_url])?;
    }
    let v: Option<Value> = sqlx::query_scalar(
        "UPDATE themes SET name = COALESCE($3, name), description = COALESCE($4, description), css = COALESCE($5, css),
            colors = COALESCE($6, colors), updated_at = now()
         WHERE id = $1 AND (author_id = $2 OR $2 = 1) RETURNING to_jsonb(themes)",
    )
    .bind(id)
    .bind(u.id)
    .bind(r.name.map(|n| n.trim().chars().take(40).collect::<String>()).filter(|n| n.chars().count() >= 2))
    .bind(r.description.map(|d| d.trim().chars().take(300).collect::<String>()))
    .bind(r.css.clone())
    .bind(preview_colors(&r.colors, r.css.as_deref()))
    .fetch_optional(&st.db)
    .await?;
    Ok(Json(v.ok_or_else(|| AppError::not_found("Thème introuvable"))?))
}

/// Supprime son thème (l'Owner peut masquer celui d'un autre).
async fn remove(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let r = sqlx::query("DELETE FROM themes WHERE id = $1 AND author_id = $2").bind(id).bind(u.id).execute(&st.db).await?;
    if r.rows_affected() == 0 {
        if !u.is_owner() {
            return Err(AppError::not_found("Thème introuvable"));
        }
        sqlx::query("UPDATE themes SET hidden = TRUE WHERE id = $1").bind(id).execute(&st.db).await?;
    }
    Ok(Json(json!({ "ok": true })))
}

/// Renvoie le CSS et compte l'installation (une fois par personne).
async fn install(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let row: Option<(String, String)> = sqlx::query_as("SELECT name, css FROM themes WHERE id = $1 AND NOT hidden").bind(id).fetch_optional(&st.db).await?;
    let (name, css) = row.ok_or_else(|| AppError::not_found("Thème introuvable"))?;
    // Contrôlé aussi à l'installation : un thème publié avant un durcissement du filtre ne passe plus.
    check_css_for(&css, &[&st.cfg.public_url])?;
    let new = sqlx::query("INSERT INTO theme_installs (theme_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING").bind(id).bind(u.id).execute(&st.db).await?;
    if new.rows_affected() > 0 {
        sqlx::query("UPDATE themes SET installs = installs + 1 WHERE id = $1").bind(id).execute(&st.db).await?;
    }
    Ok(Json(json!({ "id": id, "name": name, "css": css })))
}

#[cfg(test)]
mod tests {
    use super::check_css_for;
    const O: &[&str] = &["https://chat.velox-panel.org"];

    #[test]
    fn fonds_heberges_sur_velox() {
        assert!(check_css_for(r#":root { --wallpaper: url("https://chat.velox-panel.org/media/abc.mp4"); }"#, O).is_ok());
        assert!(check_css_for(r#":root { --wallpaper: url("/media/abc.png"); }"#, O).is_ok());
        assert!(check_css_for(r#":root { --wallpaper: "https://chat.velox-panel.org/media/abc.gif"; }"#, O).is_ok());
        assert!(check_css_for("body { background: url(data:image/png;base64,AAAA); }", O).is_ok());
    }

    #[test]
    fn couleurs_du_css() {
        let css = ":root { --bg: #0b0a1c; --bg2: #120f2a; --text: #F4F1FF; --accent: #3ee6d8; --bg3: #fff; }";
        assert_eq!(super::css_colors(css), vec!["#3ee6d8", "#0b0a1c", "#120f2a", "#f4f1ff"]);
        let def = Some(vec!["#7c5cff".to_string(), "#16161d".into(), "#ffffff".into()]);
        assert_eq!(super::preview_colors(&def, Some(css)).unwrap()[0], "#3ee6d8");
        let mine = Some(vec!["#ff0000".to_string(), "#000000".into()]);
        assert_eq!(super::preview_colors(&mine, Some(css)).unwrap()[0], "#ff0000");
    }

    #[test]
    fn ressources_exterieures_refusees() {
        assert!(check_css_for(r#":root { --wallpaper: url("https://evil.example/x.png"); }"#, O).is_err());
        assert!(check_css_for(r#":root { --wallpaper: "https://evil.example/x.mp4"; }"#, O).is_err());
        assert!(check_css_for(":root { --wallpaper:\n https://evil.example/x.png; }", O).is_err());
        assert!(check_css_for(":root { --wallpaper /* x */ : https://evil.example/x.png }", O).is_err());
        assert!(check_css_for(":root { --wallpaper:\n /media/abc.png; }", O).is_ok());
        assert!(check_css_for(r#"a { background: url("https://chat.velox-panel.org.evil.example/media/x.png"); }"#, O).is_err());
        assert!(check_css_for(r#"a { background: url("/media/../api/x"); }"#, O).is_err());
        assert!(check_css_for("@import url(/media/x.css);", O).is_err());
        // Adresse cachée entre deux textes qui ressemblent à un commentaire.
        assert!(check_css_for(r#"a::before { content: "/*"; background: url(https://evil.example/x.png); } b::before { content: "*/"; }"#, O).is_err());
        assert!(check_css_for(r#"a::before { content: "\""; background: image-set("https://evil.example/x.png" 1x); }"#, O).is_err());
        assert!(check_css_for(r#"a { background: -webkit-image-set("/media/a[" 1x, "https://evil.example/x" 2x, "/media/]" 3x); }"#, O).is_err());
        assert!(check_css_for("/* Thème : https://exemple.fr, l'image (fond) */ a { color: red; scroll-behavior: smooth; background-image: url(/media/a.png); }", O).is_ok());
    }
}
