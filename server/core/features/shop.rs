//! Boutique : cadres et effets exclusifs ou saisonniers, packs d'autocollants Zouplin, boucliers de
//! flamme, Zouplin+ et boosts. Pas de paiement dans l'application pour l'instant : les prix sont
//! affichés, et c'est l'équipe Zouplin qui offre les objets depuis l'administration (cadeaux).

use axum::{
    extract::{Path, State},
    routing::{delete, get},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    state::AppState,
};

/// (kind, id, nom, description, prix affiché en euros, saison)
pub const ITEMS: &[(&str, &str, &str, &str, f32, &str)] = &[
    ("frame", "citrouille", "Citrouille", "Cadre orange et violet, lueur de bougie.", 1.99, "Halloween"),
    ("frame", "flocon", "Flocon", "Cadre givré avec flocons qui tournent.", 1.99, "Noël"),
    ("frame", "coeur", "Cœur", "Cadre rose qui bat doucement.", 1.99, "Saint-Valentin"),
    ("frame", "artifice", "Feu d'artifice", "Cadre doré qui scintille.", 1.99, "Nouvel An"),
    ("frame", "diamant", "Diamant", "Cadre cristallin aux reflets irisés.", 2.99, ""),
    ("effect", "confettis", "Confettis", "Une pluie de confettis sur le profil.", 2.49, ""),
    ("effect", "petales", "Pétales", "Des pétales de cerisier qui tombent.", 2.49, "Printemps"),
    ("effect", "eclairs", "Éclairs", "Des éclairs bleus autour du profil.", 2.49, ""),
    ("effect", "bulles", "Bulles", "Des bulles qui montent lentement.", 2.49, ""),
    ("sticker_pack", "classiques", "Pack Zouplin Classiques", "6 autocollants Zouplin utilisables partout.", 0.99, ""),
    ("sticker_pack", "fetes", "Pack Fêtes", "6 autocollants pour les fêtes, utilisables partout.", 0.99, "Saisonnier"),
    ("flame_shield", "bouclier", "Bouclier de flamme", "Sauve une flamme (conversation privée ou groupe) le jour où des photos sont oubliées. Un seul suffit pour tous les membres.", 0.49, ""),
];

/// Serveur caché qui contient les autocollants des packs (préfixe `pack__`).
pub const STICKER_PREFIX: &str = "pack_";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/shop", get(catalog))
        .route("/me/items", get(my_items))
        .route("/me/sticker-packs", get(my_packs))
        .route("/admin/items", get(admin_list).post(grant))
        .route("/admin/items/{id}", delete(revoke))
        .route("/admin/servers/{id}/slots", axum::routing::put(set_slots))
}

/// Dessins au feutre (le lapin Zouplin) des autocollants vendus : copie les images livrées dans
/// server/assets/packs, puis remplace l'adresse des anciennes. Relancé sans effet une fois fait.
pub async fn refresh_pack_images(st: &AppState) {
    const FILES: &[&str] = &[
        "classiques_gg", "classiques_logo", "classiques_mdr", "classiques_merci", "classiques_salut", "classiques_top",
        "fetes_annee", "fetes_anniv", "fetes_bravo", "fetes_halloween", "fetes_love", "fetes_noel",
    ];
    let dir = st.cfg.media_dir.join("packs");
    let _ = std::fs::create_dir_all(&dir);
    for f in FILES {
        let file = format!("{f}_feutre.png");
        let path = dir.join(&file);
        if !path.exists() && std::fs::copy(std::path::Path::new("assets/packs").join(&file), &path).is_err() {
            continue;
        }
        let done = sqlx::query(
            "UPDATE emojis e SET url = $1 FROM servers s
             WHERE s.id = e.server_id AND s.name = 'Zouplin Boutique' AND s.owner_id = 1 AND e.kind = 'sticker' AND e.url = ANY($2)",
        )
        .bind(format!("/media/packs/{file}"))
        .bind(vec![format!("/media/packs/{f}.png"), format!("/media/packs/{f}_lievre.png")])
        .execute(&st.db)
        .await;
        if let Err(e) = done {
            tracing::warn!("autocollants de la boutique : {e}");
        }
    }
}

