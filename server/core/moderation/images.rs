//! Images déjà supprimées : quand l'équipe retire l'image de quelqu'un, elle ne peut plus revenir.
//! Seule une empreinte est gardée, jamais l'image. Salons des serveurs seulement, jamais les
//! conversations privées.

use axum::{
    extract::{Path, State},
    routing::{delete, get},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging::ChannelCtx,
    servers::{self, perm},
    state::AppState,
    users::MINI_USER_SQL,
};

/// Différences acceptées, sur 128 : image réduite ou enregistrée à nouveau.
const NEAR: u32 = 12;
const MAX: i64 = 2000;

pub fn routes() -> Router<AppState> {
    Router::new().route("/servers/{id}/blocked-images", get(read).put(write)).route("/servers/{id}/blocked-images/{bid}", delete(remove))
}

struct Print {
    sha: Vec<u8>,
    look: Option<Vec<u8>>,
}

/// Empreinte visuelle : compare chaque case d'une réduction 9 × 9 à sa voisine de droite et du dessous.
/// `None` pour une image presque unie : toutes se ressembleraient.
fn look(gray: &[u8; 81]) -> Option<[u8; 16]> {
    let (min, max) = (gray.iter().min()?, gray.iter().max()?);
    if max - min < 24 {
        return None;
    }
    let mut out = [0u8; 16];
    for y in 0..8 {
        for x in 0..8 {
            let i = y * 8 + x;
            let p = gray[y * 9 + x];
            if p > gray[y * 9 + x + 1] {
                out[i / 8] |= 1 << (i % 8);
            }
            if p > gray[(y + 1) * 9 + x] {
                out[8 + i / 8] |= 1 << (i % 8);
            }
        }
    }
    // Trop peu de contours : une photo d'un ciel ne doit pas en bloquer une autre.
    let ones = ones(&out);
    (12..=116).contains(&ones).then_some(out)
}

fn ones(b: &[u8]) -> u32 {
    b.iter().map(|x| x.count_ones()).sum()
}

fn far(a: &[u8], b: &[u8]) -> u32 {
    if a.len() != b.len() {
        return 128;
    }
    a.iter().zip(b).map(|(x, y)| (x ^ y).count_ones()).sum()
}

fn decode(data: &[u8]) -> Option<[u8; 16]> {
    let mut r = image::ImageReader::new(std::io::Cursor::new(data)).with_guessed_format().ok()?;
    // Une petite image compressée peut en cacher une énorme.
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(160 * 1024 * 1024);
    r.limits(limits);
    let img = r.decode().ok()?;
    // Fond blanc sous la transparence, comme à l'écran d'un aperçu.
    let small = img.thumbnail_exact(72, 72).to_rgba8();
    let mut cells = [0u32; 81];
    for (x, y, p) in small.enumerate_pixels() {
        let a = p[3] as u32;
        let l = (p[0] as u32 * 299 + p[1] as u32 * 587 + p[2] as u32 * 114) / 1000;
        cells[(y / 8 * 9 + x / 8) as usize] += (l * a + 255 * (255 - a)) / 255;
    }
    look(&cells.map(|c| (c / 64) as u8))
}

/// Une image à la fois : le décodage prend de la mémoire.
static TURN: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

async fn print(st: &AppState, a: &Value) -> Option<Print> {
    let url = a["url"].as_str()?;
    if !a["mime"].as_str()?.starts_with("image/") || !crate::media::is_own(url) {
        return None;
    }
    let path = st.cfg.media_dir.join(url.strip_prefix("/media/")?);
    if tokio::fs::metadata(&path).await.ok()?.len() > 30 * 1024 * 1024 {
        return None;
    }
    let _turn = TURN.acquire().await.ok()?;
    let data = tokio::fs::read(path).await.ok()?;
    tokio::task::spawn_blocking(move || Print { sha: Sha256::digest(&data).to_vec(), look: decode(&data).map(|l| l.to_vec()) }).await.ok()
}

async fn settings(st: &AppState, id: i64) -> ApiResult<(bool, bool, i32)> {
    Ok(sqlx::query_as("SELECT enabled, alert, keep_days FROM image_guard WHERE server_id = $1").bind(id).fetch_optional(&st.db).await?.unwrap_or((false, true, 365)))
}

