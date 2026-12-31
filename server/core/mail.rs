//! Envoi d'e-mails (codes de vérification) par l'API de Resend.
//! Sans RESEND_API_KEY, l'envoi est désactivé : l'inscription ne demande alors aucune vérification.

use chrono::{Duration as ChronoDuration, Utc};
use serde_json::json;

use crate::{
    error::{ApiResult, AppError},
    security::crypto,
    state::AppState,
};

/// Durée de validité d'un code.
const CODE_TTL_MIN: i64 = 15;
/// Délai minimal entre deux envois au même compte.
const RESEND_COOLDOWN_S: i64 = 60;
/// Essais par code avant qu'il soit annulé.
const MAX_ATTEMPTS: i32 = 5;

pub fn enabled(st: &AppState) -> bool {
    !st.cfg.resend_api_key.is_empty()
}

/// Envoie un e-mail ; renvoie une erreur lisible si le service refuse.
pub async fn send(st: &AppState, to: &str, subject: &str, html: String, text: String) -> ApiResult<()> {
    if !enabled(st) {
        return Err(AppError::bad_request("L'envoi d'e-mails n'est pas configuré"));
    }
    let res = st
        .http
        // RESEND_API_URL : faux service local pendant les essais, aucun vrai mail n'est envoyé.
        .post(std::env::var("RESEND_API_URL").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "https://api.resend.com/emails".into()))
        .bearer_auth(&st.cfg.resend_api_key)
        .json(&json!({ "from": st.cfg.mail_from, "to": [to], "subject": subject, "html": html, "text": text }))
        .send()
        .await
        .map_err(|e| {
            tracing::error!("envoi d'e-mail impossible : {e}");
            AppError::unavailable("Envoi de l'e-mail impossible, réessayez plus tard")
        })?;
    if !res.status().is_success() {
        let status = res.status();
        let body = res.text().await.unwrap_or_default();
        tracing::error!("Resend a refusé l'e-mail ({status}) : {}", body.chars().take(300).collect::<String>());
        return Err(AppError::unavailable("Envoi de l'e-mail impossible, réessayez plus tard"));
    }
    Ok(())
}

fn code_mail(code: &str, purpose: &str, site: &str) -> (String, String, String) {
    let site_label = site.trim_start_matches("https://").trim_start_matches("http://").trim_end_matches('/');
    let (subject, intro) = match purpose {
        "login" => ("Votre code de connexion Zouplin", "Voici votre code pour vous connecter à Zouplin :"),
        _ => ("Vérifiez votre adresse e-mail Zouplin", "Voici votre code pour vérifier votre adresse e-mail sur Zouplin :"),
    };
    let html = format!(
        r#"<div style="font-family:Inter,Segoe UI,Arial,sans-serif;background:#000;color:#ededed;padding:32px">
<div style="max-width:440px;margin:0 auto;background:#0a0a0a;border:1px solid #262626;border-radius:12px;padding:28px">
<div style="font-weight:800;letter-spacing:.2em;font-size:14px;margin-bottom:20px">Zouplin</div>
<p style="margin:0 0 16px;font-size:15px">{intro}</p>
<div style="font-size:32px;font-weight:700;letter-spacing:.35em;background:#161616;border-radius:8px;padding:16px;text-align:center">{code}</div>
<p style="margin:16px 0 0;color:#8f8f8f;font-size:13px">Ce code expire dans {CODE_TTL_MIN} minutes. Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail : personne ne pourra l'utiliser sans votre mot de passe.</p>
<div style="border-top:1px solid #262626;margin-top:24px;padding-top:20px;text-align:center">
<a href="{site}" style="display:inline-block;background:#fafafa;color:#000;text-decoration:none;font-weight:600;font-size:14px;padding:10px 22px;border-radius:8px">Ouvrir Zouplin</a>
<p style="margin:12px 0 0;font-size:12px;color:#8f8f8f"><a href="{site}" style="color:#8f8f8f">{site_label}</a></p>
</div>
</div></div>"#
    );
    let text = format!("{intro}\n\n{code}\n\nCe code expire dans {CODE_TTL_MIN} minutes. Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail.\n\nOuvrir Zouplin : {site}");
    (subject.to_string(), html, text)
}

fn six_digits() -> String {
    use rand::Rng;
    format!("{:06}", rand::thread_rng().gen_range(0..1_000_000))
}