pub fn is_shop_item(kind: &str, id: &str) -> bool {
    ITEMS.iter().any(|(k, i, ..)| *k == kind && *i == id)
}

/// Objets possédés par un utilisateur pour un type donné.
pub async fn owned(st: &AppState, user_id: i64, kind: &str) -> Vec<String> {
    sqlx::query_scalar("SELECT item FROM user_items WHERE user_id = $1 AND kind = $2 AND quantity > 0")
        .bind(user_id)
        .bind(kind)
        .fetch_all(&st.db)
        .await
        .unwrap_or_default()
}

async fn catalog(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let mine: Vec<(String, String, i32)> = sqlx::query_as("SELECT kind, item, quantity FROM user_items WHERE user_id = $1").bind(u.id).fetch_all(&st.db).await?;
    let items: Vec<Value> = ITEMS
        .iter()
        .map(|(k, id, name, desc, price, season)| {
            let q = mine.iter().find(|m| m.0 == *k && m.1 == *id).map(|m| m.2).unwrap_or(0);
            json!({"kind": k, "id": id, "name": name, "description": desc, "price": price, "season": season, "owned": q > 0, "quantity": q})
        })
        .collect();
    Ok(Json(json!({
        "items": items,
        "plus": {"price_month": 4.99, "boosts": 2},
        "boost": {"price_month": 2.0},
        "payment_available": false,
        "notice": "Le paiement en ligne n'est pas encore disponible : les objets sont offerts par l'équipe Zouplin.",
    })))
}

async fn my_items(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let v: Value = sqlx::query_scalar("SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.created_at DESC), '[]') FROM user_items i WHERE user_id = $1")
        .bind(u.id)
        .fetch_one(&st.db)
        .await?;
    Ok(Json(v))
}

/// Autocollants des packs possédés (l'Owner les a tous).
async fn my_packs(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let packs: Vec<String> = if u.is_owner() {
        ITEMS.iter().filter(|i| i.0 == "sticker_pack").map(|i| i.1.to_string()).collect()
    } else {
        owned(&st, u.id, "sticker_pack").await
    };
    let mut out = Vec::new();
    for p in packs {
        let name = ITEMS.iter().find(|i| i.0 == "sticker_pack" && i.1 == p).map(|i| i.2).unwrap_or("Pack");
        let stickers: Value = sqlx::query_scalar(
            "SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.id), '[]') FROM emojis e JOIN servers s ON s.id = e.server_id
             WHERE s.name = 'Zouplin Boutique' AND s.owner_id = 1 AND e.kind = 'sticker' AND e.name LIKE $1",
        )
        .bind(format!("{STICKER_PREFIX}{p}_%"))
        .fetch_one(&st.db)
        .await?;
        out.push(json!({"id": p, "name": name, "stickers": stickers}));
    }
    Ok(Json(Value::Array(out)))
}

/// Un autocollant de pack est utilisable par ceux qui possèdent le pack.
pub async fn can_use_pack_sticker(st: &AppState, user_id: i64, sticker_id: i64) -> bool {
    let name: Option<String> = sqlx::query_scalar(
        "SELECT e.name FROM emojis e JOIN servers s ON s.id = e.server_id WHERE e.id = $1 AND e.kind = 'sticker' AND s.name = 'Zouplin Boutique' AND s.owner_id = 1",
    )
    .bind(sticker_id)
    .fetch_optional(&st.db)
    .await
    .ok()
    .flatten();
    let Some(name) = name else { return false };
    if user_id == crate::auth::OWNER_ID {
        return true;
    }
    let pack = name.trim_start_matches(STICKER_PREFIX).split('_').next().unwrap_or("").to_string();
    owned(st, user_id, "sticker_pack").await.contains(&pack)
}

// ------------------------------------------------------------------ Administration (Owner)

#[derive(Deserialize)]
struct GrantReq {
    /// Pseudo, e-mail ou identifiant.
    user: String,
    kind: String,
    item: String,
    #[serde(default = "one")]
    quantity: i32,
    #[serde(default)]
    note: String,
}
fn one() -> i32 {
    1
}

