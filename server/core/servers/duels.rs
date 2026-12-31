//! Défi d'une semaine entre deux serveurs alliés : parties gagnées contre l'autre serveur et quêtes finies.
//! Jamais le nombre de messages. 30 points par personne et par jour, et un total rapporté à la taille.

use axum::{
    extract::{Path, State},
    routing::{get, post},
    Json, Router,
};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{audit, broadcast_server, member_perms, perm, require_perm};
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    notifications::{event, notify},
    state::AppState,
};

const GAME: i64 = 10;
const QUEST: i64 = 5;
const PER_DAY: i64 = 30;

pub fn routes() -> Router<AppState> {
    Router::new().route("/servers/{id}/duels", get(show).post(propose)).route("/servers/{id}/duels/{did}/answer", post(answer))
}

/// Total affiché : les points divisés par la racine de la taille. Un grand serveur garde un petit avantage,
/// un petit serveur très actif peut gagner.
fn total(points: i64, size: i32) -> i64 {
    (points as f64 * 10.0 / (size.max(5) as f64).sqrt()).round() as i64
}

async fn name_owner(st: &AppState, id: i64) -> ApiResult<(String, i64)> {
    Ok(sqlx::query_as("SELECT name, owner_id FROM servers WHERE id = $1").bind(id).fetch_one(&st.db).await?)
}

async fn tell(st: &AppState, id: i64, text: String) {
    if let Ok((name, owner)) = name_owner(st, id).await {
        notify(st, owner, "server_notice", json!({"server_id": id, "server_name": name, "tab": "allies", "text": text})).await;
    }
}

type Row = (i64, i64, i64, String, Option<chrono::DateTime<Utc>>, i32, i32, Option<i64>);
const ROW: &str = "SELECT id, from_id, to_id, status, ends_at, from_size, to_size, winner_id FROM server_duels";

/// Points de chaque côté : (serveur, points, personnes, parties, quêtes).
async fn points(st: &AppState, did: i64) -> ApiResult<Vec<(i64, i64, i64, i64, i64)>> {
    Ok(sqlx::query_as("SELECT server_id, sum(points)::bigint, count(DISTINCT user_id), count(*) FILTER (WHERE kind = 'game'), count(*) FILTER (WHERE kind = 'quest') FROM server_duel_points WHERE duel_id = $1 GROUP BY server_id").bind(did).fetch_all(&st.db).await?)
}

async fn card(st: &AppState, id: i64, uid: i64, r: Row) -> ApiResult<Value> {
    let (did, from, to, status, ends, fs, ts, winner) = r;
    let pts = points(st, did).await?;
    let side = |sid: i64, size: i32, v: Value| {
        let p = pts.iter().find(|p| p.0 == sid).copied().unwrap_or((sid, 0, 0, 0, 0));
        json!({"server": v, "total": total(p.1, size), "people": p.2, "size": size, "games": p.3, "quests": p.4})
    };
    let info = |sid: i64| async move { sqlx::query_scalar::<_, Value>("SELECT jsonb_build_object('id', id, 'name', name, 'icon_url', icon_url) FROM servers WHERE id = $1").bind(sid).fetch_one(&st.db).await };
    let (a, b) = (side(from, fs, info(from).await?), side(to, ts, info(to).await?));
    let today: i64 = sqlx::query_scalar("SELECT coalesce(sum(points), 0)::bigint FROM server_duel_points WHERE duel_id = $1 AND user_id = $2 AND day = $3").bind(did).bind(uid).bind(crate::community::today()).fetch_one(&st.db).await?;
    let (us, them) = if from == id { (a, b) } else { (b, a) };
    Ok(json!({"id": did, "status": status, "ends_at": ends, "us": us, "them": them, "received": to == id, "won": winner.map(|w| w == id), "today": today, "per_day": PER_DAY, "points": {"game": GAME, "quest": QUEST}}))
}

/// Défi en cours, demande en attente (équipe), ou dernier résultat.
async fn show(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let p = member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Non membre"))?;
    let manage = p & perm::MANAGE_SERVER != 0;
    let row: Option<Row> = sqlx::query_as(&format!(
        "{ROW} WHERE $1 IN (from_id, to_id) AND (status = 'running' OR (status = 'pending' AND $2) OR (status = 'done' AND ends_at > now() - interval '30 days'))
          ORDER BY array_position(ARRAY['running','pending','done'], status), id DESC LIMIT 1"
    ))
    .bind(id)
    .bind(manage)
    .fetch_optional(&st.db)
    .await?;
    let allies: Value = if manage {
        sqlx::query_scalar("SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) ORDER BY lower(s.name)), '[]') FROM server_alliances a JOIN servers s ON s.id = CASE WHEN a.from_id = $1 THEN a.to_id ELSE a.from_id END WHERE $1 IN (a.from_id, a.to_id) AND a.status = 'accepted'")
            .bind(id)
            .fetch_one(&st.db)
            .await?
    } else {
        json!([])
    };
    let duel = match row {
        Some(r) => card(&st, id, u.id, r).await?,
        None => Value::Null,
    };
    Ok(Json(json!({"duel": duel, "allies": allies, "manage": manage, "trophies": trophies(&st, id).await})))
}