/// Crée un code à 6 chiffres, l'enregistre (haché) et l'envoie par e-mail.
pub async fn send_code(st: &AppState, user_id: i64, purpose: &str) -> ApiResult<()> {
    let last: Option<chrono::DateTime<Utc>> =
        sqlx::query_scalar("SELECT sent_at FROM email_codes WHERE user_id = $1 AND purpose = $2")
            .bind(user_id)
            .bind(purpose)
            .fetch_optional(&st.db)
            .await?;
    if let Some(t) = last {
        let wait = RESEND_COOLDOWN_S - (Utc::now() - t).num_seconds();
        if wait > 0 {
            return Err(AppError::too_many(format!("Un code vient d'être envoyé. Patientez {wait} s avant d'en demander un autre.")));
        }
    }
    let (email,): (String,) = sqlx::query_as("SELECT email FROM users WHERE id = $1").bind(user_id).fetch_one(&st.db).await?;
    let code = six_digits();
    sqlx::query(
        "INSERT INTO email_codes (user_id, purpose, code_hash, expires_at, attempts, sent_at) VALUES ($1,$2,$3,$4,0,now())
         ON CONFLICT (user_id, purpose) DO UPDATE SET code_hash = $3, expires_at = $4, attempts = 0, sent_at = now()",
    )
    .bind(user_id)
    .bind(purpose)
    .bind(crypto::sha256_hex(&code))
    .bind(Utc::now() + ChronoDuration::minutes(CODE_TTL_MIN))
    .execute(&st.db)
    .await?;
    let (subject, html, text) = code_mail(&code, purpose, &st.cfg.public_url);
    send(st, &email, &subject, html, text).await
}

/// Vérifie un code ; il ne sert qu'une fois et s'annule après 5 erreurs.
pub async fn check_code(st: &AppState, user_id: i64, purpose: &str, code: &str) -> ApiResult<bool> {
    let code = code.trim().replace(' ', "");
    // L'essai est compté avant la vérification : des requêtes simultanées ne dépassent pas la limite.
    let row: Option<(String, chrono::DateTime<Utc>, i32)> = sqlx::query_as(
        "UPDATE email_codes SET attempts = least(attempts, 1000) + 1 WHERE user_id = $1 AND purpose = $2 RETURNING code_hash, expires_at, attempts",
    )
    .bind(user_id)
    .bind(purpose)
    .fetch_optional(&st.db)
    .await?;
    let Some((hash, expires, attempts)) = row else { return Ok(false) };
    if expires < Utc::now() || attempts > MAX_ATTEMPTS {
        return Err(AppError::bad_request("Ce code a expiré. Demandez-en un nouveau."));
    }
    if crypto::sha256_hex(&code) != hash {
        return Ok(false);
    }
    // Un seul des envois simultanés du bon code est accepté.
    let used = sqlx::query("DELETE FROM email_codes WHERE user_id = $1 AND purpose = $2 AND code_hash = $3")
        .bind(user_id)
        .bind(purpose)
        .bind(&hash)
        .execute(&st.db)
        .await?;
    Ok(used.rows_affected() == 1)
}

// ------------------------------------------------------------------ E-mails d'information (fondateur)

use axum::{
    extract::{Query, State},
    response::Html,
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::Value;

use crate::auth::AuthUser;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/me/email/news", post(set_news))
        .route("/mail/unsubscribe", get(unsubscribe))
        .route("/admin/mail/audience", get(audience))
        .route("/admin/mail/broadcast", post(broadcast))
}

#[derive(Deserialize)]
struct NewsReq {
    enabled: bool,
}

