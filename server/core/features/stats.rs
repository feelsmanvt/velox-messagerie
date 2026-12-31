//! Statistiques d'un serveur : membres, actifs, messages par jour, arrivées et départs (gratuit).
//! Statistiques avancées (rétention, heures d'activité, sources d'invitation) : si le propriétaire a
//! Zouplin+ ou si le serveur est au niveau 3.

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    servers::{self, perm},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/servers/{id}/stats", get(stats))
}

pub async fn advanced_allowed(st: &AppState, server_id: i64) -> ApiResult<bool> {
    let owner: i64 = sqlx::query_scalar("SELECT owner_id FROM servers WHERE id = $1").bind(server_id).fetch_one(&st.db).await?;
    Ok(super::is_plus(st, owner).await || crate::community::server_level(st, server_id).await? >= 3)
}

async fn stats(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let p = servers::member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Accès refusé"))?;
    if p & (perm::MANAGE_SERVER | perm::VIEW_AUDIT_LOG | perm::ADMINISTRATOR) == 0 {
        return Err(AppError::forbidden("Il faut la permission « Gérer le serveur » ou « Voir le journal d'audit »"));
    }
    let members: Vec<i64> = sqlx::query_scalar("SELECT user_id FROM server_members WHERE server_id = $1").bind(id).fetch_all(&st.db).await?;
    let online = members.iter().filter(|m| st.hub.presence_of(**m) != "offline").count();
    let summary: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'messages_30d', (SELECT count(*) FROM messages m JOIN channels c ON c.id = m.channel_id
                             WHERE c.server_id = $1 AND m.kind <> 'system' AND m.created_at > now() - interval '30 days'),
            'active_7d', (SELECT count(DISTINCT m.author_id) FROM messages m JOIN channels c ON c.id = m.channel_id
                          WHERE c.server_id = $1 AND m.kind <> 'system' AND m.created_at > now() - interval '7 days'),
            'active_30d', (SELECT count(DISTINCT m.author_id) FROM messages m JOIN channels c ON c.id = m.channel_id
                           WHERE c.server_id = $1 AND m.kind <> 'system' AND m.created_at > now() - interval '30 days'),
            'joins_30d', (SELECT count(*) FROM member_flow WHERE server_id = $1 AND kind = 'join' AND at > now() - interval '30 days'),
            'leaves_30d', (SELECT count(*) FROM member_flow WHERE server_id = $1 AND kind = 'leave' AND at > now() - interval '30 days'),
            'channels', (SELECT count(*) FROM channels WHERE server_id = $1 AND kind <> 'thread'))",
    )
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    // 30 derniers jours, jour par jour (heure de Paris).
    let days: Value = sqlx::query_scalar(
        "SELECT jsonb_agg(jsonb_build_object('day', d.day, 'messages', coalesce(mm.n, 0), 'joins', coalesce(j.n, 0), 'leaves', coalesce(l.n, 0)) ORDER BY d.day)
         FROM (SELECT generate_series((now() AT TIME ZONE 'Europe/Paris')::date - 29, (now() AT TIME ZONE 'Europe/Paris')::date, '1 day')::date AS day) d
         LEFT JOIN (SELECT (m.created_at AT TIME ZONE 'Europe/Paris')::date AS day, count(*) n FROM messages m JOIN channels c ON c.id = m.channel_id
                    WHERE c.server_id = $1 AND m.kind <> 'system' AND m.created_at > now() - interval '31 days' GROUP BY 1) mm ON mm.day = d.day
         LEFT JOIN (SELECT (at AT TIME ZONE 'Europe/Paris')::date AS day, count(*) n FROM member_flow WHERE server_id = $1 AND kind = 'join' GROUP BY 1) j ON j.day = d.day
         LEFT JOIN (SELECT (at AT TIME ZONE 'Europe/Paris')::date AS day, count(*) n FROM member_flow WHERE server_id = $1 AND kind = 'leave' GROUP BY 1) l ON l.day = d.day",
    )
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    let top_channels: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'messages', x.n) ORDER BY x.n DESC), '[]') FROM (
            SELECT c.id, c.name, count(*) n FROM messages m JOIN channels c ON c.id = m.channel_id
            WHERE c.server_id = $1 AND c.kind <> 'thread' AND m.kind <> 'system' AND m.created_at > now() - interval '30 days'
            GROUP BY c.id, c.name ORDER BY n DESC LIMIT 5) x",
    )
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    let mut out = json!({
        "members": members.len(), "online": online, "summary": summary, "days": days, "top_channels": top_channels,
        "advanced_available": advanced_allowed(&st, id).await?,
    });
    if out["advanced_available"] == json!(true) {
        let hours: Value = sqlx::query_scalar(
            "SELECT jsonb_agg(coalesce(x.n, 0) ORDER BY h.h) FROM generate_series(0, 23) h(h)
             LEFT JOIN (SELECT extract(hour FROM m.created_at AT TIME ZONE 'Europe/Paris')::int AS h, count(*) n
                        FROM messages m JOIN channels c ON c.id = m.channel_id
                        WHERE c.server_id = $1 AND m.kind <> 'system' AND m.created_at > now() - interval '30 days' GROUP BY 1) x ON x.h = h.h",
        )
        .bind(id)
        .fetch_one(&st.db)
        .await?;
        let sources: Value = sqlx::query_scalar(
            "SELECT coalesce(jsonb_agg(jsonb_build_object('source', x.source, 'joins', x.n, 'stayed', x.stayed) ORDER BY x.n DESC), '[]') FROM (
                SELECT CASE WHEN f.source = '' THEN 'autre' ELSE f.source END AS source, count(*) n,
                       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM server_members sm WHERE sm.server_id = f.server_id AND sm.user_id = f.user_id)) stayed
                FROM member_flow f WHERE f.server_id = $1 AND f.kind = 'join' AND f.at > now() - interval '90 days'
                GROUP BY 1 ORDER BY n DESC LIMIT 10) x",
        )
        .bind(id)
        .fetch_one(&st.db)
        .await?;
        // Rétention : parmi les arrivées de chaque semaine (8 dernières), part encore membre et part ayant écrit.
        let retention: Value = sqlx::query_scalar(
            "SELECT coalesce(jsonb_agg(jsonb_build_object('week', x.week, 'joins', x.n, 'stayed', x.stayed, 'spoke', x.spoke) ORDER BY x.week), '[]') FROM (
                SELECT date_trunc('week', f.at AT TIME ZONE 'Europe/Paris')::date AS week, count(DISTINCT f.user_id) n,
                       count(DISTINCT f.user_id) FILTER (WHERE EXISTS (SELECT 1 FROM server_members sm WHERE sm.server_id = f.server_id AND sm.user_id = f.user_id)) stayed,
                       count(DISTINCT f.user_id) FILTER (WHERE EXISTS (SELECT 1 FROM messages m JOIN channels c ON c.id = m.channel_id
                                                                      WHERE c.server_id = f.server_id AND m.author_id = f.user_id AND m.created_at > f.at)) spoke
                FROM member_flow f WHERE f.server_id = $1 AND f.kind = 'join' AND f.at > now() - interval '8 weeks' GROUP BY 1) x",
        )
        .bind(id)
        .fetch_one(&st.db)
        .await?;
        out["advanced"] = json!({ "hours": hours, "sources": sources, "retention": retention });
    }
    Ok(Json(out))
}
