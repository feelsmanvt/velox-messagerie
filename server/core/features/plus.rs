//! Avantages liés au membre : profil par serveur (Zouplin+), niveau de vérification à l'entrée d'un
//! serveur, boucliers de flamme personnels (1 par mois avec Zouplin+, plus ceux offerts par l'administration).

use axum::{
    extract::{Path, State},
    routing::{patch, put},
    Json, Router,
};
use chrono::{Duration, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    notifications::event,
    servers::{self, perm},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/me/profile", patch(update_server_profile))
        .route("/servers/{id}/verification", put(set_verification))
}

// ------------------------------------------------------------------ Profil par serveur

#[derive(Deserialize)]
struct ServerProfileReq {
    avatar_url: Option<String>,
    banner_url: Option<String>,
    bio: Option<String>,
}

fn media_or_none(v: &Option<String>) -> ApiResult<Option<String>> {
    match v.as_deref().map(str::trim) {
        None | Some("") => Ok(None),
        Some(u) if crate::media::is_own(u) => Ok(Some(u.to_string())),
        Some(_) => Err(AppError::bad_request("Image invalide")),
    }
}

async fn update_server_profile(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<ServerProfileReq>) -> ApiResult<Json<Value>> {
    servers::member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    let avatar = media_or_none(&r.avatar_url)?;
    let banner = media_or_none(&r.banner_url)?;
    let bio: Option<String> = r.bio.as_deref().map(|b| b.trim().chars().take(190).collect::<String>()).filter(|b| !b.is_empty());
    // Tout retirer reste possible sans Zouplin+ ; personnaliser le demande.
    if (avatar.is_some() || banner.is_some() || bio.is_some()) && !super::is_plus(&st, u.id).await {
        return Err(AppError::forbidden("Le profil par serveur est un avantage Zouplin+"));
    }
    sqlx::query("UPDATE server_members SET avatar_url = $3, banner_url = $4, bio = $5 WHERE server_id = $1 AND user_id = $2")
        .bind(id)
        .bind(u.id)
        .bind(&avatar)
        .bind(&banner)
        .bind(&bio)
        .execute(&st.db)
        .await?;
    servers::broadcast_server(&st, id, event("MEMBER_UPDATE", json!({"server_id": id, "user_id": u.id}))).await;
    Ok(Json(json!({ "avatar_url": avatar, "banner_url": banner, "bio": bio })))
}

// ------------------------------------------------------------------ Vérification à l'entrée

/// 0 : aucune · 1 : e-mail vérifié · 2 : + compte de plus de 10 minutes · 3 : + membre depuis plus de 10 minutes.
pub const LEVELS: [&str; 4] = ["Aucune", "Faible", "Moyenne", "Élevée"];

#[derive(Deserialize)]
struct VerificationReq {
    level: i32,
}

async fn set_verification(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<VerificationReq>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let level = r.level.clamp(0, 3);
    sqlx::query("UPDATE servers SET verification_level = $2 WHERE id = $1").bind(id).bind(level).execute(&st.db).await?;
    servers::audit(&st, id, u.id, "server_update", "server", Some(id), json!({"verification_level": level})).await;
    servers::broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id, "verification_level": level}))).await;
    Ok(Json(json!({ "verification_level": level })))
}

/// Refuse l'écriture tant que le membre ne remplit pas le niveau de vérification du serveur.
/// L'équipe, le propriétaire et les membres qui ont un rôle en sont dispensés.
pub async fn check_verification(st: &AppState, server_id: i64, user_id: i64) -> ApiResult<()> {
    // Les bots ont été ajoutés volontairement par un administrateur : pas de vérification.
    let row: Option<(i32, bool, bool, chrono::DateTime<Utc>, chrono::DateTime<Utc>, bool)> = sqlx::query_as(
        "SELECT s.verification_level, s.owner_id = $2 OR u.is_bot, u.email_verified, u.created_at, m.joined_at,
                EXISTS(SELECT 1 FROM member_roles mr JOIN roles r ON r.id = mr.role_id WHERE mr.server_id = $1 AND mr.user_id = $2 AND NOT r.is_default)
         FROM servers s JOIN server_members m ON m.server_id = s.id AND m.user_id = $2 JOIN users u ON u.id = $2 WHERE s.id = $1",
    )
    .bind(server_id)
    .bind(user_id)
    .fetch_optional(&st.db)
    .await?;
    let Some((level, owner, verified, created, joined, has_role)) = row else { return Ok(()) };
    if level == 0 || owner || has_role || user_id == crate::auth::OWNER_ID {
        return Ok(());
    }
    if !verified {
        return Err(AppError::forbidden("Ce serveur demande une adresse e-mail vérifiée : Paramètres → Compte & sécurité"));
    }
    let now = Utc::now();
    if level >= 2 && created > now - Duration::minutes(10) {
        let wait = (created + Duration::minutes(10) - now).num_minutes().max(1);
        return Err(AppError::forbidden(format!("Ce serveur demande un compte créé depuis plus de 10 minutes : encore {wait} min")));
    }
    if level >= 3 && joined > now - Duration::minutes(10) {
        let wait = (joined + Duration::minutes(10) - now).num_minutes().max(1);
        return Err(AppError::forbidden(format!("Ce serveur demande d'être membre depuis 10 minutes avant d'écrire : encore {wait} min")));
    }
    Ok(())
}

