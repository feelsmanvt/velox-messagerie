//! Système de flammes : défi quotidien de régularité entre amis ou en groupe.
//!
//! - Tous les membres doivent accepter la proposition.
//! - Chaque jour, chaque participant envoie une photo prise avec la caméra intégrée.
//!   L'appareil demande un *nonce* au moment d'ouvrir la caméra (valable 3 min, usage unique).
//! - Seule l'heure du serveur fait foi ; échéance 23h59 dans le fuseau de la flamme.
//! - Échec : compteur à zéro (record et historique conservés) et conversation gelée 24 h,
//!   sauf pour l'Owner (ID 1) qui conserve le droit d'écrire.

use axum::{
    extract::{Path, State},
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging::{self, NewMessage},
    notifications::{event, notify},
    security::crypto,
    state::AppState,
    users,
};

const NONCE_TTL_SECS: i64 = 180;
const LOCK_HOURS: i64 = 24;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/channels/{id}/flame", get(get_flame).post(propose))
        .route("/flames/{id}/accept", post(accept))
        .route("/flames/{id}/decline", post(decline))
        .route("/flames/{id}/restart", post(restart))
        .route("/flames/{id}/end", post(end_flame))
        .route("/flames/{id}/nonce", post(issue_nonce))
        .route("/flames/{id}/submit", post(submit))
        .route("/me/flames", get(my_flames))
        .route("/me/flame-shields", get(my_shields))
}

fn tz_of(name: &str) -> Tz {
    name.parse().unwrap_or(chrono_tz::Europe::Paris)
}

fn today_in(tz: &Tz) -> NaiveDate {
    Utc::now().with_timezone(tz).date_naive()
}

/// Instant UTC de l'échéance (23:59:59 heure locale de la flamme).
fn deadline(tz: &Tz, day: NaiveDate) -> Option<DateTime<Utc>> {
    tz.from_local_datetime(&day.and_hms_opt(23, 59, 59)?).earliest().map(|d| d.with_timezone(&Utc))
}

#[derive(sqlx::FromRow)]
struct Flame {
    id: i64,
    channel_id: i64,
    status: String,
    count: i32,
    best: i32,
    timezone: String,
    current_day: Option<NaiveDate>,
}

async fn load(st: &AppState, id: i64) -> ApiResult<Flame> {
    Ok(sqlx::query_as("SELECT id, channel_id, status, count, best, timezone, current_day FROM flames WHERE id = $1")
        .bind(id)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::not_found("Flamme introuvable"))?)
}

async fn require_member(st: &AppState, flame_id: i64, user_id: i64) -> ApiResult<()> {
    // Participant de la flamme ET toujours membre de la conversation (un retrait du groupe ne
    // supprime pas flame_members).
    let (ok,): (bool,) = sqlx::query_as(
        "SELECT EXISTS(SELECT 1 FROM flame_members fm JOIN flames f ON f.id = fm.flame_id
                       JOIN channel_members cm ON cm.channel_id = f.channel_id AND cm.user_id = fm.user_id
                       WHERE fm.flame_id = $1 AND fm.user_id = $2)",
    )
        .bind(flame_id)
        .bind(user_id)
        .fetch_one(&st.db)
        .await?;
    if !ok {
        return Err(AppError::forbidden("Vous ne participez pas à cette flamme"));
    }
    Ok(())
}

