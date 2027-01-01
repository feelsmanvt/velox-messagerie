//! Avis sur les serveurs, et retrait d'un serveur de la vitrine par l'Owner de Zouplin.
//!
//! L'équipe d'un serveur peut répondre à un avis et le signaler, jamais le supprimer : seule
//! l'équipe Zouplin en retire un. Un avis retiré ne peut pas être republié.

use axum::{
    extract::{Path, Query, State},
    routing::{delete, get, put},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use super::{audit, member_perms, pages, perm, require_perm};
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    notifications::notify,
    state::AppState,
    users::MINI_USER_SQL,
};

/// Jours passés dans le serveur avant de pouvoir donner son avis.
const MIN_DAYS: i64 = 7;
/// Nombre d'avis à partir duquel la note est affichée.
pub const MIN_REVIEWS: i64 = 5;
const PAGE: i64 = 20;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/server-pages/{slug}/reviews", get(public_list))
        .route("/servers/{id}/reviews", get(list))
        .route("/servers/{id}/review", get(mine).put(publish).delete(withdraw))
        .route("/reviews/{rid}/reply", put(reply))
        .route("/reviews/{rid}", delete(remove))
        .route("/admin/showcase", get(removed_list))
        .route("/admin/showcase/{server}", get(target).post(take_down).delete(put_back))
}

/// Note affichée (vide sous 5 avis) et nombre d'avis d'un serveur `s`, pour les listes.
pub const RATING_SQL: &str = "(SELECT jsonb_build_object('count', count(*), 'avg', CASE WHEN count(*) >= 5 THEN round(avg(v.stars), 1) END)
    FROM server_reviews v WHERE v.server_id = s.id AND v.removed_at IS NULL)";

pub async fn summary(st: &AppState, server_id: i64) -> ApiResult<Value> {
    Ok(sqlx::query_scalar(
        "SELECT jsonb_build_object('count', count(*), 'avg', CASE WHEN count(*) >= $2 THEN round(avg(stars), 1) END,
            'dist', jsonb_build_array(count(*) FILTER (WHERE stars = 5), count(*) FILTER (WHERE stars = 4), count(*) FILTER (WHERE stars = 3),
                                      count(*) FILTER (WHERE stars = 2), count(*) FILTER (WHERE stars = 1)))
           FROM server_reviews WHERE server_id = $1 AND removed_at IS NULL",
    )
    .bind(server_id)
    .bind(MIN_REVIEWS)
    .fetch_one(&st.db)
    .await?)
}

#[derive(Deserialize)]
struct ListQ {
    /// recent, best ou worst
    sort: Option<String>,
    offset: Option<i64>,
}

async fn page_of(st: &AppState, server_id: i64, q: &ListQ) -> ApiResult<Value> {
    let order = match q.sort.as_deref() {
        Some("best") => "v.stars DESC, v.updated_at DESC, v.id DESC",
        Some("worst") => "v.stars, v.updated_at DESC, v.id DESC",
        _ => "v.updated_at DESC, v.id DESC",
    };
    let items: Vec<Value> = sqlx::query_scalar(&format!(
        "SELECT jsonb_build_object('id', v.id, 'stars', v.stars, 'content', v.content, 'since', v.member_since, 'at', v.updated_at,
                'reply', v.reply, 'reply_at', v.reply_at, 'user', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = v.user_id))
           FROM server_reviews v WHERE v.server_id = $1 AND v.removed_at IS NULL ORDER BY {order} LIMIT $2 OFFSET $3"
    ))
    .bind(server_id)
    .bind(PAGE)
    .bind(q.offset.unwrap_or(0).clamp(0, 100_000))
    .fetch_all(&st.db)
    .await?;
    Ok(json!({"summary": summary(st, server_id).await?, "more": items.len() as i64 == PAGE, "items": items}))
}

