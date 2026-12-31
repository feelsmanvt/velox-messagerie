//! Capsules temporelles : un message ou une photo qui ne s'ouvre qu'à la date choisie (1 heure à 5 ans).
//!
//! Dans un salon, le contenu reste dans la table `capsules` et n'est donné à personne avant la date.
//! Dans une conversation chiffrée, l'appareil chiffre le contenu avec une clé coupée en deux : une moitié
//! dans l'enveloppe des participants, l'autre ici. Ni le serveur ni les participants ne peuvent l'ouvrir seuls.

use base64::Engine;
use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use super::{audience_of, load_message, post_system_message, ChannelCtx};
use crate::{
    error::{ApiResult, AppError},
    notifications::event,
    state::AppState,
};

#[derive(Deserialize)]
pub struct Capsule {
    pub open_at: DateTime<Utc>,
    #[serde(default = "yes")]
    pub notify: bool,
    /// Conversation chiffrée : moitié de la clé, rendue à l'ouverture.
    pub key: Option<String>,
}
fn yes() -> bool {
    true
}

/// Capsules fermées par compte, au maximum.
const MAX_CLOSED: i64 = 50;

pub(super) async fn check(st: &AppState, user_id: i64, ctx: &ChannelCtx, c: &Capsule) -> ApiResult<()> {
    let now = Utc::now();
    if c.open_at < now + Duration::minutes(59) || c.open_at > now + Duration::days(5 * 366) {
        return Err(AppError::bad_request("Une capsule s'ouvre entre 1 heure et 5 ans plus tard"));
    }
    let key_ok = c.key.as_deref().is_some_and(|k| base64::engine::general_purpose::STANDARD.decode(k).is_ok_and(|b| b.len() == 32));
    if ctx.e2ee != c.key.is_some() || (ctx.e2ee && !key_ok) {
        return Err(AppError::bad_request("Capsule invalide"));
    }
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM capsules WHERE author_id = $1 AND opened_at IS NULL").bind(user_id).fetch_one(&st.db).await?;
    if n >= MAX_CLOSED {
        return Err(AppError::bad_request(format!("{MAX_CLOSED} capsules fermées au maximum")));
    }
    Ok(())
}

pub(super) async fn attach(st: &AppState, mid: i64, author: i64, c: &Capsule, content: &str, files: &[Value]) -> ApiResult<()> {
    sqlx::query("INSERT INTO capsules (message_id, author_id, open_at, notify, content, key_half, attachments) VALUES ($1,$2,$3,$4,$5,$6,$7)")
        .bind(mid)
        .bind(author)
        .bind(c.open_at)
        .bind(c.notify)
        .bind(content)
        .bind(&c.key)
        .bind(json!(files))
        .execute(&st.db)
        .await?;
    Ok(())
}

/// Tâche de fond : ouvre les capsules arrivées à leur date.
pub async fn open_due(st: &AppState) {
    // Le message et la capsule changent ensemble : une capsule ne peut pas s'ouvrir vide.
    let rows: Vec<(i64, i64, bool)> = sqlx::query_as(
        "WITH due AS (UPDATE capsules SET opened_at = now() WHERE message_id IN (SELECT message_id FROM capsules WHERE opened_at IS NULL AND open_at <= now() ORDER BY open_at LIMIT 50)
                      RETURNING message_id, content, attachments, notify)
         UPDATE messages m SET content = CASE WHEN m.encrypted THEN m.content ELSE d.content END, attachments = d.attachments
         FROM due d WHERE m.id = d.message_id RETURNING m.id, m.channel_id, d.notify",
    )
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    for (mid, cid, notify) in rows {
        let (Ok(m), Ok((_, ids))) = (load_message(st, 0, mid).await, audience_of(st, cid).await) else { continue };
        let patch = json!({"id": mid, "channel_id": cid, "content": m["content"], "encrypted": m["encrypted"], "attachments": m["attachments"], "capsule": m["capsule"]});
        st.hub.send_users(&ids, &event("MESSAGE_UPDATE", patch));
        if notify {
            let _ = post_system_message(st, cid, &format!("[[capsule-open:{mid}]]"), vec![]).await;
        }
    }
}