/// État complet d'une flamme pour l'affichage.
pub async fn flame_state(st: &AppState, channel_id: i64) -> ApiResult<Value> {
    let f: Option<Flame> = sqlx::query_as("SELECT id, channel_id, status, count, best, timezone, current_day FROM flames WHERE channel_id = $1")
        .bind(channel_id)
        .fetch_optional(&st.db)
        .await?;
    let locked: Option<DateTime<Utc>> = sqlx::query_scalar("SELECT locked_until FROM channels WHERE id = $1").bind(channel_id).fetch_one(&st.db).await?;
    let locked = locked.filter(|l| *l > Utc::now());
    let Some(f) = f else {
        return Ok(json!({ "flame": null, "locked_until": locked }));
    };
    let tz = tz_of(&f.timezone);
    let day = f.current_day.unwrap_or_else(|| today_in(&tz));
    let members: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('user_id', fm.user_id, 'accepted', fm.accepted,
            'submitted_today', EXISTS(SELECT 1 FROM flame_submissions s WHERE s.flame_id = fm.flame_id AND s.user_id = fm.user_id AND s.day = $2))), '[]'::jsonb)
         FROM flame_members fm WHERE fm.flame_id = $1",
    )
    .bind(f.id)
    .bind(day)
    .fetch_one(&st.db)
    .await?;
    let history: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(h ORDER BY h.id DESC), '[]'::jsonb) FROM (SELECT * FROM flame_history WHERE flame_id = $1 ORDER BY id DESC LIMIT 60) h",
    )
    .bind(f.id)
    .fetch_one(&st.db)
    .await?;
    Ok(json!({
        "flame": {
            "id": f.id, "channel_id": f.channel_id, "status": f.status, "count": f.count, "best": f.best,
            "timezone": f.timezone, "current_day": day,
            "deadline": if f.status == "active" { deadline(&tz, day) } else { None },
            "server_time": Utc::now(),
            "members": members, "history": history,
        },
        "locked_until": locked,
    }))
}

async fn broadcast(st: &AppState, channel_id: i64) {
    if let Ok(state) = flame_state(st, channel_id).await {
        let ids: Vec<i64> = sqlx::query_scalar("SELECT user_id FROM channel_members WHERE channel_id = $1")
            .bind(channel_id)
            .fetch_all(&st.db)
            .await
            .unwrap_or_default();
        st.hub.send_users(&ids, &event("FLAME_UPDATE", json!({"channel_id": channel_id, "state": state})));
    }
}

async fn history(st: &AppState, flame_id: i64, ev: &str, count: i32, day: Option<NaiveDate>) {
    let _ = sqlx::query("INSERT INTO flame_history (flame_id, event, count, day) VALUES ($1,$2,$3,$4)")
        .bind(flame_id)
        .bind(ev)
        .bind(count)
        .bind(day)
        .execute(&st.db)
        .await;
}

// ------------------------------------------------------------------ Routes

async fn get_flame(State(st): State<AppState>, u: AuthUser, Path(channel_id): Path<i64>) -> ApiResult<Json<Value>> {
    messaging::channel_ctx(&st, u.id, channel_id).await?;
    Ok(Json(flame_state(&st, channel_id).await?))
}

#[derive(Deserialize, Default)]
struct ProposeReq {
    timezone: Option<String>,
}

async fn invite_members(st: &AppState, flame_id: i64, channel_id: i64, proposer: i64) -> ApiResult<Vec<i64>> {
    sqlx::query("DELETE FROM flame_members WHERE flame_id = $1").bind(flame_id).execute(&st.db).await?;
    sqlx::query("INSERT INTO flame_members (flame_id, user_id, accepted) SELECT $1, user_id, user_id = $3 FROM channel_members WHERE channel_id = $2")
        .bind(flame_id)
        .bind(channel_id)
        .bind(proposer)
        .execute(&st.db)
        .await?;
    Ok(sqlx::query_scalar("SELECT user_id FROM flame_members WHERE flame_id = $1 AND user_id <> $2").bind(flame_id).bind(proposer).fetch_all(&st.db).await?)
}