/// Sans compte : seulement le nom affiché, la photo et l'avis.
async fn public_list(State(st): State<AppState>, Path(slug): Path<String>, Query(q): Query<ListQ>) -> ApiResult<Json<Value>> {
    let sid = pages::page_server(&st, &slug).await?;
    let mut v = page_of(&st, sid, &q).await?;
    for r in v["items"].as_array_mut().into_iter().flatten() {
        let u = r["user"].take();
        r["user"] = json!({"username": u["username"], "display_name": u["display_name"], "avatar_url": u["avatar_url"]});
    }
    Ok(Json(v))
}

async fn list(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Query(q): Query<ListQ>) -> ApiResult<Json<Value>> {
    if member_perms(&st, id, u.id).await?.is_none() && !pages::open_to_all(&st, id).await? {
        return Err(AppError::forbidden("Vous n'êtes pas membre de ce serveur"));
    }
    Ok(Json(page_of(&st, id, &q).await?))
}

// ------------------------------------------------------------------ Son propre avis

/// Date d'arrivée, si la personne peut donner son avis ; sinon la raison du refus.
async fn eligible(st: &AppState, id: i64, user_id: i64) -> ApiResult<Result<DateTime<Utc>, String>> {
    let p = member_perms(st, id, user_id).await?;
    let Some(p) = p else { return Ok(Err("Il faut être membre du serveur pour donner son avis".into())) };
    if p & perm::MANAGE_SERVER != 0 {
        return Ok(Err("Les personnes qui gèrent le serveur ne peuvent pas donner leur avis".into()));
    }
    let (since, bot): (DateTime<Utc>, bool) =
        sqlx::query_as("SELECT m.joined_at, u.is_bot FROM server_members m JOIN users u ON u.id = m.user_id WHERE m.server_id = $1 AND m.user_id = $2").bind(id).bind(user_id).fetch_one(&st.db).await?;
    if bot {
        return Ok(Err("Un bot ne peut pas donner d'avis".into()));
    }
    let left = (since + chrono::Duration::days(MIN_DAYS) - Utc::now()).num_minutes();
    if left > 0 {
        let days = (left + 1439) / 1440;
        return Ok(Err(format!("Vous pourrez donner votre avis dans {days} jour{}", if days > 1 { "s" } else { "" })));
    }
    Ok(Ok(since))
}

async fn mine(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let row: Option<(i32, String, bool)> =
        sqlx::query_as("SELECT stars, content, removed_at IS NOT NULL FROM server_reviews WHERE server_id = $1 AND user_id = $2").bind(id).bind(u.id).fetch_optional(&st.db).await?;
    if row.as_ref().is_some_and(|r| r.2) {
        return Ok(Json(json!({"can": false, "reason": "Votre avis a été retiré par l'équipe Zouplin", "review": null})));
    }
    let e = eligible(&st, id, u.id).await?;
    Ok(Json(json!({"can": e.is_ok(), "reason": e.err(), "review": row.map(|r| json!({"stars": r.0, "content": r.1}))})))
}

/// Texte simple : ni caractère de contrôle, ni plus de deux lignes vides.
fn clean(text: &str, max: usize) -> ApiResult<String> {
    let t: String = text.chars().filter(|c| *c == '\n' || !c.is_control()).collect();
    let t = t.trim().to_string();
    if t.chars().count() > max {
        return Err(AppError::bad_request(format!("{max} caractères maximum")));
    }
    Ok(t)
}

#[derive(Deserialize)]
struct ReviewReq {
    stars: i32,
    #[serde(default)]
    content: String,
}

async fn publish(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<ReviewReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "review")?;
    if !(1..=5).contains(&r.stars) {
        return Err(AppError::bad_request("Choisissez une note de 1 à 5 étoiles"));
    }
    let content = clean(&r.content, 1000)?;
    let since = eligible(&st, id, u.id).await?.map_err(AppError::forbidden)?;
    let done = sqlx::query(
        "INSERT INTO server_reviews (server_id, user_id, stars, content, member_since) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (server_id, user_id) DO UPDATE SET stars = $3, content = $4, updated_at = now() WHERE server_reviews.removed_at IS NULL",
    )
    .bind(id)
    .bind(u.id)
    .bind(r.stars)
    .bind(&content)
    .bind(since)
    .execute(&st.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::forbidden("Votre avis a été retiré par l'équipe Zouplin"));
    }
    Ok(Json(json!({"ok": true})))
}