/// Accepte ou refuse les e-mails d'information de Zouplin.
async fn set_news(State(st): State<AppState>, u: AuthUser, Json(r): Json<NewsReq>) -> ApiResult<Json<Value>> {
    if r.enabled {
        let (verified,): (bool,) =
            sqlx::query_as("SELECT email_verified FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await?;
        if !verified {
            return Err(AppError::bad_request("Vérifiez d'abord votre adresse e-mail"));
        }
    }
    sqlx::query("UPDATE users SET email_news = $2 WHERE id = $1").bind(u.id).bind(r.enabled).execute(&st.db).await?;
    Ok(Json(json!({ "email_news": r.enabled })))
}

/// Jeton de désinscription propre à chaque compte : le lien marche sans se connecter,
/// mais personne ne peut désinscrire quelqu'un d'autre sans le connaître.
fn unsub_token(st: &AppState, user_id: i64) -> String {
    use hmac::{Hmac, Mac};
    let mut mac = <Hmac<sha2::Sha256> as Mac>::new_from_slice(&st.cfg.secret_key).expect("clé HMAC");
    mac.update(format!("unsubscribe:{user_id}").as_bytes());
    hex::encode(&mac.finalize().into_bytes()[..16])
}

fn unsub_url(st: &AppState, user_id: i64) -> String {
    format!("{}/api/mail/unsubscribe?u={user_id}&t={}", st.cfg.public_url.trim_end_matches('/'), unsub_token(st, user_id))
}

#[derive(Deserialize)]
struct UnsubQuery {
    u: i64,
    t: String,
}

async fn unsubscribe(State(st): State<AppState>, Query(q): Query<UnsubQuery>) -> Html<String> {
    let ok = unsub_token(&st, q.u) == q.t
        && sqlx::query("UPDATE users SET email_news = FALSE WHERE id = $1").bind(q.u).execute(&st.db).await.is_ok();
    let msg = if ok {
        "Vous ne recevrez plus les e-mails d'information de Zouplin. Vous pouvez les réactiver dans Paramètres, Compte."
    } else {
        "Ce lien de désinscription n'est pas valide."
    };
    Html(format!(
        r#"<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Zouplin</title>
<body style="margin:0;font-family:Inter,Segoe UI,Arial,sans-serif;background:#000;color:#ededed;display:grid;place-items:center;min-height:100vh">
<div style="max-width:420px;padding:28px;background:#0a0a0a;border:1px solid #262626;border-radius:12px;text-align:center">
<div style="font-weight:800;letter-spacing:.2em;margin-bottom:16px">Zouplin</div><p>{msg}</p>
<a href="{site}" style="color:#ededed">Ouvrir Zouplin</a></div></body></html>"#,
        site = st.cfg.public_url
    ))
}

fn owner(u: &AuthUser) -> ApiResult<()> {
    if !u.is_owner() {
        return Err(AppError::forbidden("Réservé au fondateur de Zouplin"));
    }
    Ok(())
}

async fn audience(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM users WHERE email_news AND email_verified").fetch_one(&st.db).await?;
    Ok(Json(json!({ "count": n, "enabled": enabled(&st) })))
}

/// Ne garde que la mise en forme produite par l'éditeur : gras, italique, souligné, tailles,
/// alignement, listes, liens et images (https). Tout le reste (scripts, styles libres…) est retiré.
/// Les images envoyées sur Zouplin (« /media/… ») reçoivent l'adresse complète du site.
pub fn sanitize_body(html: &str, site: &str) -> String {
    let html = html.replace("src=\"/media/", &format!("src=\"{}/media/", site.trim_end_matches('/')));
    use std::collections::{HashMap, HashSet};
    let tags: HashSet<&str> =
        ["b", "strong", "i", "em", "u", "s", "strike", "p", "div", "br", "ul", "ol", "li", "a", "h1", "h2", "h3", "span", "font", "blockquote", "img"]
            .into_iter()
            .collect();
    let mut attrs: HashMap<&str, HashSet<&str>> = HashMap::new();
    attrs.insert("font", ["size"].into_iter().collect());
    attrs.insert("img", ["src", "alt", "width"].into_iter().collect());
    attrs.insert("a", ["href", "title"].into_iter().collect());
    let generic: HashSet<&str> = ["style", "align"].into_iter().collect();
    ammonia::Builder::default()
        .tags(tags)
        .tag_attributes(attrs)
        .generic_attributes(generic)
        .filter_style_properties(
            ["text-align", "font-size", "font-weight", "font-style", "text-decoration", "max-width", "width", "height", "border-radius", "display", "margin"]
                .into_iter()
                .collect(),
        )
        .url_schemes(["https", "http", "mailto"].into_iter().collect())
        .link_rel(Some("noopener noreferrer"))
        .clean(&html)
        .to_string()
}

fn news_mail(st: &AppState, body: &str, unsub: &str) -> String {
    format!(
        r#"<div style="font-family:Inter,Segoe UI,Arial,sans-serif;background:#000;color:#ededed;padding:32px">
<div style="max-width:560px;margin:0 auto;background:#0a0a0a;border:1px solid #262626;border-radius:12px;padding:28px">
<div style="font-weight:800;letter-spacing:.2em;font-size:14px;margin-bottom:20px">Zouplin</div>
<div style="font-size:15px;line-height:1.6;color:#ededed">{body}</div>
<div style="border-top:1px solid #262626;margin-top:24px;padding-top:20px;text-align:center">
<a href="{site}" style="display:inline-block;background:#fafafa;color:#000;text-decoration:none;font-weight:600;font-size:14px;padding:10px 22px;border-radius:8px">Ouvrir Zouplin</a>
<p style="margin:14px 0 0;font-size:12px;color:#8f8f8f">Vous recevez cet e-mail car vous avez accepté les e-mails d'information de Zouplin.
<a href="{unsub}" style="color:#8f8f8f">Se désinscrire</a></p>
</div></div></div>"#,
        site = st.cfg.public_url
    )
}

/// Texte brut de secours pour les messageries qui n'affichent pas le HTML.
fn html_to_text(html: &str) -> String {
    let spaced = html
        .replace("<br>", "\n")
        .replace("</p>", "\n")
        .replace("</div>", "\n")
        .replace("</li>", "\n");
    let mut out = String::new();
    let mut in_tag = false;
    for c in spaced.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    out.replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"")
}