async fn propose(State(st): State<AppState>, u: AuthUser, Path(channel_id): Path<i64>, body: Option<Json<ProposeReq>>) -> ApiResult<Json<Value>> {
    let ctx = messaging::channel_ctx(&st, u.id, channel_id).await?;
    st.actions.check(&st.db, u.id, "flame_propose")?;
    if !matches!(ctx.kind.as_str(), "dm" | "group") {
        return Err(AppError::bad_request("Les flammes se lancent dans une conversation privée ou un groupe"));
    }
    if ctx.locked_until.is_some_and(|l| l > Utc::now()) {
        return Err(AppError::locked("Conversation gelée : attendez la fin du blocage"));
    }
    if ctx.kind == "dm" {
        let other: Option<i64> = sqlx::query_scalar("SELECT user_id FROM channel_members WHERE channel_id = $1 AND user_id <> $2").bind(channel_id).bind(u.id).fetch_optional(&st.db).await?;
        if let Some(o) = other {
            if crate::users::is_blocked(&st, u.id, o).await? {
                return Err(AppError::forbidden("Impossible de proposer une flamme à cet utilisateur"));
            }
        }
    }
    let existing: Option<(i64, String)> = sqlx::query_as("SELECT id, status FROM flames WHERE channel_id = $1").bind(channel_id).fetch_optional(&st.db).await?;
    let tz_name = match body.and_then(|b| b.0.timezone) {
        Some(t) => {
            t.parse::<Tz>().map_err(|_| AppError::bad_request("Fuseau horaire inconnu"))?;
            t
        }
        None => sqlx::query_scalar("SELECT timezone FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await?,
    };
    let flame_id = match existing {
        Some((_, s)) if s == "active" || s == "pending" => return Err(AppError::conflict("Une flamme existe déjà dans cette conversation")),
        Some((id, _)) => {
            sqlx::query("UPDATE flames SET status = 'pending', creator_id = $2, timezone = $3, count = 0, current_day = NULL WHERE id = $1")
                .bind(id)
                .bind(u.id)
                .bind(&tz_name)
                .execute(&st.db)
                .await?;
            history(&st, id, "restarted", 0, None).await;
            id
        }
        None => {
            let (id,): (i64,) = sqlx::query_as("INSERT INTO flames (channel_id, creator_id, timezone) VALUES ($1,$2,$3) RETURNING id")
                .bind(channel_id)
                .bind(u.id)
                .bind(&tz_name)
                .fetch_one(&st.db)
                .await?;
            id
        }
    };
    let mut others = invite_members(&st, flame_id, channel_id, u.id).await?;
    crate::users::drop_blockers(&st, u.id, &mut others).await?;
    for o in others {
        notify(&st, o, "flame_proposal", json!({"channel_id": channel_id, "flame_id": flame_id, "from": u.id, "username": u.username})).await;
    }
    let _ = messaging::post_system_message(
        &st,
        channel_id,
        &format!("🔥 <@{}> propose une **flamme** ! Chaque membre doit accepter pour l'allumer.", u.id),
        vec![],
    )
    .await;
    broadcast(&st, channel_id).await;
    Ok(Json(flame_state(&st, channel_id).await?))
}

async fn accept(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let f = load(&st, id).await?;
    require_member(&st, id, u.id).await?;
    if f.status != "pending" {
        return Err(AppError::bad_request("Cette flamme n'attend pas de réponse"));
    }
    sqlx::query("UPDATE flame_members SET accepted = TRUE WHERE flame_id = $1 AND user_id = $2").bind(id).bind(u.id).execute(&st.db).await?;
    let (waiting,): (i64,) = sqlx::query_as("SELECT count(*) FROM flame_members WHERE flame_id = $1 AND NOT accepted").bind(id).fetch_one(&st.db).await?;
    if waiting == 0 {
        let tz = tz_of(&f.timezone);
        let today = today_in(&tz);
        sqlx::query("UPDATE flames SET status = 'active', count = 0, current_day = $2, started_at = now(), lost_at = NULL WHERE id = $1")
            .bind(id)
            .bind(today)
            .execute(&st.db)
            .await?;
        history(&st, id, "started", 0, Some(today)).await;
        let _ = messaging::post_system_message(
            &st,
            f.channel_id,
            "🔥 La flamme est **allumée** ! Envoyez chacun une photo prise avec la caméra Zouplin avant 23h59 chaque jour.",
            vec![],
        )
        .await;
    }
    broadcast(&st, f.channel_id).await;
    Ok(Json(flame_state(&st, f.channel_id).await?))
}

async fn decline(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let f = load(&st, id).await?;
    require_member(&st, id, u.id).await?;
    if f.status != "pending" {
        return Err(AppError::bad_request("Cette flamme n'attend pas de réponse"));
    }
    if f.best == 0 {
        sqlx::query("DELETE FROM flames WHERE id = $1").bind(id).execute(&st.db).await?;
    } else {
        sqlx::query("UPDATE flames SET status = 'lost' WHERE id = $1").bind(id).execute(&st.db).await?;
    }
    let _ = messaging::post_system_message(&st, f.channel_id, &format!("<@{}> a décliné la flamme.", u.id), vec![]).await;
    broadcast(&st, f.channel_id).await;
    Ok(Json(flame_state(&st, f.channel_id).await?))
}

/// Mettre fin à la flamme d'un commun accord (sans gel de la conversation). Le record est conservé.
async fn end_flame(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let f = load(&st, id).await?;
    require_member(&st, id, u.id).await?;
    if f.status != "active" && f.status != "pending" {
        return Err(AppError::bad_request("Cette flamme est déjà terminée"));
    }
    sqlx::query("UPDATE flames SET status = 'ended', count = 0, current_day = NULL WHERE id = $1").bind(id).execute(&st.db).await?;
    history(&st, id, "ended", f.count, None).await;
    let _ = messaging::post_system_message(&st, f.channel_id, &format!("<@{}> a mis fin à la flamme ({} jour{}).", u.id, f.count, if f.count > 1 { "s" } else { "" }), vec![]).await;
    broadcast(&st, f.channel_id).await;
    Ok(Json(flame_state(&st, f.channel_id).await?))
}

async fn restart(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let f = load(&st, id).await?;
    propose(State(st), u, Path(f.channel_id), None).await
}

async fn issue_nonce(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let f = load(&st, id).await?;
    require_member(&st, id, u.id).await?;
    if f.status != "active" {
        return Err(AppError::bad_request("La flamme n'est pas active"));
    }
    let day = f.current_day.unwrap_or_else(|| today_in(&tz_of(&f.timezone)));
    let (done,): (bool,) = sqlx::query_as("SELECT EXISTS(SELECT 1 FROM flame_submissions WHERE flame_id = $1 AND user_id = $2 AND day = $3)")
        .bind(id)
        .bind(u.id)
        .bind(day)
        .fetch_one(&st.db)
        .await?;
    if done {
        return Err(AppError::conflict("Vous avez déjà validé la flamme aujourd'hui"));
    }
    let nonce = crypto::random_token(24);
    sqlx::query("INSERT INTO flame_nonces (nonce, flame_id, user_id) VALUES ($1,$2,$3)").bind(&nonce).bind(id).bind(u.id).execute(&st.db).await?;
    Ok(Json(json!({ "nonce": nonce, "expires_in": NONCE_TTL_SECS, "server_time": Utc::now() })))
}

#[derive(Deserialize)]
struct SubmitReq {
    nonce: String,
    #[serde(default)]
    content: String,
    #[serde(default)]
    encrypted: bool,
    attachments: Vec<Value>,
    /// Déclaration du client : capture faite par la caméra intégrée (galerie bloquée côté client).
    #[serde(default)]
    source: String,
}

async fn submit(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<SubmitReq>) -> ApiResult<Json<Value>> {
    let f = load(&st, id).await?;
    require_member(&st, id, u.id).await?;
    if f.status != "active" {
        return Err(AppError::bad_request("La flamme n'est pas active"));
    }
    if r.source != "camera" || r.attachments.len() != 1 {
        return Err(AppError::bad_request("La photo doit être prise avec la caméra intégrée à Zouplin"));
    }
    // Nonce : usage unique, émis pour cet utilisateur et cette flamme, il y a moins de 3 minutes.
    let used: Option<String> = sqlx::query_scalar(
        "UPDATE flame_nonces SET used = TRUE
         WHERE nonce = $1 AND flame_id = $2 AND user_id = $3 AND NOT used AND issued_at > now() - make_interval(secs => $4)
         RETURNING nonce",
    )
    .bind(&r.nonce)
    .bind(id)
    .bind(u.id)
    .bind(NONCE_TTL_SECS as f64)
    .fetch_optional(&st.db)
    .await?;
    if used.is_none() {
        return Err(AppError::bad_request("Capture expirée ou déjà utilisée : reprenez une photo"));
    }
    let tz = tz_of(&f.timezone);
    let day = today_in(&tz); // horodatage serveur uniquement
    if f.current_day.is_some_and(|d| d != day) {
        return Err(AppError::bad_request("Changement de jour en cours, réessayez dans quelques secondes"));
    }
    let ctx = messaging::channel_ctx(&st, u.id, f.channel_id).await?;
    let msg = messaging::create_message(
        &st,
        &u,
        &ctx,
        NewMessage {
            content: r.content,
            encrypted: r.encrypted,
            kind: "flame_photo".into(),
            reply_to_id: None,
            attachments: r.attachments,
            mentions: vec![],
            poll_id: None,
            checklist_id: None,
            view_once: None,
        capsule: None,
            sticker_id: None,
            expires_in: None,
            nonce: None,
            components: None,
        },
        false,
    )
    .await?;
    let mid = msg["id"].as_i64();
    sqlx::query("INSERT INTO flame_submissions (flame_id, user_id, day, nonce, message_id) VALUES ($1,$2,$3,$4,$5)")
        .bind(id)
        .bind(u.id)
        .bind(day)
        .bind(&r.nonce)
        .bind(mid)
        .execute(&st.db)
        .await
        .map_err(|_| AppError::conflict("Vous avez déjà validé la flamme aujourd'hui"))?;

    // Tout le monde a validé ? → +1 jour
    let (missing,): (i64,) = sqlx::query_as(
        "SELECT count(*) FROM flame_members fm JOIN flames f ON f.id = fm.flame_id
         JOIN channel_members cm ON cm.channel_id = f.channel_id AND cm.user_id = fm.user_id
         WHERE fm.flame_id = $1 AND NOT EXISTS(SELECT 1 FROM flame_submissions s WHERE s.flame_id = $1 AND s.user_id = fm.user_id AND s.day = $2)",
    )
    .bind(id)
    .bind(day)
    .fetch_one(&st.db)
    .await?;
    // Une seule validation par jour, même si plusieurs envois finaux arrivent en même temps :
    // la ligne de la flamme est verrouillée et l'historique du jour revérifié sous ce verrou.
    let validated: Option<i32> = if missing == 0 {
        let mut tx = st.db.begin().await?;
        sqlx::query("SELECT id FROM flames WHERE id = $1 FOR UPDATE").bind(id).execute(&mut *tx).await?;
        let already: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM flame_history WHERE flame_id = $1 AND event = 'validated' AND day = $2)")
            .bind(id)
            .bind(day)
            .fetch_one(&mut *tx)
            .await?;
        let out = if already {
            None
        } else {
            let (count,): (i32,) = sqlx::query_as("UPDATE flames SET count = count + 1, best = GREATEST(best, count + 1) WHERE id = $1 RETURNING count")
                .bind(id)
                .fetch_one(&mut *tx)
                .await?;
            sqlx::query("INSERT INTO flame_history (flame_id, event, count, day) VALUES ($1, 'validated', $2, $3)")
                .bind(id)
                .bind(count)
                .bind(day)
                .execute(&mut *tx)
                .await?;
            Some(count)
        };
        tx.commit().await?;
        out
    } else {
        None
    };
    if let Some(count) = validated {
        let _ = messaging::post_system_message(&st, f.channel_id, &format!("🔥 Flamme validée : **{count} jour{}** !", if count > 1 { "s" } else { "" }), vec![]).await;
        let members: Vec<i64> = sqlx::query_scalar("SELECT user_id FROM flame_members WHERE flame_id = $1").bind(id).fetch_all(&st.db).await?;
        for m in members {
            users::unlock_achievement(&st, m, "first_flame").await;
            if count >= 30 {
                users::unlock_achievement(&st, m, "flames_30").await;
            }
            users::add_xp(&st, m, 10).await;
            crate::social::quests::hit(&st, m, "flame", &chrono::Utc::now().with_timezone(&chrono_tz::Europe::Paris).date_naive().to_string()).await;
        }
    }
    broadcast(&st, f.channel_id).await;
    Ok(Json(json!({ "message": msg, "state": flame_state(&st, f.channel_id).await? })))
}