/// À lire avant de supprimer les messages : les pièces jointes partent avec eux.
/// Seulement les images d'une autre personne que celle qui supprime.
pub async fn before_delete(st: &AppState, sid: i64, by: i64, ids: &[i64]) -> Vec<Value> {
    if !settings(st, sid).await.is_ok_and(|s| s.0) {
        return vec![];
    }
    sqlx::query_scalar("SELECT a FROM messages m, jsonb_array_elements(m.attachments) a WHERE m.id = ANY($1) AND m.author_id IS NOT NULL AND m.author_id <> $2 AND NOT m.encrypted AND a->>'mime' LIKE 'image/%' AND a->>'deleted' IS NULL LIMIT 20")
        .bind(ids)
        .bind(by)
        .fetch_all(&st.db)
        .await
        .unwrap_or_default()
}

pub fn remember(st: &AppState, sid: i64, by: i64, images: Vec<Value>, reason: String) {
    if images.is_empty() {
        return;
    }
    let st = st.clone();
    tokio::spawn(async move {
        for a in images {
            let Some(p) = print(&st, &a).await else { continue };
            let r = sqlx::query("INSERT INTO blocked_images (server_id, sha, look, reason, added_by) SELECT $1,$2,$3,$4,$5 WHERE (SELECT count(*) FROM blocked_images WHERE server_id = $1) < $6 ON CONFLICT DO NOTHING")
                .bind(sid)
                .bind(p.sha)
                .bind(p.look)
                .bind(&reason)
                .bind(by)
                .bind(MAX)
                .execute(&st.db)
                .await;
            if let Err(e) = r {
                tracing::warn!("image bloquée : {e:?}");
            }
        }
    });
}

/// Avant l'envoi d'un message : refuse une image déjà retirée par l'équipe.
pub async fn check(st: &AppState, u: &AuthUser, ctx: &ChannelCtx, attachments: &[Value]) -> ApiResult<()> {
    let Some(sid) = ctx.server_id else { return Ok(()) };
    if ctx.e2ee || ctx.can(perm::MANAGE_MESSAGES) || !attachments.iter().any(|a| a["mime"].as_str().is_some_and(|m| m.starts_with("image/"))) {
        return Ok(());
    }
    let (on, alert, keep) = settings(st, sid).await?;
    if !on {
        return Ok(());
    }
    let known: Vec<(i64, Vec<u8>, Option<Vec<u8>>)> =
        sqlx::query_as("SELECT id, sha, look FROM blocked_images WHERE server_id = $1 AND created_at > now() - make_interval(days => $2)").bind(sid).bind(keep).fetch_all(&st.db).await?;
    if known.is_empty() {
        return Ok(());
    }
    for a in attachments {
        let Some(p) = print(st, a).await else { continue };
        let hit = known.iter().find(|(_, sha, l)| *sha == p.sha || matches!((l, &p.look), (Some(l), Some(m)) if far(l, m) <= NEAR));
        let Some((bid, ..)) = hit else { continue };
        sqlx::query("UPDATE blocked_images SET hits = hits + 1 WHERE id = $1").bind(bid).execute(&st.db).await?;
        crate::features::cases::record(st, sid, u.id, None, "automod", "image déjà supprimée par l'équipe", json!({"channel_id": ctx.id, "action": "delete"})).await;
        // Une alerte par personne toutes les 10 minutes.
        static TOLD: once_cell::sync::Lazy<dashmap::DashMap<(i64, i64), std::time::Instant>> = once_cell::sync::Lazy::new(dashmap::DashMap::new);
        let gap = std::time::Duration::from_secs(600);
        if TOLD.len() > 5000 {
            TOLD.retain(|_, t| t.elapsed() < gap);
        }
        if alert && TOLD.insert((sid, u.id), std::time::Instant::now()).is_none_or(|t| t.elapsed() >= gap) {
            let _ = super::reports::alert_team(st, sid, &format!("{} a renvoyé une image déjà supprimée par l'équipe. Elle a été bloquée.", u.username), "automod", &[]).await;
        }
        return Err(AppError::forbidden("Cette image a déjà été supprimée par l'équipe de ce serveur"));
    }
    Ok(())
}