/// On peut retirer son avis même après avoir quitté le serveur.
async fn withdraw(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    sqlx::query("DELETE FROM server_reviews WHERE server_id = $1 AND user_id = $2 AND removed_at IS NULL").bind(id).bind(u.id).execute(&st.db).await?;
    Ok(Json(json!({"ok": true})))
}

// ------------------------------------------------------------------ Équipe du serveur et équipe Zouplin

#[derive(Deserialize)]
struct ReplyReq {
    text: String,
}

async fn find(st: &AppState, rid: i64) -> ApiResult<(i64, i64, String)> {
    sqlx::query_as("SELECT v.server_id, v.user_id, s.name FROM server_reviews v JOIN servers s ON s.id = v.server_id WHERE v.id = $1 AND v.removed_at IS NULL")
        .bind(rid)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::not_found("Avis introuvable"))
}

/// Réponse de l'équipe du serveur (texte vide : réponse retirée).
async fn reply(State(st): State<AppState>, u: AuthUser, Path(rid): Path<i64>, Json(r): Json<ReplyReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "review")?;
    let (sid, author, name) = find(&st, rid).await?;
    require_perm(&st, sid, u.id, perm::MANAGE_SERVER).await?;
    let text = clean(&r.text, 1000)?;
    let first: bool = sqlx::query_scalar("SELECT reply IS NULL FROM server_reviews WHERE id = $1").bind(rid).fetch_one(&st.db).await?;
    sqlx::query("UPDATE server_reviews SET reply = NULLIF($2, ''), reply_at = CASE WHEN $2 = '' THEN NULL ELSE now() END WHERE id = $1").bind(rid).bind(&text).execute(&st.db).await?;
    audit(&st, sid, u.id, "review_reply", "server", Some(sid), json!({"review": rid, "removed": text.is_empty()})).await;
    if first && !text.is_empty() {
        notify(&st, author, "server_notice", json!({"server_id": sid, "server_name": name, "text": format!("L'équipe de « {name} » a répondu à votre avis")})).await;
    }
    Ok(Json(json!({"ok": true})))
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path(rid): Path<i64>) -> ApiResult<Json<Value>> {
    crate::auth::staff::require(&st, &u, "reviews").await?;
    let (sid, author, name) = find(&st, rid).await?;
    sqlx::query("UPDATE server_reviews SET removed_at = now() WHERE id = $1").bind(rid).execute(&st.db).await?;
    crate::security::log_event(&st.db, "review_removed", Some(u.id), "", json!({"review": rid, "server_id": sid, "author": author}));
    notify(&st, author, "server_notice", json!({"server_id": sid, "server_name": name, "text": format!("Votre avis sur « {name} » a été retiré par l'équipe Zouplin")})).await;
    Ok(Json(json!({"ok": true})))
}

// ------------------------------------------------------------------ Vitrine (Owner de Zouplin)

fn owner(u: &AuthUser) -> ApiResult<()> {
    if u.is_owner() {
        return Ok(());
    }
    Err(AppError::forbidden("Réservé à l'Owner de Zouplin"))
}

/// `id:12` (depuis Découvrir) ou adresse de la page publique.
async fn resolve(st: &AppState, server: &str) -> ApiResult<(i64, String, i64)> {
    let id = match server.strip_prefix("id:") {
        Some(n) => n.parse().map_err(|_| AppError::bad_request("Serveur invalide"))?,
        None => pages::page_server(st, server).await?,
    };
    sqlx::query_as("SELECT id, name, owner_id FROM servers WHERE id = $1").bind(id).fetch_optional(&st.db).await?.ok_or_else(|| AppError::not_found("Serveur introuvable"))
}