#[derive(Deserialize)]
struct BroadcastReq {
    subject: String,
    html: String,
}

/// Envoie un e-mail à toutes les personnes qui ont accepté les e-mails d'information
/// et vérifié leur adresse, par lots de 100 (limite de l'API de Resend).
async fn broadcast(State(st): State<AppState>, u: AuthUser, Json(r): Json<BroadcastReq>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    if !enabled(&st) {
        return Err(AppError::bad_request("L'envoi d'e-mails n'est pas configuré"));
    }
    let subject = r.subject.trim().to_string();
    if subject.is_empty() || subject.chars().count() > 150 {
        return Err(AppError::bad_request("L'objet doit faire entre 1 et 150 caractères"));
    }
    let body = sanitize_body(&r.html, &st.cfg.public_url);
    if html_to_text(&body).trim().is_empty() && !body.contains("<img") {
        return Err(AppError::bad_request("Le message est vide"));
    }
    if body.len() > 100_000 {
        return Err(AppError::bad_request("Le message est trop long"));
    }
    let people: Vec<(i64, String)> =
        sqlx::query_as("SELECT id, email FROM users WHERE email_news AND email_verified ORDER BY id").fetch_all(&st.db).await?;
    if people.is_empty() {
        return Err(AppError::bad_request("Personne n'a encore accepté de recevoir les e-mails"));
    }
    let text_body = html_to_text(&body);
    let (mut sent, mut failed, mut last_error) = (0usize, 0usize, None::<String>);
    for chunk in people.chunks(100) {
        let batch: Vec<Value> = chunk
            .iter()
            .map(|(id, email)| {
                let unsub = unsub_url(&st, *id);
                json!({
                    "from": st.cfg.mail_from,
                    "to": [email],
                    "subject": subject,
                    "html": news_mail(&st, &body, &unsub),
                    "text": format!("{text_body}\n\nOuvrir Zouplin : {}\nSe désinscrire : {unsub}", st.cfg.public_url),
                    "headers": { "List-Unsubscribe": format!("<{unsub}>") },
                })
            })
            .collect();
        match st.http.post("https://api.resend.com/emails/batch").bearer_auth(&st.cfg.resend_api_key).json(&batch).send().await {
            Ok(res) if res.status().is_success() => sent += chunk.len(),
            Ok(res) => {
                failed += chunk.len();
                let status = res.status();
                let txt = res.text().await.unwrap_or_default();
                tracing::error!("envoi groupé refusé ({status}) : {}", txt.chars().take(300).collect::<String>());
                last_error = Some(if status.as_u16() == 429 {
                    "Limite d'envoi atteinte (100 e-mails par jour avec l'offre gratuite de Resend)".into()
                } else {
                    format!("Resend a refusé l'envoi ({status})")
                });
            }
            Err(e) => {
                failed += chunk.len();
                tracing::error!("envoi groupé impossible : {e}");
                last_error = Some("Connexion à Resend impossible".into());
            }
        }
    }
    crate::security::log_event(&st.db, "mail_broadcast", Some(u.id), "", json!({ "subject": subject, "sent": sent, "failed": failed }));
    Ok(Json(json!({ "sent": sent, "failed": failed, "error": last_error })))
}

#[cfg(test)]
mod tests {
    #[test]
    fn nettoyage_du_message() {
        let out = super::sanitize_body(
            r#"<b>Gras</b><script>alert(1)</script><div style="text-align: center; position: fixed">Centre</div><font size="5">Grand</font><img src="javascript:alert(1)" onerror="alert(1)"><a href="javascript:alert(1)">x</a><a href="https://velox-panel.org"><img src="/media/a.png" width="200" style="max-width: 100%; width: 200px"></a>"#,
            "https://chat.velox-panel.org",
        );
        assert!(out.contains("<b>Gras</b>"));
        assert!(!out.contains("script"));
        assert!(out.contains("text-align"));
        assert!(!out.contains("position"));
        assert!(out.contains(r#"<font size="5">"#));
        assert!(!out.contains("javascript"));
        assert!(!out.contains("onerror"));
        assert!(out.contains(r#"src="https://chat.velox-panel.org/media/a.png""#));
        assert!(out.contains(r#"width="200""#), "{out}");
        assert!(out.contains(r#"href="https://velox-panel.org""#), "{out}");
    }
}
