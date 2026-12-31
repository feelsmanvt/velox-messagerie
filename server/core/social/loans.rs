//! Prêts : qui a emprunté quoi, avec un rappel la veille du retour. La personne qui prête crée la ligne ;
//! celle qui emprunte la voit et peut la retirer de sa liste.

use axum::{
    extract::{Path, State},
    routing::{get, post, put},
    Json, Router,
};
use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    notifications::{event, notify},
    state::AppState,
    users::MINI_USER_SQL,
};

const MAX_LOANS: i64 = 200;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/me/loans", get(list).post(create))
        .route("/me/loans/{id}", put(update).delete(remove))
        .route("/me/loans/{id}/returned", post(returned))
        .route("/me/loans/{id}/remind", post(remind))
}

async fn list(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'mine', l.owner_id = $1, 'item', l.item, 'name', l.name, 'lent_on', l.lent_on, 'due_on', l.due_on, 'returned_at', l.returned_at,
            'pinged', coalesce(l.pinged_at > now() - interval '20 hours', false),
            'user', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = CASE WHEN l.owner_id = $1 THEN l.borrower_id ELSE l.owner_id END)) ORDER BY l.returned_at DESC NULLS FIRST, l.due_on NULLS LAST, l.id DESC), '[]')
         FROM (SELECT * FROM loans WHERE owner_id = $1 OR borrower_id = $1 ORDER BY returned_at DESC NULLS FIRST LIMIT 400) l"
    ))
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct Loan {
    item: String,
    user_id: Option<i64>,
    #[serde(default)]
    name: String,
    lent_on: NaiveDate,
    due_on: Option<NaiveDate>,
}

impl Loan {
    fn check(&mut self) -> ApiResult<()> {
        self.item = super::clean(&self.item, 80);
        self.name = super::clean(&self.name, 60);
        let today = chrono::Utc::now().date_naive();
        let far = chrono::Duration::days(3660);
        if self.item.is_empty() || (self.user_id.is_none() && self.name.is_empty()) {
            return Err(AppError::bad_request("Écrivez ce qui est prêté et à qui"));
        }
        if self.lent_on > today + chrono::Duration::days(1) || self.lent_on < today - far || self.due_on.is_some_and(|d| d < self.lent_on || d > today + far) {
            return Err(AppError::bad_request("Le retour est prévu après le prêt"));
        }
        Ok(())
    }
}

fn changed(st: &AppState, ids: [Option<i64>; 2]) {
    let ids: Vec<i64> = ids.into_iter().flatten().collect();
    st.hub.send_users(&ids, &event("LOANS_UPDATE", json!({})));
}

async fn create(State(st): State<AppState>, u: AuthUser, Json(mut r): Json<Loan>) -> ApiResult<Json<Value>> {
    r.check()?;
    st.actions.check(&st.db, u.id, "loan_edit")?;
    if let Some(b) = r.user_id {
        let friend: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM relationships WHERE user_id = $1 AND other_id = $2 AND status = 'friend')").bind(u.id).bind(b).fetch_one(&st.db).await?;
        if !friend || b == u.id {
            return Err(AppError::forbidden("Choisissez une personne de votre liste d'amis, ou écrivez son nom"));
        }
    }
    let id: Option<i64> = sqlx::query_scalar("INSERT INTO loans (owner_id, borrower_id, name, item, lent_on, due_on) SELECT $1,$2,$3,$4,$5,$6 WHERE (SELECT count(*) FROM loans WHERE owner_id = $1) < $7 RETURNING id")
        .bind(u.id)
        .bind(r.user_id)
        .bind(if r.user_id.is_some() { "" } else { &r.name })
        .bind(&r.item)
        .bind(r.lent_on)
        .bind(r.due_on)
        .bind(MAX_LOANS)
        .fetch_optional(&st.db)
        .await?;
    if id.is_none() {
        return Err(AppError::bad_request("200 prêts au maximum : supprimez ceux qui sont rendus"));
    }
    changed(&st, [Some(u.id), r.user_id]);
    if let Some(b) = r.user_id {
        tell(&st, b, u.id, "new", &r.item, r.due_on).await;
    }
    list(State(st), u).await
}

async fn tell(st: &AppState, to: i64, from: i64, what: &str, item: &str, due: Option<NaiveDate>) {
    let who: String = sqlx::query_scalar("SELECT coalesce(nullif(display_name, ''), username) FROM users WHERE id = $1").bind(from).fetch_one(&st.db).await.unwrap_or_default();
    notify(st, to, "loan", json!({"from": from, "username": who, "what": what, "item": item, "due_on": due})).await;
}