async fn removed_list(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    owner(&u)?;
    Ok(Json(
        sqlx::query_scalar(
            "SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'icon_url', s.icon_url, 'reason', r.reason, 'at', r.removed_at,
                    'slug', (SELECT slug FROM server_pages p WHERE p.server_id = s.id AND p.enabled)) ORDER BY r.removed_at DESC), '[]')
               FROM showcase_removals r JOIN servers s ON s.id = r.server_id",
        )
        .fetch_one(&st.db)
        .await?,
    ))
}

const NEWS_SQL: &str = "SELECT id, name FROM channels WHERE server_id = $1 AND kind = 'announcement' AND NOT season_closed ORDER BY channel_is_public(id) DESC, position, id";

async fn target(State(st): State<AppState>, u: AuthUser, Path(server): Path<String>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let (id, name, _) = resolve(&st, &server).await?;
    let list: Vec<(i64, String)> = sqlx::query_as(NEWS_SQL).bind(id).fetch_all(&st.db).await?;
    Ok(Json(json!({"id": id, "name": name, "channels": list.iter().map(|c| json!({"id": c.0, "name": c.1})).collect::<Vec<_>>()})))
}

#[derive(Deserialize)]
struct TakeDown {
    reason: String,
    channel_id: Option<i64>,
}

async fn take_down(State(st): State<AppState>, u: AuthUser, Path(server): Path<String>, Json(r): Json<TakeDown>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let (id, name, server_owner) = resolve(&st, &server).await?;
    let reason = super::announce::plain(&clean(&r.reason, 1000)?);
    if reason.is_empty() {
        return Err(AppError::bad_request("Écrivez la raison"));
    }
    let list: Vec<(i64, String)> = sqlx::query_as(NEWS_SQL).bind(id).fetch_all(&st.db).await?;
    let channel = match r.channel_id {
        Some(c) if list.iter().any(|x| x.0 == c) => Some(c),
        Some(_) => return Err(AppError::bad_request("Ce salon d'annonces n'appartient pas à ce serveur")),
        None => None,
    };
    sqlx::query("INSERT INTO showcase_removals (server_id, reason) VALUES ($1, $2) ON CONFLICT (server_id) DO UPDATE SET reason = $2, removed_at = now()").bind(id).bind(&reason).execute(&st.db).await?;
    audit(&st, id, u.id, "showcase_removed", "server", Some(id), json!({"reason": reason})).await;
    let text = format!("L'équipe Zouplin a retiré ce serveur de la vitrine et de Découvrir. Raison : {reason}");
    let posted = match channel {
        Some(c) => messaging::post_system_message(&st, c, &text, vec![]).await.is_ok(),
        None => false,
    };
    if !posted {
        notify(&st, server_owner, "server_notice", json!({"server_id": id, "server_name": name, "tab": "page", "text": format!("« {name} » a été retiré de la vitrine et de Découvrir. Raison : {reason}")})).await;
    }
    Ok(Json(json!({"ok": true, "posted": posted})))
}

async fn put_back(State(st): State<AppState>, u: AuthUser, Path(server): Path<String>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let (id, name, server_owner) = resolve(&st, &server).await?;
    let n = sqlx::query("DELETE FROM showcase_removals WHERE server_id = $1").bind(id).execute(&st.db).await?.rows_affected();
    if n > 0 {
        audit(&st, id, u.id, "showcase_restored", "server", Some(id), json!({})).await;
        notify(&st, server_owner, "server_notice", json!({"server_id": id, "server_name": name, "tab": "page", "text": format!("« {name} » est de retour dans la vitrine et dans Découvrir")})).await;
    }
    Ok(Json(json!({"ok": true})))
}

#[cfg(test)]
mod tests {
    #[test]
    fn texts() {
        assert_eq!(super::clean("  Très bien\u{0007} \n", 20).unwrap(), "Très bien");
        assert!(super::clean("trop long", 4).is_err());
    }
}