async fn grant(State(st): State<AppState>, u: AuthUser, Json(r): Json<GrantReq>) -> ApiResult<Json<Value>> {
    if !u.is_owner() {
        return Err(AppError::forbidden("Seul l'Owner de Zouplin peut offrir des objets"));
    }
    if !is_shop_item(&r.kind, &r.item) {
        return Err(AppError::bad_request("Objet inconnu"));
    }
    let q = if r.kind == "flame_shield" { r.quantity.clamp(1, 30) } else { 1 };
    let id = crate::admin::find_user(&st, &r.user).await?;
    let note: String = r.note.trim().chars().take(200).collect();
    sqlx::query(
        "INSERT INTO user_items (user_id, kind, item, quantity, granted_by, gift_note) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (user_id, kind, item) DO UPDATE SET quantity = CASE WHEN EXCLUDED.kind = 'flame_shield' THEN user_items.quantity + EXCLUDED.quantity ELSE 1 END,
            granted_by = EXCLUDED.granted_by, gift_note = EXCLUDED.gift_note",
    )
    .bind(id)
    .bind(&r.kind)
    .bind(&r.item)
    .bind(q)
    .bind(u.id)
    .bind(&note)
    .execute(&st.db)
    .await?;
    let name = ITEMS.iter().find(|i| i.0 == r.kind && i.1 == r.item).map(|i| i.2).unwrap_or("");
    crate::notifications::notify(&st, id, "gift", json!({"kind": r.kind, "item": r.item, "name": name, "quantity": q, "note": note, "from": u.id})).await;
    crate::security::log_event(&st.db, "admin_item_gift", Some(id), "", json!({"kind": r.kind, "item": r.item, "quantity": q}));
    crate::users::broadcast_user_update(&st, id).await;
    let username: String = sqlx::query_scalar("SELECT username FROM users WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    Ok(Json(json!({ "id": id, "username": username, "item": name, "quantity": q })))
}

async fn admin_list(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    if !u.is_owner() {
        return Err(AppError::forbidden("Réservé à l'Owner"));
    }
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(to_jsonb(i) || jsonb_build_object('username', u.username) ORDER BY i.created_at DESC), '[]')
         FROM (SELECT * FROM user_items ORDER BY created_at DESC LIMIT 200) i JOIN users u ON u.id = i.user_id",
    )
    .fetch_one(&st.db)
    .await?;
    Ok(Json(json!({ "items": v, "catalog": ITEMS.iter().map(|i| json!({"kind": i.0, "id": i.1, "name": i.2})).collect::<Vec<_>>() })))
}

async fn revoke(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    if !u.is_owner() {
        return Err(AppError::forbidden("Réservé à l'Owner"));
    }
    let row: Option<(i64, String, String)> = sqlx::query_as("DELETE FROM user_items WHERE id = $1 RETURNING user_id, kind, item").bind(id).fetch_optional(&st.db).await?;
    let (uid, kind, item) = row.ok_or_else(|| AppError::not_found("Objet introuvable"))?;
    // Un cadre ou un effet retiré n'est plus porté.
    if kind == "frame" {
        sqlx::query("UPDATE users SET frame = 'none' WHERE id = $1 AND frame = $2").bind(uid).bind(&item).execute(&st.db).await?;
    } else if kind == "effect" {
        sqlx::query("UPDATE users SET profile_effect = 'none' WHERE id = $1 AND profile_effect = $2").bind(uid).bind(&item).execute(&st.db).await?;
    }
    crate::users::broadcast_user_update(&st, uid).await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct SlotsReq {
    extra_slots: i32,
}

/// Stockage en plus : emplacements d'emojis/autocollants (et un son pour 4) au-delà du niveau.
async fn set_slots(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<SlotsReq>) -> ApiResult<Json<Value>> {
    if !u.is_owner() {
        return Err(AppError::forbidden("Réservé à l'Owner"));
    }
    let n = r.extra_slots.clamp(0, 1000);
    sqlx::query("UPDATE servers SET extra_slots = $2 WHERE id = $1").bind(id).bind(n).execute(&st.db).await?;
    Ok(Json(json!({ "extra_slots": n })))
}
