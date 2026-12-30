//! Bot `raid` : prévient l'équipe quand trop de comptes rejoignent le serveur d'un coup.
//! Rien n'est automatique : un administrateur répond depuis la carte publiée dans le salon choisi
//! (arrêter les arrivées un moment, choisir qui expulser, ou ne rien faire).

use axum::{
    extract::{Path, State},
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use super::config;
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    notifications::event,
    servers::{self, perm},
    state::AppState,
    users::MINI_USER_SQL,
};

/// Des arrivées qui continuent rejoignent la même alerte tant qu'il ne s'est pas écoulé ce délai.
const SAME_ALERT: &str = "10 minutes";
const MAX_ACCOUNTS: i64 = 500;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/raids/{rid}", get(get_alert).post(answer))
        .route("/raids/{rid}/kick", post(kick))
        .route("/raids/{rid}/isolate", post(isolate))
        .route("/servers/{id}/raid/test", post(test_alert))
}

/// Réglages remis dans leurs bornes avant l'enregistrement.
pub fn sanitize(cfg: &mut Value) {
    let num = |v: &Value, def: i64, min: i64, max: i64| v.as_i64().unwrap_or(def).clamp(min, max);
    *cfg = json!({
        "count": num(&cfg["count"], 10, 3, 200),
        "window": num(&cfg["window"], 60, 30, 3600),
        "minutes": num(&cfg["minutes"], 30, 5, 1440),
        "recent_only": cfg["recent_only"].as_bool().unwrap_or(false),
        "channel_id": cfg["channel_id"].as_i64(),
        "role_id": cfg["role_id"].as_i64(),
    });
}

/// Fin de la pause des arrivées, si elle est en cours.
async fn paused_until(st: &AppState, server_id: i64) -> ApiResult<Option<DateTime<Utc>>> {
    Ok(sqlx::query_scalar("SELECT until FROM server_join_pause WHERE server_id = $1 AND until > now()").bind(server_id).fetch_optional(&st.db).await?)
}

/// À appeler avant de faire entrer quelqu'un (et avant de compter l'utilisation d'une invitation).
pub async fn ensure_open(st: &AppState, server_id: i64) -> ApiResult<()> {
    match paused_until(st, server_id).await? {
        Some(_) => Err(AppError::forbidden("Les arrivées sur ce serveur sont en pause pour le moment. Réessayez un peu plus tard.")),
        None => Ok(()),
    }
}

/// Un compte vient d'arriver : compte les arrivées récentes, puis crée ou complète l'alerte.
pub async fn on_join(st: &AppState, server_id: i64, user_id: i64) {
    let Some(cfg) = config(st, server_id, "raid").await else { return };
    let Some(channel) = cfg["channel_id"].as_i64() else { return };
    if let Err(e) = record(st, server_id, user_id, channel, &cfg).await {
        tracing::warn!(server_id, "anti-raid : {e:?}");
    }
}