/// Trophées affichés : un mois après la victoire.
pub async fn trophies(st: &AppState, id: i64) -> Value {
    sqlx::query_scalar("SELECT coalesce(jsonb_agg(jsonb_build_object('against', s.name, 'until', d.ends_at + interval '30 days') ORDER BY d.ends_at DESC), '[]') FROM server_duels d JOIN servers s ON s.id = CASE WHEN d.from_id = $1 THEN d.to_id ELSE d.from_id END WHERE d.winner_id = $1 AND d.status = 'done' AND d.ends_at > now() - interval '30 days'")
        .bind(id)
        .fetch_one(&st.db)
        .await
        .unwrap_or_else(|_| json!([]))
}

/// Un défi est-il en cours ?
pub async fn running(st: &AppState, id: i64) -> bool {
    sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM server_duels WHERE $1 IN (from_id, to_id) AND status = 'running')").bind(id).fetch_one(&st.db).await.unwrap_or(false)
}

#[derive(Deserialize)]
struct Propose {
    server_id: i64,
}

async fn propose(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Propose>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    st.actions.check(&st.db, u.id, "alliance")?;
    let ally: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM server_alliances WHERE status = 'accepted' AND ((from_id = $1 AND to_id = $2) OR (from_id = $2 AND to_id = $1)))").bind(id).bind(r.server_id).fetch_one(&st.db).await?;
    if !ally {
        return Err(AppError::bad_request("Un défi se lance entre deux serveurs alliés"));
    }
    let mut tx = st.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(4243, 1)").execute(&mut *tx).await?;
    let busy: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM server_duels WHERE status IN ('pending', 'running') AND (from_id IN ($1, $2) OR to_id IN ($1, $2)))").bind(id).bind(r.server_id).fetch_one(&mut *tx).await?;
    if busy {
        return Err(AppError::conflict("L'un des deux serveurs a déjà un défi en cours ou en attente"));
    }
    let did: i64 = sqlx::query_scalar("INSERT INTO server_duels (from_id, to_id) VALUES ($1,$2) RETURNING id").bind(id).bind(r.server_id).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    let (from, _) = name_owner(&st, id).await?;
    audit(&st, id, u.id, "duel_propose", "server", Some(r.server_id), json!({"duel": did})).await;
    tell(&st, r.server_id, format!("« {from} » vous propose un défi d'une semaine. Répondez dans le menu du serveur.")).await;
    show(State(st), u, Path(id)).await
}

#[derive(Deserialize)]
struct Answer {
    accept: bool,
}

/// Accepter, refuser, ou annuler sa propre demande.
async fn answer(State(st): State<AppState>, u: AuthUser, Path((id, did)): Path<(i64, i64)>, Json(r): Json<Answer>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let size = "(SELECT count(*)::int FROM server_members m JOIN users x ON x.id = m.user_id AND NOT x.is_bot WHERE m.server_id = ";
    let accept = format!("UPDATE server_duels SET status = 'running', starts_at = now(), ends_at = now() + interval '7 days', from_size = {size}from_id), to_size = {size}to_id) WHERE id = $1 AND to_id = $2 AND status = 'pending' RETURNING from_id, to_id");
    let refuse = "UPDATE server_duels SET status = 'refused' WHERE id = $1 AND $2 IN (from_id, to_id) AND status = 'pending' RETURNING from_id, to_id";
    let done: Option<(i64, i64)> = sqlx::query_as(if r.accept { &accept } else { refuse })
    .bind(did)
    .bind(id)
    .fetch_optional(&st.db)
    .await?;
    let (from, to) = done.ok_or_else(|| AppError::not_found("Cette demande n'existe plus"))?;
    audit(&st, id, u.id, if r.accept { "duel_accept" } else { "duel_refuse" }, "server", Some(if from == id { to } else { from }), json!({"duel": did})).await;
    if to == id {
        let (name, _) = name_owner(&st, id).await?;
        tell(&st, from, if r.accept { format!("« {name} » accepte votre défi : il commence maintenant, pour une semaine.") } else { format!("« {name} » n'accepte pas votre défi.") }).await;
    }
    if r.accept {
        news(&st, &[from, to]).await;
    }
    show(State(st), u, Path(id)).await
}

async fn news(st: &AppState, ids: &[i64]) {
    for id in ids {
        broadcast_server(st, *id, event("DUEL_UPDATE", json!({"server_id": id}))).await;
    }
}

/// Défis en cours d'une personne : (défi, son serveur). Membre des deux : elle joue pour celui rejoint en premier.
async fn sides(st: &AppState, uid: i64) -> ApiResult<Vec<(i64, i64)>> {
    Ok(sqlx::query_as(
        "SELECT DISTINCT ON (d.id) d.id, m.server_id FROM server_duels d JOIN server_members m ON m.server_id IN (d.from_id, d.to_id) AND m.user_id = $1
          WHERE d.status = 'running' AND now() < d.ends_at AND m.joined_at < coalesce(d.starts_at, now()) + interval '1 day' ORDER BY d.id, m.joined_at, m.server_id",
    )
    .bind(uid)
    .fetch_all(&st.db)
    .await?)
}