async fn my_shields(State(st): State<AppState>, u: AuthUser) -> Json<Value> {
    Json(crate::features::plus::shields_left(&st, u.id).await)
}

async fn my_flames(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'channel_id', f.channel_id, 'status', f.status, 'count', f.count,
            'best', f.best, 'current_day', f.current_day, 'timezone', f.timezone,
            'submitted_today', EXISTS(SELECT 1 FROM flame_submissions s WHERE s.flame_id = f.id AND s.user_id = $1 AND s.day = f.current_day))
            ORDER BY f.count DESC), '[]'::jsonb)
         FROM flames f JOIN flame_members fm ON fm.flame_id = f.id AND fm.user_id = $1
         JOIN channel_members cm ON cm.channel_id = f.channel_id AND cm.user_id = $1",
    )
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

// ------------------------------------------------------------------ Tâche planifiée (passage de minuit)

pub async fn tick(st: &AppState) {
    // 1. Fin des blocages de 24 h
    let unlocked: Vec<i64> = sqlx::query_scalar("UPDATE channels SET locked_until = NULL WHERE locked_until IS NOT NULL AND locked_until <= now() RETURNING id")
        .fetch_all(&st.db)
        .await
        .unwrap_or_default();
    for ch in unlocked {
        let _ = messaging::post_system_message(st, ch, "🔓 La conversation est débloquée. Vous pouvez relancer une flamme !", vec![]).await;
        broadcast(st, ch).await;
    }

    // 2. Passage de jour des flammes actives
    let flames: Vec<Flame> = sqlx::query_as("SELECT id, channel_id, status, count, best, timezone, current_day FROM flames WHERE status = 'active'")
        .fetch_all(&st.db)
        .await
        .unwrap_or_default();
    for f in flames {
        let tz = tz_of(&f.timezone);
        let today = today_in(&tz);
        let Some(day) = f.current_day else {
            let _ = sqlx::query("UPDATE flames SET current_day = $2 WHERE id = $1").bind(f.id).bind(today).execute(&st.db).await;
            continue;
        };
        if day >= today {
            continue;
        }
        let missing: Vec<i64> = sqlx::query_scalar(
            "SELECT fm.user_id FROM flame_members fm JOIN channel_members cm ON cm.channel_id = $3 AND cm.user_id = fm.user_id
             WHERE fm.flame_id = $1 AND NOT EXISTS(SELECT 1 FROM flame_submissions s WHERE s.flame_id = $1 AND s.user_id = fm.user_id AND s.day = $2)",
        )
        .bind(f.id)
        .bind(day)
        .bind(f.channel_id)
        .fetch_all(&st.db)
        .await
        .unwrap_or_default();
        if missing.is_empty() {
            let _ = sqlx::query("UPDATE flames SET current_day = $2 WHERE id = $1 AND status = 'active'").bind(f.id).bind(today).execute(&st.db).await;
            broadcast(st, f.channel_id).await;
            continue;
        }
        // Boucliers personnels (Zouplin+ : 1 par mois, plus ceux offerts) : un seul suffit pour toute la flamme.
        // D'abord celui d'une personne qui a oublié sa photo, sinon celui d'un autre membre.
        let mut order = missing.clone();
        let others: Vec<i64> = sqlx::query_scalar(
            "SELECT fm.user_id FROM flame_members fm JOIN channel_members cm ON cm.channel_id = $2 AND cm.user_id = fm.user_id
             WHERE fm.flame_id = $1 AND fm.user_id <> ALL($3) ORDER BY fm.user_id",
        )
        .bind(f.id)
        .bind(f.channel_id)
        .bind(&missing)
        .fetch_all(&st.db)
        .await
        .unwrap_or_default();
        order.extend(others);
        if let Some(giver) = crate::features::plus::use_shield(st, &order).await {
            let _ = sqlx::query("UPDATE flames SET current_day = $2 WHERE id = $1 AND status = 'active'").bind(f.id).bind(today).execute(&st.db).await;
            history(st, f.id, "shield", f.count, Some(day)).await;
            let who = missing.iter().map(|m| format!("<@{m}>")).collect::<Vec<_>>().join(", ");
            let _ = messaging::post_system_message(
                st,
                f.channel_id,
                &format!("🛡️ **Un bouclier de flamme utilisé**, celui de <@{giver}> : la flamme de {} jour{} est sauvée. Photo manquante : {who}.", f.count, if f.count > 1 { "s" } else { "" }),
                vec![],
            )
            .await;
            broadcast(st, f.channel_id).await;
            continue;
        }
        // Flamme perdue
        let lock_until = Utc::now() + chrono::Duration::hours(LOCK_HOURS);
        let _ = sqlx::query("UPDATE flames SET status = 'lost', count = 0, lost_at = now() WHERE id = $1").bind(f.id).execute(&st.db).await;
        let _ = sqlx::query("UPDATE channels SET locked_until = $2 WHERE id = $1").bind(f.channel_id).bind(lock_until).execute(&st.db).await;
        history(st, f.id, "lost", f.count, Some(day)).await;
        let who = missing.iter().map(|m| format!("<@{m}>")).collect::<Vec<_>>().join(", ");
        let _ = messaging::post_system_message(
            st,
            f.channel_id,
            &format!(
                "💀 **Flamme perdue** après {} jour{} (record : {}). Photo manquante : {who}.\nLa conversation est gelée pendant 24 h.",
                f.count,
                if f.count > 1 { "s" } else { "" },
                f.best
            ),
            vec![],
        )
        .await;
        let members: Vec<i64> = sqlx::query_scalar("SELECT user_id FROM channel_members WHERE channel_id = $1").bind(f.channel_id).fetch_all(&st.db).await.unwrap_or_default();
        for m in &members {
            notify(&st, *m, "flame_lost", json!({"channel_id": f.channel_id, "count": f.count, "locked_until": lock_until})).await;
        }
        st.hub.send_users(&members, &event("CHANNEL_UPDATE", json!({"channel_id": f.channel_id, "locked_until": lock_until})));
        broadcast(st, f.channel_id).await;
    }

    // 3. Ménage des nonces
    let _ = sqlx::query("DELETE FROM flame_nonces WHERE issued_at < now() - interval '1 day'").execute(&st.db).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deadline_is_2359_local() {
        let tz: Tz = "Europe/Paris".parse().unwrap();
        let d = NaiveDate::from_ymd_opt(2026, 12, 7).unwrap();
        let dl = deadline(&tz, d).unwrap();
        assert_eq!(dl.to_rfc3339(), "2026-12-07T22:59:59+00:00");
    }
}
