//! Bot `economy` : une monnaie fictive par serveur. Elle se gagne (récompense du jour, quiz et jeux) et se
//! dépense dans une boutique de rôles. Elle ne s'achète pas, ne s'échange pas et ne vaut pas d'argent.
//! Les jeux de hasard sont coupés au départ ; le serveur choisit leurs limites, ou aucune.

use axum::{
    extract::{Path, State},
    routing::{delete, get, post},
    Json, Router,
};
use rand::Rng;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{Postgres, Transaction};

use super::{config, ROLE_MENU_FORBIDDEN};
use crate::{
    auth::AuthUser,
    community::today,
    error::{ApiResult, AppError},
    messaging,
    notifications::event,
    servers::{self, perm},
    state::AppState,
    users::MINI_USER_SQL,
};

const CAP: i64 = 1_000_000_000_000;
/// Parties qui rapportent, par jour.
const GAMES_A_DAY: i32 = 5;
/// Moyenne : une fois la mise.
const WHEEL: [f64; 8] = [0.0, 2.0, 0.5, 1.0, 0.0, 3.0, 0.5, 1.0];

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/economy", get(show))
        .route("/servers/{id}/economy/daily", post(daily))
        .route("/servers/{id}/economy/play", post(play))
        .route("/servers/{id}/economy/items", post(add_item))
        .route("/servers/{id}/economy/items/{iid}", delete(remove_item))
        .route("/servers/{id}/economy/items/{iid}/buy", post(buy))
}

pub fn sanitize(cfg: &mut Value) {
    let name: String = cfg["name"].as_str().unwrap_or("").trim().chars().filter(|c| !c.is_control()).take(24).collect();
    let n = |k: &str, d: i64, max: i64| cfg[k].as_i64().unwrap_or(d).clamp(0, max);
    *cfg = json!({
        "name": if name.is_empty() { "Pièces".to_string() } else { name },
        "daily": n("daily", 50, 100_000), "earn": cfg["earn"] != false, "earn_amount": n("earn_amount", 20, 100_000),
        // 0 : sans limite.
        "games": cfg["games"] == true, "max_bet": n("max_bet", 0, CAP), "max_loss": n("max_loss", 0, CAP),
    });
}

async fn on(st: &AppState, sid: i64, uid: i64) -> ApiResult<(Value, i64)> {
    let perms = servers::member_perms(st, sid, uid).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    let cfg = config(st, sid, "economy").await.ok_or_else(|| AppError::not_found("Ce serveur n'a pas de monnaie"))?;
    Ok((cfg, perms))
}

/// Portefeuille verrouillé, compteurs du jour remis à zéro si besoin : (solde, perdu aujourd'hui).
async fn lock(tx: &mut Transaction<'_, Postgres>, sid: i64, uid: i64) -> ApiResult<(i64, i64)> {
    sqlx::query("INSERT INTO wallets (server_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING").bind(sid).bind(uid).execute(&mut **tx).await?;
    Ok(sqlx::query_as(
        "UPDATE wallets SET earned = CASE WHEN day = $3 THEN earned ELSE 0 END, lost = CASE WHEN day = $3 THEN lost ELSE 0 END, day = $3 WHERE server_id = $1 AND user_id = $2 RETURNING balance, lost",
    )
    .bind(sid)
    .bind(uid)
    .bind(today())
    .fetch_one(&mut **tx)
    .await?)
}