async fn add(st: &AppState, did: i64, sid: i64, uid: i64, kind: &str, key: &str, points: i64) -> ApiResult<()> {
    let day = crate::community::today();
    let mut tx = st.db.begin().await?;
    // Verrou par personne : la limite du jour tient même avec deux parties finies en même temps.
    sqlx::query("SELECT pg_advisory_xact_lock(4244, ($1 % 2147483647)::int)").bind(uid).execute(&mut *tx).await?;
    let n = sqlx::query(
        "INSERT INTO server_duel_points (duel_id, server_id, user_id, kind, key, points, day)
         SELECT $1,$2,$3,$4,$5, least($6::bigint, $8::bigint - x.n)::int, $7 FROM (SELECT coalesce(sum(points), 0)::bigint AS n FROM server_duel_points WHERE duel_id = $1 AND user_id = $3 AND day = $7) x WHERE x.n < $8 ON CONFLICT DO NOTHING",
    )
    .bind(did)
    .bind(sid)
    .bind(uid)
    .bind(kind)
    .bind(key)
    .bind(points)
    .bind(day)
    .bind(PER_DAY)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    if n.rows_affected() > 0 {
        let ids: Option<(i64, i64)> = sqlx::query_as("SELECT from_id, to_id FROM server_duels WHERE id = $1").bind(did).fetch_optional(&st.db).await?;
        if let Some((a, b)) = ids {
            news(st, &[a, b]).await;
        }
    }
    Ok(())
}

/// Quête finie : compte une fois dans le défi en cours.
pub async fn quest_done(st: &AppState, uid: i64, key: &str) {
    for (did, sid) in sides(st, uid).await.unwrap_or_default() {
        let _ = add(st, did, sid, uid, "quest", key, QUEST).await;
    }
}

/// Partie finie en vocal : chaque gagnant marque s'il a battu au moins une personne de l'autre serveur.
/// La même personne battue ne rapporte qu'une fois par jour.
pub async fn game_won(st: &AppState, winners: &[i64], losers: &[i64]) {
    if winners.is_empty() || losers.is_empty() {
        return;
    }
    let mut lost = vec![];
    for l in losers {
        lost.push((*l, sides(st, *l).await.unwrap_or_default()));
    }
    let day = crate::community::today();
    for w in winners {
        for (did, sid) in sides(st, *w).await.unwrap_or_default() {
            if let Some((l, _)) = lost.iter().find(|(_, s)| s.iter().any(|x| x.0 == did && x.1 != sid)) {
                let _ = add(st, did, sid, *w, "game", &format!("{day}:{l}"), GAME).await;
            }
        }
    }
}

/// Toutes les minutes : fin des défis. À égalité, personne ne gagne.
pub async fn tick(st: &AppState) {
    let due: Vec<Row> = sqlx::query_as(&format!("{ROW} WHERE status = 'running' AND ends_at <= now() LIMIT 50")).fetch_all(&st.db).await.unwrap_or_default();
    for (did, from, to, _, _, fs, ts, _) in due {
        let Ok(p) = points(st, did).await else { continue };
        let of = |sid: i64, size: i32| total(p.iter().find(|x| x.0 == sid).map_or(0, |x| x.1), size);
        let (a, b) = (of(from, fs), of(to, ts));
        let winner = if a > b { Some(from) } else if b > a { Some(to) } else { None };
        let ok = sqlx::query("UPDATE server_duels SET status = 'done', winner_id = $2 WHERE id = $1 AND status = 'running'").bind(did).bind(winner).execute(&st.db).await.map(|r| r.rows_affected()).unwrap_or(0);
        if ok == 0 {
            continue;
        }
        for (sid, other, us, them) in [(from, to, a, b), (to, from, b, a)] {
            let Ok((name, _)) = name_owner(st, other).await else { continue };
            tell(st, sid, match winner {
                Some(w) if w == sid => format!("Défi gagné contre « {name} », {us} à {them}. Le trophée s'affiche pendant un mois."),
                Some(_) => format!("Défi terminé : « {name} » gagne {them} à {us}."),
                None => format!("Défi terminé contre « {name} » : égalité, {us} partout."),
            })
            .await;
        }
        news(st, &[from, to]).await;
    }
    let _ = sqlx::query("UPDATE server_duels SET status = 'refused' WHERE status = 'pending' AND created_at < now() - interval '7 days'").execute(&st.db).await;
}

#[cfg(test)]
mod tests {
    use super::total;

    #[test]
    fn total_rapporte_a_la_taille() {
        // Même activité par personne : le grand serveur garde l'avantage, mais pas dix fois plus.
        assert!(total(1000, 100) > total(100, 10) && total(1000, 100) < 10 * total(100, 10));
        // Un très petit serveur ne profite pas d'une division minuscule.
        assert_eq!(total(30, 1), total(30, 5));
    }
}
