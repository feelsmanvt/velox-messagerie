//! « Aller à une date » : jours qui ont des messages, et premier message à partir d'un instant.
//! Les limites des jours sont calculées par l'appareil (fuseau horaire et changements d'heure).

use axum::{
    extract::{Path, Query, State},
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use super::channel_ctx;
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/channels/{id}/days", get(days)).route("/channels/{id}/at", get(at))
}

/// Groupe privé : les messages des personnes bloquées ne comptent pas, comme dans la liste.
const NOT_BLOCKED: &str = "($3 IS FALSE OR NOT EXISTS (SELECT 1 FROM relationships r WHERE r.user_id = $1 AND r.other_id = m.author_id AND r.status = 'blocked'))";

#[derive(Deserialize)]
struct DaysQ {
    /// Débuts de jour en secondes, dans l'ordre, séparés par des virgules ; le dernier ferme la période.
    starts: String,
}

fn parse_starts(s: &str) -> Option<Vec<i64>> {
    let v: Vec<i64> = s.split(',').map(|x| x.parse().ok().filter(|n| (0..=253_402_300_799i64).contains(n))).collect::<Option<_>>()?;
    ((2..=33).contains(&v.len()) && v.windows(2).all(|w| w[0] < w[1])).then_some(v)
}

/// Numéros (à partir de 0) des jours demandés qui ont au moins un message.
async fn days(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Query(q): Query<DaysQ>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    let v = parse_starts(&q.starts).ok_or_else(|| AppError::bad_request("Période invalide"))?;
    let list: Vec<i64> = sqlx::query_scalar(&format!(
        "SELECT t.o - 1 FROM unnest($4::bigint[], $5::bigint[]) WITH ORDINALITY t(a, b, o)
         WHERE EXISTS (SELECT 1 FROM messages m WHERE m.channel_id = $2 AND m.created_at >= to_timestamp(t.a) AND m.created_at < to_timestamp(t.b) AND {NOT_BLOCKED}) ORDER BY t.o"
    ))
    .bind(u.id)
    .bind(id)
    .bind(ctx.root_kind == "group")
    .bind(&v[..v.len() - 1])
    .bind(&v[1..])
    .fetch_all(&st.db)
    .await?;
    Ok(Json(json!(list)))
}

#[derive(Deserialize)]
struct AtQ {
    ts: i64,
}

async fn at(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Query(q): Query<AtQ>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    if !(0..=253_402_300_799).contains(&q.ts) {
        return Err(AppError::bad_request("Date invalide"));
    }
    let row: Option<(i64, chrono::DateTime<chrono::Utc>)> = sqlx::query_as(&format!(
        "SELECT m.id, m.created_at FROM messages m WHERE m.channel_id = $2 AND m.created_at >= to_timestamp($4::bigint) AND {NOT_BLOCKED} ORDER BY m.created_at, m.id LIMIT 1"
    ))
    .bind(u.id)
    .bind(id)
    .bind(ctx.root_kind == "group")
    .bind(q.ts)
    .fetch_optional(&st.db)
    .await?;
    Ok(Json(row.map(|(id, at)| json!({"id": id, "created_at": at})).unwrap_or(Value::Null)))
}

#[cfg(test)]
mod tests {
    #[test]
    fn debuts_de_jour() {
        assert_eq!(super::parse_starts("10,20,30"), Some(vec![10, 20, 30]));
        for bad in ["", "10", "20,10", "10,10", "a,b", "-5,10", "1,99999999999999"] {
            assert!(super::parse_starts(bad).is_none(), "{bad}");
        }
        let long: Vec<String> = (0..40).map(|n| n.to_string()).collect();
        assert!(super::parse_starts(&long.join(",")).is_none());
    }
}