async fn show(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let (cfg, perms) = on(&st, id, u.id).await?;
    let v: Value = sqlx::query_scalar(&format!(
        "WITH w AS (SELECT * FROM wallets WHERE server_id = $1 AND user_id = $2)
         SELECT jsonb_build_object('balance', coalesce((SELECT balance FROM w), 0), 'claimed', coalesce((SELECT daily_on = $3 FROM w), false),
            'wheel_at', (SELECT CASE WHEN wheel_at > now() - interval '1 hour' THEN wheel_at + interval '1 hour' END FROM w),
            'lost', coalesce((SELECT CASE WHEN day = $3 THEN lost ELSE 0 END FROM w), 0),
            'rank', 1 + (SELECT count(*) FROM wallets o JOIN server_members m ON m.server_id = $1 AND m.user_id = o.user_id WHERE o.server_id = $1 AND o.balance > coalesce((SELECT balance FROM w), 0)),
            'members', (SELECT count(*) FROM server_members m JOIN users u ON u.id = m.user_id AND NOT u.is_bot WHERE m.server_id = $1),
            'top', (SELECT coalesce(jsonb_agg(t.j ORDER BY t.b DESC), '[]') FROM (SELECT o.balance AS b, jsonb_build_object('user', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = o.user_id), 'balance', o.balance) AS j
                    FROM wallets o JOIN server_members m ON m.server_id = $1 AND m.user_id = o.user_id WHERE o.server_id = $1 AND o.balance > 0 ORDER BY o.balance DESC LIMIT 10) t),
            'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'role_id', i.role_id, 'name', r.name, 'color', r.color, 'note', i.note, 'price', i.price, 'days', i.days,
                    'owned', EXISTS(SELECT 1 FROM member_roles mr WHERE mr.server_id = $1 AND mr.user_id = $2 AND mr.role_id = i.role_id)) ORDER BY i.price), '[]')
                    FROM economy_items i JOIN roles r ON r.id = i.role_id WHERE i.server_id = $1))"
    ))
    .bind(id)
    .bind(u.id)
    .bind(today())
    .fetch_one(&st.db)
    .await?;
    let mut v = v;
    v["config"] = cfg;
    v["wheel"] = json!(WHEEL);
    v["manage"] = json!(perms & (perm::ADMINISTRATOR | perm::MANAGE_ROLES) != 0 && perms & (perm::ADMINISTRATOR | perm::MANAGE_SERVER) != 0);
    Ok(Json(v))
}

async fn daily(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let (cfg, _) = on(&st, id, u.id).await?;
    messaging::server_write_guard(&st, id, u.id).await?;
    let n = cfg["daily"].as_i64().unwrap_or(0);
    let mut tx = st.db.begin().await?;
    lock(&mut tx, id, u.id).await?;
    let b: Option<i64> = sqlx::query_scalar("UPDATE wallets SET balance = LEAST(balance + $3, $5), daily_on = $4 WHERE server_id = $1 AND user_id = $2 AND daily_on IS DISTINCT FROM $4 RETURNING balance")
        .bind(id)
        .bind(u.id)
        .bind(n)
        .bind(today())
        .bind(CAP)
        .fetch_optional(&mut *tx)
        .await?;
    tx.commit().await?;
    match b {
        Some(b) => Ok(Json(json!({ "balance": b, "won": n }))),
        None => Err(AppError::conflict("Récompense déjà récupérée : revenez demain")),
    }
}

/// Partie ou quiz terminé à plusieurs dans un vocal du serveur.
pub async fn earn(st: &AppState, channel: i64, who: &[i64]) {
    let sid: Option<i64> = sqlx::query_scalar("SELECT server_id FROM channels WHERE id = $1").bind(channel).fetch_optional(&st.db).await.ok().flatten().flatten();
    let Some(sid) = sid else { return };
    let Some(cfg) = config(st, sid, "economy").await else { return };
    if cfg["earn"] == false {
        return;
    }
    for uid in who {
        let give = async {
            let mut tx = st.db.begin().await?;
            lock(&mut tx, sid, *uid).await?;
            sqlx::query("UPDATE wallets SET balance = LEAST(balance + $3, $5), earned = earned + 1 WHERE server_id = $1 AND user_id = $2 AND earned < $4")
                .bind(sid)
                .bind(uid)
                .bind(cfg["earn_amount"].as_i64().unwrap_or(20))
                .bind(GAMES_A_DAY)
                .bind(CAP)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            ApiResult::Ok(())
        };
        let _ = give.await;
    }
}

// ------------------------------------------------------------------ Boutique

#[derive(Deserialize)]
struct Item {
    role_id: i64,
    #[serde(default)]
    note: String,
    price: i64,
    days: Option<i32>,
}