async fn view(st: &AppState, id: i64) -> ApiResult<Json<Value>> {
    let (enabled, alert, keep) = settings(st, id).await?;
    let items: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'reason', b.reason, 'hits', b.hits, 'created_at', b.created_at, 'by', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = b.added_by)) ORDER BY b.id DESC), '[]')
           FROM (SELECT * FROM blocked_images WHERE server_id = $1 AND created_at > now() - make_interval(days => $2) ORDER BY id DESC LIMIT 200) b"
    ))
    .bind(id)
    .bind(keep)
    .fetch_one(&st.db)
    .await?;
    let total: i64 = sqlx::query_scalar("SELECT count(*) FROM blocked_images WHERE server_id = $1 AND created_at > now() - make_interval(days => $2)").bind(id).bind(keep).fetch_one(&st.db).await?;
    Ok(Json(json!({"enabled": enabled, "alert": alert, "keep_days": keep, "items": items, "total": total})))
}

async fn read(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_MESSAGES).await?;
    view(&st, id).await
}

#[derive(Deserialize)]
struct Guard {
    enabled: bool,
    alert: bool,
    keep_days: i32,
}

async fn write(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Guard>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    if !matches!(r.keep_days, 30 | 90 | 365) {
        return Err(AppError::bad_request("Durée invalide"));
    }
    sqlx::query("INSERT INTO image_guard (server_id, enabled, alert, keep_days) VALUES ($1,$2,$3,$4) ON CONFLICT (server_id) DO UPDATE SET enabled = $2, alert = $3, keep_days = $4")
        .bind(id)
        .bind(r.enabled)
        .bind(r.alert)
        .bind(r.keep_days)
        .execute(&st.db)
        .await?;
    servers::audit(&st, id, u.id, "image_guard", "server", Some(id), json!({"enabled": r.enabled, "keep_days": r.keep_days})).await;
    view(&st, id).await
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path((id, bid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_MESSAGES).await?;
    let at: Option<DateTime<Utc>> = sqlx::query_scalar("DELETE FROM blocked_images WHERE id = $1 AND server_id = $2 RETURNING created_at").bind(bid).bind(id).fetch_optional(&st.db).await?;
    if at.is_some() {
        servers::audit(&st, id, u.id, "image_unblock", "server", Some(id), json!({"added": at})).await;
    }
    view(&st, id).await
}

/// Ménage : empreintes plus anciennes que la durée choisie.
pub async fn cleanup(st: &AppState) {
    let _ = sqlx::query("DELETE FROM blocked_images b WHERE b.created_at < now() - make_interval(days => coalesce((SELECT keep_days FROM image_guard g WHERE g.server_id = b.server_id), 365))").execute(&st.db).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{DynamicImage, ImageFormat, Rgb, RgbImage};

    fn photo(w: u32, h: u32, k: f32) -> DynamicImage {
        DynamicImage::ImageRgb8(RgbImage::from_fn(w, h, |x, y| {
            let (x, y) = (x as f32 / w as f32, y as f32 / h as f32);
            let v = ((x * 9.0 * k).sin() * (y * 7.0 + k).cos() * 100.0 + 128.0) as u8;
            Rgb([v, v / 2 + 40, 255 - v])
        }))
    }
    fn bytes(i: &DynamicImage, f: ImageFormat) -> Vec<u8> {
        let mut o = std::io::Cursor::new(vec![]);
        i.write_to(&mut o, f).unwrap();
        o.into_inner()
    }

    #[test]
    fn image_reduite_reconnue_et_autre_image_acceptee() {
        let big = decode(&bytes(&photo(900, 600, 1.0), ImageFormat::Png)).unwrap();
        let small = decode(&bytes(&photo(300, 200, 1.0), ImageFormat::Jpeg)).unwrap();
        let other = decode(&bytes(&photo(900, 600, 2.3), ImageFormat::Png)).unwrap();
        assert!(far(&big, &small) <= NEAR, "{}", far(&big, &small));
        assert!(far(&big, &other) > NEAR * 2, "{}", far(&big, &other));
    }

    #[test]
    fn image_unie_ou_fausse_sans_empreinte() {
        let flat = DynamicImage::ImageRgb8(RgbImage::from_pixel(200, 200, Rgb([20, 20, 20])));
        assert!(decode(&bytes(&flat, ImageFormat::Png)).is_none());
        assert!(decode(b"pas une image").is_none());
    }
}