/// (propriétaire, emprunteur, objet, retour prévu, rendu)
type Row = (i64, Option<i64>, String, Option<NaiveDate>, bool);
async fn load(st: &AppState, uid: i64, id: i64, owner_only: bool) -> ApiResult<Row> {
    let r: Option<Row> = sqlx::query_as("SELECT owner_id, borrower_id, item, due_on, returned_at IS NOT NULL FROM loans WHERE id = $1").bind(id).fetch_optional(&st.db).await?;
    r.filter(|r| r.0 == uid || (!owner_only && r.1 == Some(uid))).ok_or_else(|| AppError::not_found("Prêt introuvable"))
}

async fn update(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(mut r): Json<Loan>) -> ApiResult<Json<Value>> {
    let l = load(&st, u.id, id, true).await?;
    // La personne ne change pas : un prêt déjà annoncé ne passe pas à quelqu'un d'autre.
    r.user_id = l.1;
    r.check()?;
    st.actions.check(&st.db, u.id, "loan_edit")?;
    sqlx::query("UPDATE loans SET item = $2, lent_on = $3, reminded = reminded AND due_on IS NOT DISTINCT FROM $4, due_on = $4, name = CASE WHEN borrower_id IS NULL THEN $5 ELSE name END WHERE id = $1")
        .bind(id)
        .bind(&r.item)
        .bind(r.lent_on)
        .bind(r.due_on)
        .bind(&r.name)
        .execute(&st.db)
        .await?;
    changed(&st, [Some(u.id), l.1]);
    list(State(st), u).await
}

/// « Rendu » : seule la personne qui prête le confirme.
async fn returned(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let l = load(&st, u.id, id, true).await?;
    sqlx::query("UPDATE loans SET returned_at = CASE WHEN returned_at IS NULL THEN now() END WHERE id = $1").bind(id).execute(&st.db).await?;
    changed(&st, [Some(u.id), l.1]);
    list(State(st), u).await
}

async fn remind(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let l = load(&st, u.id, id, true).await?;
    let Some(b) = l.1.filter(|_| !l.4) else { return Err(AppError::bad_request("Il n'y a personne à prévenir pour ce prêt")) };
    if crate::users::is_blocked(&st, u.id, b).await? {
        return Err(AppError::forbidden("Vous ne pouvez pas écrire à cette personne"));
    }
    let ok = sqlx::query("UPDATE loans SET pinged_at = now() WHERE id = $1 AND (pinged_at IS NULL OR pinged_at < now() - interval '20 hours')").bind(id).execute(&st.db).await?.rows_affected() > 0;
    if !ok {
        return Err(AppError::conflict("Un rappel a déjà été envoyé aujourd'hui"));
    }
    tell(&st, b, u.id, "ping", &l.2, l.3).await;
    changed(&st, [Some(u.id), None]);
    list(State(st), u).await
}

/// La personne qui prête supprime la ligne ; celle qui emprunte la retire de sa liste, et son nom reste.
async fn remove(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let l = load(&st, u.id, id, false).await?;
    if l.0 == u.id {
        sqlx::query("DELETE FROM loans WHERE id = $1").bind(id).execute(&st.db).await?;
    } else {
        sqlx::query("UPDATE loans l SET borrower_id = NULL, name = coalesce(nullif(u.display_name, ''), u.username) FROM users u WHERE l.id = $1 AND u.id = $2").bind(id).bind(u.id).execute(&st.db).await?;
    }
    changed(&st, [Some(l.0), l.1]);
    list(State(st), u).await
}

/// Rappel la veille du retour, aux deux personnes.
pub async fn tick(st: &AppState) {
    let rows: Vec<(i64, Option<i64>, String, Option<NaiveDate>)> = sqlx::query_as(
        "UPDATE loans l SET reminded = TRUE FROM users u WHERE u.id = l.owner_id AND l.returned_at IS NULL AND NOT l.reminded AND l.due_on IS NOT NULL
           AND velox_local_now(u.timezone) >= l.due_on - interval '14 hours' RETURNING l.owner_id, l.borrower_id, l.item, l.due_on",
    )
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    for (owner, borrower, item, due) in rows {
        tell(st, owner, borrower.unwrap_or(owner), "due_mine", &item, due).await;
        if let Some(b) = borrower {
            tell(st, b, owner, "due", &item, due).await;
        }
    }
}