/// Vendre un rôle, c'est le donner : mêmes règles, et jamais un rôle avec des droits d'équipe.
async fn add_item(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Item>) -> ApiResult<Json<Value>> {
    on(&st, id, u.id).await?;
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    servers::require_perm(&st, id, u.id, perm::MANAGE_ROLES).await?;
    if !(1..=CAP).contains(&r.price) || r.days.is_some_and(|d| !(1..=365).contains(&d)) {
        return Err(AppError::bad_request("Donnez un prix, et une durée de 1 à 365 jours si vous en voulez une"));
    }
    let top = servers::top_role_position(&st, id, u.id).await?;
    let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM roles WHERE id = $1 AND server_id = $2 AND NOT is_default AND position < $3 AND permissions & $4 = 0)")
        .bind(r.role_id)
        .bind(id)
        .bind(top)
        .bind(ROLE_MENU_FORBIDDEN)
        .fetch_one(&st.db)
        .await?;
    if !ok {
        return Err(AppError::forbidden("Ce rôle ne peut pas être vendu : il est au-dessus du vôtre, ou donne des droits d'équipe"));
    }
    let iid: Option<i64> = sqlx::query_scalar(
        "INSERT INTO economy_items (server_id, role_id, note, price, days) SELECT $1,$2,$3,$4,$5 WHERE (SELECT count(*) FROM economy_items WHERE server_id = $1) < 30
         ON CONFLICT (server_id, role_id) DO UPDATE SET note = EXCLUDED.note, price = EXCLUDED.price, days = EXCLUDED.days RETURNING id",
    )
    .bind(id)
    .bind(r.role_id)
    .bind(crate::social::clean(&r.note, 120))
    .bind(r.price)
    .bind(r.days)
    .fetch_optional(&st.db)
    .await?;
    let iid = iid.ok_or_else(|| AppError::bad_request("30 articles au maximum"))?;
    servers::audit(&st, id, u.id, "economy_item", "role", Some(r.role_id), json!({ "price": r.price, "days": r.days })).await;
    Ok(Json(json!({ "id": iid })))
}

