//! Recherche globale : dans tous les serveurs et conversations à la fois, avec filtres
//! `de:pseudo`, `dans:salon`, `avant:AAAA-MM-JJ`, `après:AAAA-MM-JJ`, `a:fichier|lien|image`.
//! Les messages chiffrés de bout en bout ne sont pas lisibles par le serveur : ils ne ressortent pas.

use std::collections::HashMap;

use axum::{
    extract::{Query, State},
    routing::get,
    Json, Router,
};
use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    state::AppState,
    users::MINI_USER_SQL,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/search", get(search))
}

#[derive(Deserialize)]
struct SearchQ {
    q: String,
    /// Restreindre à un serveur (facultatif).
    server_id: Option<i64>,
}

struct Filters {
    text: String,
    from: Option<String>,
    in_channel: Option<String>,
    before: Option<NaiveDate>,
    after: Option<NaiveDate>,
    has: Option<String>,
}

fn parse(q: &str) -> Filters {
    let mut f = Filters { text: String::new(), from: None, in_channel: None, before: None, after: None, has: None };
    let mut words = Vec::new();
    for w in q.split_whitespace() {
        let lower = w.to_lowercase();
        let (key, val) = match lower.split_once(':') {
            Some((k, v)) if !v.is_empty() => (k.to_string(), w[k.len() + 1..].to_string()),
            _ => {
                words.push(w.to_string());
                continue;
            }
        };
        let val = val.trim_start_matches(['@', '#']).to_string();
        match key.as_str() {
            "de" | "from" | "par" => f.from = Some(val.to_lowercase()),
            "dans" | "in" => f.in_channel = Some(val.to_lowercase()),
            "avant" | "before" => f.before = NaiveDate::parse_from_str(&val, "%Y-%m-%d").ok().or_else(|| NaiveDate::parse_from_str(&val, "%d/%m/%Y").ok()),
            "après" | "apres" | "after" => f.after = NaiveDate::parse_from_str(&val, "%Y-%m-%d").ok().or_else(|| NaiveDate::parse_from_str(&val, "%d/%m/%Y").ok()),
            "a" | "has" | "avec" => f.has = Some(val.to_lowercase()),
            _ => words.push(w.to_string()),
        }
    }
    f.text = words.join(" ");
    f
}

async fn search(State(st): State<AppState>, u: AuthUser, Query(q): Query<SearchQ>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "global_search")?;
    let f = parse(q.q.trim());
    if f.text.chars().count() < 2 && f.from.is_none() && f.has.is_none() {
        return Err(AppError::bad_request("Tapez au moins 2 caractères ou un filtre (de:, dans:, avant:, après:, a:)"));
    }
    let has = match f.has.as_deref() {
        Some("fichier" | "file" | "piece" | "pièce") => Some("file"),
        Some("image" | "photo" | "img") => Some("image"),
        Some("lien" | "link" | "url") => Some("link"),
        Some("video" | "vidéo") => Some("video"),
        _ => None,
    };
    // Candidats : salons des serveurs du membre (et leurs fils) + conversations privées.
    let sql = format!(
        "WITH chans AS (
            SELECT c.id FROM channels c JOIN server_members sm ON sm.server_id = c.server_id AND sm.user_id = $1
             WHERE c.kind NOT IN ('voice','category','stage') AND ($2::bigint IS NULL OR c.server_id = $2)
            UNION
            SELECT cm.channel_id FROM channel_members cm WHERE cm.user_id = $1 AND $2::bigint IS NULL
            UNION
            SELECT t.id FROM channels t JOIN channel_members cm ON cm.channel_id = t.parent_channel_id AND cm.user_id = $1 WHERE $2::bigint IS NULL
         )
         SELECT m.id, m.channel_id FROM messages m
         JOIN chans ON chans.id = m.channel_id
         JOIN channels c ON c.id = m.channel_id
         LEFT JOIN channels p ON p.id = c.parent_channel_id
         LEFT JOIN users a ON a.id = m.author_id
         WHERE NOT m.encrypted AND m.kind <> 'system'
           AND ($3 = '' OR m.content ILIKE '%' || $3 || '%')
           AND ($4::text IS NULL OR lower(a.username) = $4 OR lower(a.display_name) = $4)
           AND ($5::text IS NULL OR lower(c.name) = $5 OR lower(p.name) = $5 OR c.id::text = $5)
           AND ($6::date IS NULL OR m.created_at < $6)
           AND ($7::date IS NULL OR m.created_at >= $7 + 1)
           AND ($8::text IS NULL
                OR ($8 = 'file' AND EXISTS (SELECT 1 FROM jsonb_array_elements(m.attachments) x WHERE x->>'deleted' IS NULL))
                OR ($8 = 'image' AND EXISTS (SELECT 1 FROM jsonb_array_elements(m.attachments) x WHERE x->>'mime' LIKE 'image/%' AND x->>'deleted' IS NULL))
                OR ($8 = 'video' AND EXISTS (SELECT 1 FROM jsonb_array_elements(m.attachments) x WHERE x->>'mime' LIKE 'video/%' AND x->>'deleted' IS NULL))
                OR ($8 = 'link' AND m.content ~* 'https?://'))
         ORDER BY m.id DESC LIMIT 300"
    );
    let text = f.text.replace('%', "\\%").replace('_', "\\_");
    let rows: Vec<(i64, i64)> = sqlx::query_as(&sql)
        .bind(u.id)
        .bind(q.server_id)
        .bind(&text)
        .bind(&f.from)
        .bind(&f.in_channel)
        .bind(f.before)
        .bind(f.after)
        .bind(has)
        .fetch_all(&st.db)
        .await?;
    // Accès vérifié salon par salon (dérogations, tickets, salons réservés).
    let mut allowed: HashMap<i64, Option<Value>> = HashMap::new();
    let mut ids = Vec::new();
    for (mid, cid) in rows {
        if !allowed.contains_key(&cid) {
            let ok = messaging::channel_ctx(&st, u.id, cid).await.ok();
            let info = match ok {
                Some(ctx) => Some(
                    sqlx::query_scalar::<_, Value>(
                        "SELECT jsonb_build_object('id', c.id, 'name', c.name, 'kind', c.kind, 'server_id', c.server_id,
                            'parent_name', p.name, 'server_name', s.name, 'server_icon', s.icon_url)
                         FROM channels c LEFT JOIN channels p ON p.id = c.parent_channel_id LEFT JOIN servers s ON s.id = c.server_id WHERE c.id = $1",
                    )
                    .bind(ctx.id)
                    .fetch_one(&st.db)
                    .await?,
                ),
                None => None,
            };
            allowed.insert(cid, info);
        }
        if allowed.get(&cid).is_some_and(|i| i.is_some()) {
            ids.push(mid);
            if ids.len() >= 50 {
                break;
            }
        }
    }
    let msgs: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'channel_id', m.channel_id, 'content', left(m.content, 400),
            'attachments', m.attachments, 'created_at', m.created_at, 'author', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = m.author_id))
            ORDER BY m.id DESC), '[]')
         FROM messages m WHERE m.id = ANY($1)"
    ))
    .bind(&ids)
    .fetch_one(&st.db)
    .await?;
    let channels: serde_json::Map<String, Value> = allowed.into_iter().filter_map(|(k, v)| v.map(|v| (k.to_string(), v))).collect();
    Ok(Json(json!({ "messages": msgs, "channels": channels, "text": f.text })))
}