// ------------------------------------------------------------------ Boucliers de flamme personnels

/// Bouclier disponible : mensuel Zouplin+ ou offert (objet « flame_shield »).
async fn shield_source(st: &AppState, user_id: i64) -> Option<&'static str> {
    let month = Utc::now().format("%Y-%m").to_string();
    let (plus, used): (bool, Option<String>) = sqlx::query_as("SELECT coalesce(plus_until > now(), false) OR id = 1, plus_shield_month FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_optional(&st.db)
        .await
        .ok()
        .flatten()?;
    if plus && used.as_deref() != Some(month.as_str()) {
        return Some("plus");
    }
    let extra: i32 = sqlx::query_scalar("SELECT coalesce(sum(quantity), 0)::int FROM user_items WHERE user_id = $1 AND kind = 'flame_shield'")
        .bind(user_id)
        .fetch_one(&st.db)
        .await
        .unwrap_or(0);
    (extra > 0).then_some("item")
}

/// Un seul bouclier sauve la flamme pour tout le monde, quel que soit le nombre de photos oubliées.
/// `members` : les membres de la flamme, dans l'ordre où leur bouclier peut servir. Renvoie la personne dont le bouclier a servi.
pub async fn use_shield(st: &AppState, members: &[i64]) -> Option<i64> {
    let month = Utc::now().format("%Y-%m").to_string();
    for m in members {
        // Les conditions sont revérifiées à l'écriture : un bouclier ne sert jamais deux fois.
        let used = match shield_source(st, *m).await {
            Some("plus") => {
                sqlx::query("UPDATE users SET plus_shield_month = $2 WHERE id = $1 AND plus_shield_month IS DISTINCT FROM $2").bind(m).bind(&month).execute(&st.db).await
            }
            Some(_) => {
                sqlx::query(
                    "UPDATE user_items SET quantity = quantity - 1
                     WHERE id = (SELECT id FROM user_items WHERE user_id = $1 AND kind = 'flame_shield' AND quantity > 0 LIMIT 1) AND quantity > 0",
                )
                .bind(m)
                .execute(&st.db)
                .await
            }
            None => continue,
        };
        if used.is_ok_and(|r| r.rows_affected() > 0) {
            let _ = sqlx::query("DELETE FROM user_items WHERE user_id = $1 AND kind = 'flame_shield' AND quantity <= 0").bind(m).execute(&st.db).await;
            return Some(*m);
        }
    }
    None
}

/// Boucliers personnels restants (pour l'affichage).
pub async fn shields_left(st: &AppState, user_id: i64) -> Value {
    let month = Utc::now().format("%Y-%m").to_string();
    let (plus, used): (bool, Option<String>) = sqlx::query_as("SELECT coalesce(plus_until > now(), false) OR id = 1, plus_shield_month FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_one(&st.db)
        .await
        .unwrap_or((false, None));
    let extra: i32 = sqlx::query_scalar("SELECT coalesce(sum(quantity), 0)::int FROM user_items WHERE user_id = $1 AND kind = 'flame_shield'")
        .bind(user_id)
        .fetch_one(&st.db)
        .await
        .unwrap_or(0);
    json!({ "monthly": plus && used.as_deref() != Some(month.as_str()), "plus": plus, "extra": extra })
}