async fn remove_item(State(st): State<AppState>, u: AuthUser, Path((id, iid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let role: Option<i64> = sqlx::query_scalar("DELETE FROM economy_items WHERE id = $1 AND server_id = $2 RETURNING role_id").bind(iid).bind(id).fetch_optional(&st.db).await?;
    let role = role.ok_or_else(|| AppError::not_found("Article introuvable"))?;
    servers::audit(&st, id, u.id, "economy_item", "role", Some(role), json!({ "removed": true })).await;
    Ok(Json(json!({ "ok": true })))
}

async fn buy(State(st): State<AppState>, u: AuthUser, Path((id, iid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    on(&st, id, u.id).await?;
    messaging::server_write_guard(&st, id, u.id).await?;
    let mut tx = st.db.begin().await?;
    let (balance, _) = lock(&mut tx, id, u.id).await?;
    // Le rôle a pu recevoir des droits d'équipe depuis sa mise en vente : il n'est alors plus vendu.
    let (role, price, days): (i64, i64, Option<i32>) =
        sqlx::query_as("SELECT i.role_id, i.price, i.days FROM economy_items i JOIN roles r ON r.id = i.role_id WHERE i.id = $1 AND i.server_id = $2 AND r.permissions & $3 = 0")
            .bind(iid)
            .bind(id)
            .bind(ROLE_MENU_FORBIDDEN)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| AppError::not_found("Cet article n'est plus en vente"))?;
    if balance < price {
        return Err(AppError::bad_request("Il vous manque des pièces"));
    }
    let new = sqlx::query("INSERT INTO member_roles (server_id, user_id, role_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING").bind(id).bind(u.id).bind(role).execute(&mut *tx).await?;
    if new.rows_affected() == 0 {
        return Err(AppError::conflict("Vous avez déjà ce rôle"));
    }
    if let Some(d) = days {
        sqlx::query("INSERT INTO role_expiries (server_id, user_id, role_id, expires_at) VALUES ($1,$2,$3, now() + make_interval(days => $4)) ON CONFLICT (server_id, user_id, role_id) DO UPDATE SET expires_at = EXCLUDED.expires_at")
            .bind(id)
            .bind(u.id)
            .bind(role)
            .bind(d)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("UPDATE wallets SET balance = balance - $3 WHERE server_id = $1 AND user_id = $2").bind(id).bind(u.id).bind(price).execute(&mut *tx).await?;
    tx.commit().await?;
    servers::audit(&st, id, u.id, "economy_buy", "role", Some(role), json!({ "price": price })).await;
    servers::broadcast_server(&st, id, event("MEMBER_UPDATE", json!({ "server_id": id, "user_id": u.id }))).await;
    Ok(Json(json!({ "balance": balance - price })))
}

// ------------------------------------------------------------------ Jeux de hasard

#[derive(Deserialize)]
struct Play {
    game: String,
    bet: i64,
    #[serde(default)]
    side: String,
}

async fn play(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Play>) -> ApiResult<Json<Value>> {
    let (cfg, _) = on(&st, id, u.id).await?;
    if cfg["games"] != true {
        return Err(AppError::forbidden("Les jeux de hasard sont coupés sur ce serveur"));
    }
    messaging::server_write_guard(&st, id, u.id).await?;
    st.actions.check(&st.db, u.id, "economy_play")?;
    let (max_bet, max_loss) = (cfg["max_bet"].as_i64().unwrap_or(0), cfg["max_loss"].as_i64().unwrap_or(0));
    if r.bet < 1 || (max_bet > 0 && r.bet > max_bet) {
        return Err(AppError::bad_request(if max_bet > 0 { format!("Mise de 1 à {max_bet}") } else { "Mise de 1 au minimum".into() }));
    }
    let mut tx = st.db.begin().await?;
    let (balance, lost) = lock(&mut tx, id, u.id).await?;
    if r.bet > balance {
        return Err(AppError::bad_request("Il vous manque des pièces"));
    }
    if max_loss > 0 && lost + r.bet > max_loss {
        return Err(AppError::bad_request("Limite de pertes du jour atteinte : revenez demain"));
    }
    let (win, result) = match r.game.as_str() {
        "flip" if r.side == "pile" || r.side == "face" => {
            let side = if rand::thread_rng().gen_bool(0.5) { "pile" } else { "face" };
            (if side == r.side { r.bet.saturating_mul(2) } else { 0 }, json!(side))
        }
        "wheel" => {
            let ok = sqlx::query("UPDATE wallets SET wheel_at = now() WHERE server_id = $1 AND user_id = $2 AND (wheel_at IS NULL OR wheel_at <= now() - interval '1 hour')").bind(id).bind(u.id).execute(&mut *tx).await?;
            if ok.rows_affected() == 0 {
                return Err(AppError::conflict("La roue tourne une fois par heure"));
            }
            let i = rand::thread_rng().gen_range(0..WHEEL.len());
            ((r.bet as f64 * WHEEL[i]) as i64, json!(i))
        }
        _ => return Err(AppError::bad_request("Jeu inconnu")),
    };
    let delta = win - r.bet;
    let b: i64 = sqlx::query_scalar("UPDATE wallets SET balance = LEAST(balance + $3, $5), lost = lost + $4 WHERE server_id = $1 AND user_id = $2 RETURNING balance")
        .bind(id)
        .bind(u.id)
        .bind(delta)
        .bind((-delta).max(0))
        .bind(CAP)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "balance": b, "result": result, "win": win, "delta": delta })))
}

#[cfg(test)]
mod tests {
    #[test]
    fn roue_equitable() {
        assert_eq!(super::WHEEL.iter().sum::<f64>(), super::WHEEL.len() as f64);
    }
    #[test]
    fn reglages() {
        let mut c = serde_json::json!({ "name": "  ", "daily": -5, "max_bet": "x", "secret": 1 });
        super::sanitize(&mut c);
        assert!(c["name"] == "Pièces" && c["daily"] == 0 && c["games"] == false && c["max_bet"] == 0 && c.get("secret").is_none());
    }
}