async fn record(st: &AppState, server_id: i64, user_id: i64, channel: i64, cfg: &Value) -> ApiResult<()> {
    let recent = cfg["recent_only"].as_bool().unwrap_or(false);
    let window = cfg["window"].as_i64().unwrap_or(60);
    // Arrivées simultanées : une seule d'entre elles crée l'alerte.
    let mut tx = st.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(4243, $1::int)").bind((server_id % i32::MAX as i64) as i32).execute(&mut *tx).await?;
    let counts: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM users WHERE id = $1 AND NOT is_bot AND (NOT $2 OR created_at > now() - interval '7 days'))")
        .bind(user_id)
        .bind(recent)
        .fetch_one(&mut *tx)
        .await?;
    if !counts {
        return Ok(());
    }
    let open: Option<i64> = sqlx::query_scalar(&format!(
        "SELECT id FROM raid_alerts WHERE server_id = $1 AND NOT test AND last_join > now() - interval '{SAME_ALERT}' ORDER BY id DESC LIMIT 1"
    ))
    .bind(server_id)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(rid) = open {
        sqlx::query(
            "UPDATE raid_alerts SET last_join = now(), user_ids = CASE WHEN $2 = ANY(user_ids) OR cardinality(user_ids) >= $3 THEN user_ids ELSE user_ids || $2 END WHERE id = $1",
        )
        .bind(rid)
        .bind(user_id)
        .bind(MAX_ACCOUNTS)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        super::quarantine::on_raid(st, server_id, &[user_id]).await;
        notify(st, rid).await;
        return Ok(());
    }
    let ids: Vec<i64> = sqlx::query_scalar(
        "SELECT f.user_id FROM member_flow f JOIN users u ON u.id = f.user_id
          WHERE f.server_id = $1 AND f.kind = 'join' AND f.at > now() - make_interval(secs => $2)
            AND NOT u.is_bot AND (NOT $3 OR u.created_at > now() - interval '7 days')
          GROUP BY f.user_id ORDER BY min(f.at) LIMIT $4",
    )
    .bind(server_id)
    .bind(window as f64)
    .bind(recent)
    .bind(MAX_ACCOUNTS)
    .fetch_all(&mut *tx)
    .await?;
    if (ids.len() as i64) < cfg["count"].as_i64().unwrap_or(10) {
        return Ok(());
    }
    let rid = insert_alert(&mut tx, server_id, channel, &ids, cfg, false).await?;
    tx.commit().await?;
    super::quarantine::on_raid(st, server_id, &ids).await;
    let _ = crate::moderation::reports::alert_team(st, server_id, "Beaucoup de comptes arrivent d'un coup : regardez l'alerte Anti-raid.", "", &ids).await;
    publish(st, server_id, channel, rid, cfg).await
}

async fn insert_alert(tx: &mut sqlx::PgConnection, server_id: i64, channel: i64, ids: &[i64], cfg: &Value, test: bool) -> ApiResult<i64> {
    Ok(sqlx::query_scalar("INSERT INTO raid_alerts (server_id, channel_id, user_ids, window_secs, minutes, test) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id")
        .bind(server_id)
        .bind(channel)
        .bind(ids)
        .bind(cfg["window"].as_i64().unwrap_or(60) as i32)
        .bind(cfg["minutes"].as_i64().unwrap_or(30) as i32)
        .bind(test)
        .fetch_one(tx)
        .await?)
}

/// Publie la carte, en prévenant le rôle choisi (seulement ceux qui voient ce salon).
async fn publish(st: &AppState, server_id: i64, channel: i64, rid: i64, cfg: &Value) -> ApiResult<()> {
    let mentions: Vec<i64> = match cfg["role_id"].as_i64() {
        Some(role) => sqlx::query_scalar(
            "SELECT mr.user_id FROM member_roles mr JOIN roles r ON r.id = mr.role_id AND r.server_id = $1
              WHERE mr.server_id = $1 AND mr.role_id = $2 AND channel_perms($1, $3, mr.user_id) & 1 <> 0 LIMIT 500",
        )
        .bind(server_id)
        .bind(role)
        .bind(channel)
        .fetch_all(&st.db)
        .await?,
        None => vec![],
    };
    messaging::post_system_message(st, channel, &format!("[[raid:{rid}]]"), mentions).await
}

/// Les cartes déjà affichées se rechargent.
async fn notify(st: &AppState, rid: i64) {
    let row: Option<(i64, i64)> = sqlx::query_as("SELECT server_id, channel_id FROM raid_alerts WHERE id = $1").bind(rid).fetch_optional(&st.db).await.ok().flatten();
    let Some((sid, cid)) = row else { return };
    if let Ok(ids) = servers::channel_audience(st, sid, Some(cid)).await {
        st.hub.send_users(&ids, &event("RAID_UPDATE", json!({ "id": rid })));
    }
}

#[derive(sqlx::FromRow)]
struct Alert {
    server_id: i64,
    channel_id: i64,
    user_ids: Vec<i64>,
    minutes: i32,
    status: String,
    test: bool,
}

/// Alerte lisible par cette personne : il faut voir le salon où elle est publiée.
async fn load(st: &AppState, user_id: i64, rid: i64) -> ApiResult<Alert> {
    let a: Alert = sqlx::query_as("SELECT server_id, channel_id, user_ids, minutes, status, test FROM raid_alerts WHERE id = $1")
        .bind(rid)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::not_found("Alerte introuvable"))?;
    messaging::channel_ctx(st, user_id, a.channel_id).await?;
    Ok(a)
}

async fn payload(st: &AppState, user_id: i64, rid: i64) -> ApiResult<Value> {
    let sql = format!(
        "SELECT jsonb_build_object('id', a.id, 'server_id', a.server_id, 'server_name', s.name, 'window', a.window_secs, 'minutes', a.minutes,
            'status', a.status, 'test', a.test, 'created_at', a.created_at,
            'actor', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = a.actor_id),
            'paused_until', (SELECT p.until FROM server_join_pause p WHERE p.server_id = a.server_id AND p.until > now()),
            'total', cardinality(a.user_ids),
            'recent', (SELECT count(*) FROM users u WHERE u.id = ANY(a.user_ids) AND u.created_at > a.created_at - interval '1 day'),
            'accounts', (SELECT coalesce(jsonb_agg({MINI_USER_SQL} || jsonb_build_object('created_at', u.created_at,
                            'member', EXISTS(SELECT 1 FROM server_members m WHERE m.server_id = a.server_id AND m.user_id = u.id))
                            ORDER BY u.created_at DESC), '[]'::jsonb) FROM users u WHERE u.id = ANY(a.user_ids)))
         FROM raid_alerts a JOIN servers s ON s.id = a.server_id WHERE a.id = $1"
    );
    let mut v: Value = sqlx::query_scalar(&sql).bind(rid).fetch_one(&st.db).await?;
    let sid = v["server_id"].as_i64().unwrap_or(0);
    let p = servers::member_perms(st, sid, user_id).await?.unwrap_or(0);
    v["can_answer"] = json!(p & perm::ADMINISTRATOR != 0);
    v["quarantine"] = json!(config(st, sid, "quarantine").await.is_some());
    Ok(v)
}

async fn get_alert(State(st): State<AppState>, u: AuthUser, Path(rid): Path<i64>) -> ApiResult<Json<Value>> {
    load(&st, u.id, rid).await?;
    Ok(Json(payload(&st, u.id, rid).await?))
}

#[derive(Deserialize)]
struct Answer {
    /// stop, extend, reopen ou ignore
    action: String,
}

async fn answer(State(st): State<AppState>, u: AuthUser, Path(rid): Path<i64>, Json(r): Json<Answer>) -> ApiResult<Json<Value>> {
    let a = load(&st, u.id, rid).await?;
    servers::require_perm(&st, a.server_id, u.id, perm::ADMINISTRATOR).await?;
    if a.test {
        return Err(AppError::bad_request("Alerte d'essai : les boutons ne font rien"));
    }
    let mut first_stop = false;
    let status = match r.action.as_str() {
        "stop" | "extend" => {
            // Prolonger part de la fin prévue ; arrêter part de maintenant. Une semaine au plus.
            sqlx::query(
                "INSERT INTO server_join_pause (server_id, until, actor_id) VALUES ($1, now() + make_interval(mins => $2), $3)
                 ON CONFLICT (server_id) DO UPDATE SET actor_id = $3,
                   until = LEAST(now() + interval '7 days', CASE WHEN $4 THEN GREATEST(server_join_pause.until, now()) ELSE now() END + make_interval(mins => $2))",
            )
            .bind(a.server_id)
            .bind(a.minutes)
            .bind(u.id)
            .bind(r.action == "extend")
            .execute(&st.db)
            .await?;
            "stopped"
        }
        "reopen" => {
            sqlx::query("DELETE FROM server_join_pause WHERE server_id = $1").bind(a.server_id).execute(&st.db).await?;
            "reopened"
        }
        "ignore" if a.status == "open" => "ignored",
        "ignore" => return Err(AppError::conflict("Quelqu'un a déjà répondu à cette alerte")),
        _ => return Err(AppError::bad_request("Réponse inconnue")),
    };
    // Deux administrateurs en même temps : une seule carte « arrivées arrêtées » est publiée.
    let changed = sqlx::query("UPDATE raid_alerts SET status = $2, actor_id = $3 WHERE id = $1 AND status <> $2")
        .bind(rid)
        .bind(status)
        .bind(u.id)
        .execute(&st.db)
        .await?
        .rows_affected()
        > 0;
    if status == "stopped" && changed {
        first_stop = true;
    }
    servers::audit(&st, a.server_id, u.id, &format!("raid_{}", r.action), "server", Some(a.server_id), json!({ "alert": rid, "minutes": a.minutes })).await;
    if first_stop {
        let _ = messaging::post_system_message(&st, a.channel_id, &format!("[[raidstop:{rid}]]"), vec![]).await;
    }
    notify(&st, rid).await;
    Ok(Json(payload(&st, u.id, rid).await?))
}

#[derive(Deserialize)]
struct Kick {
    user_ids: Vec<i64>,
}

/// Expulse les comptes choisis dans l'alerte : mêmes droits et même journal qu'une expulsion à la main.
async fn kick(State(st): State<AppState>, u: AuthUser, Path(rid): Path<i64>, Json(r): Json<Kick>) -> ApiResult<Json<Value>> {
    let a = load(&st, u.id, rid).await?;
    servers::require_perm(&st, a.server_id, u.id, perm::ADMINISTRATOR).await?;
    if a.test {
        return Err(AppError::bad_request("Alerte d'essai : les boutons ne font rien"));
    }
    let mut ids = r.user_ids;
    ids.sort_unstable();
    ids.dedup();
    if ids.is_empty() || ids.iter().any(|i| !a.user_ids.contains(i)) {
        return Err(AppError::bad_request("Choisissez des comptes de cette alerte"));
    }
    let members: Vec<i64> = sqlx::query_scalar("SELECT user_id FROM server_members WHERE server_id = $1 AND user_id = ANY($2)")
        .bind(a.server_id)
        .bind(&ids)
        .fetch_all(&st.db)
        .await?;
    let (mut done, mut refused) = (0, 0);
    for uid in members {
        match servers::kick_member(State(st.clone()), u.clone(), Path((a.server_id, uid))).await {
            Ok(_) => done += 1,
            Err(_) => refused += 1,
        }
    }
    notify(&st, rid).await;
    Ok(Json(json!({ "kicked": done, "refused": refused })))
}

/// Met en quarantaine tous les comptes de l'alerte encore présents (bot Quarantaine).
async fn isolate(State(st): State<AppState>, u: AuthUser, Path(rid): Path<i64>) -> ApiResult<Json<Value>> {
    let a = load(&st, u.id, rid).await?;
    servers::require_perm(&st, a.server_id, u.id, perm::ADMINISTRATOR).await?;
    if a.test {
        return Err(AppError::bad_request("Alerte d'essai : les boutons ne font rien"));
    }
    let mut done = 0;
    for uid in a.user_ids {
        if super::quarantine::check_rank(&st, a.server_id, u.id, uid).await.is_ok() && super::quarantine::isolate(&st, a.server_id, uid, Some(u.id), "Arrivée pendant une alerte Anti-raid").await? {
            done += 1;
        }
    }
    notify(&st, rid).await;
    Ok(Json(json!({ "isolated": done })))
}

/// Alerte d'essai, publiée dans le salon choisi : même apparence, boutons sans effet.
async fn test_alert(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    st.actions.check(&st.db, u.id, "raid_test")?;
    let cfg = config(&st, id, "raid").await.ok_or_else(|| AppError::bad_request("Activez d'abord l'anti-raid"))?;
    let channel = messaging::announce_channel(&st, id, cfg["channel_id"].as_i64(), u.id)
        .await
        .ok_or_else(|| AppError::bad_request("Choisissez d'abord un salon d'alerte où vous pouvez écrire"))?;
    let mut tx = st.db.begin().await?;
    let rid = insert_alert(&mut tx, id, channel, &[u.id], &cfg, true).await?;
    tx.commit().await?;
    // Essai : le rôle n'est pas dérangé.
    messaging::post_system_message(&st, channel, &format!("[[raid:{rid}]]"), vec![]).await?;
    Ok(Json(json!({ "ok": true, "channel_id": channel })))
}
