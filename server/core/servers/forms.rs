//! Formulaires d'un serveur : plusieurs questions, des résultats en graphiques et un export.
//! Différents des candidatures, qui servent à entrer ou à obtenir un rôle.
//! Réponses anonymes : le serveur retient qui a répondu, mais jamais ce que cette personne a répondu.

use axum::{
    extract::{Path, State},
    http::header,
    response::{IntoResponse, Response},
    routing::{get, post, put},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::{audit, member_perms, perm, require_perm};
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    social::clean,
    state::AppState,
};

const MAX_FORMS: i64 = 50;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/forms", get(list).post(create))
        .route("/servers/{id}/forms/{fid}", put(update).delete(remove))
        .route("/servers/{id}/forms/{fid}/results", get(results))
        .route("/servers/{id}/forms/{fid}/export", get(export))
        .route("/servers/{id}/forms/{fid}/send", post(send))
        .route("/forms/{fid}", get(show).post(answer))
}

#[derive(Deserialize, Serialize, Clone)]
struct Question {
    title: String,
    /// `one` (un choix), `many` (plusieurs), `note` (1 à 5) ou `text`.
    kind: String,
    #[serde(default)]
    required: bool,
    #[serde(default)]
    choices: Vec<String>,
}

#[derive(Deserialize)]
struct FormReq {
    title: String,
    #[serde(default)]
    intro: String,
    questions: Vec<Question>,
    #[serde(default)]
    anonymous: bool,
    role_id: Option<i64>,
    closes_at: Option<DateTime<Utc>>,
    #[serde(default = "yes")]
    open: bool,
}
fn yes() -> bool {
    true
}

async fn checked(st: &AppState, id: i64, r: &mut FormReq) -> ApiResult<Value> {
    r.title = clean(&r.title, 80);
    r.intro = r.intro.trim().chars().take(600).collect();
    if r.title.is_empty() || r.questions.is_empty() || r.questions.len() > 30 {
        return Err(AppError::bad_request("Donnez un titre et de 1 à 30 questions"));
    }
    for q in &mut r.questions {
        q.title = clean(&q.title, 200);
        if q.title.is_empty() || !matches!(q.kind.as_str(), "one" | "many" | "note" | "text") {
            return Err(AppError::bad_request("Une question est vide"));
        }
        q.choices = if matches!(q.kind.as_str(), "one" | "many") { q.choices.iter().map(|c| clean(c, 100)).filter(|c| !c.is_empty()).collect() } else { vec![] };
        let n = q.choices.len();
        q.choices.dedup();
        if matches!(q.kind.as_str(), "one" | "many") && (!(2..=20).contains(&n) || q.choices.len() != n) {
            return Err(AppError::bad_request(format!("« {} » : de 2 à 20 choix différents", q.title)));
        }
    }
    if let Some(rid) = r.role_id {
        let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM roles WHERE id = $1 AND server_id = $2 AND NOT is_default)").bind(rid).bind(id).fetch_one(&st.db).await?;
        if !ok {
            return Err(AppError::bad_request("Rôle introuvable"));
        }
    }
    Ok(json!(r.questions))
}

const COLS: &str = "jsonb_build_object('id', f.id, 'server_id', f.server_id, 'title', f.title, 'intro', f.intro, 'questions', f.questions, 'anonymous', f.anonymous,
    'role_id', f.role_id, 'closes_at', f.closes_at, 'open', f.open AND (f.closes_at IS NULL OR f.closes_at > now()), 'created_at', f.created_at,
    'count', (SELECT count(*) FROM server_form_done d WHERE d.form_id = f.id))";

async fn list(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    Ok(Json(sqlx::query_scalar(&format!("SELECT coalesce(jsonb_agg({COLS} ORDER BY f.id DESC), '[]') FROM server_forms f WHERE f.server_id = $1")).bind(id).fetch_one(&st.db).await?))
}

async fn one(st: &AppState, id: i64, fid: i64) -> ApiResult<Value> {
    sqlx::query_scalar(&format!("SELECT {COLS} FROM server_forms f WHERE f.id = $1 AND f.server_id = $2")).bind(fid).bind(id).fetch_optional(&st.db).await?.ok_or_else(|| AppError::not_found("Ce formulaire n'existe plus"))
}

async fn create(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(mut r): Json<FormReq>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    st.actions.check(&st.db, u.id, "form_edit")?;
    let q = checked(&st, id, &mut r).await?;
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM server_forms WHERE server_id = $1").bind(id).fetch_one(&st.db).await?;
    if n >= MAX_FORMS {
        return Err(AppError::bad_request(format!("{MAX_FORMS} formulaires au maximum")));
    }
    let fid: i64 = sqlx::query_scalar("INSERT INTO server_forms (server_id, creator_id, title, intro, questions, anonymous, role_id, for_role, closes_at, open) VALUES ($1,$2,$3,$4,$5,$6,$7,$7 IS NOT NULL,$8,$9) RETURNING id")
        .bind(id)
        .bind(u.id)
        .bind(&r.title)
        .bind(&r.intro)
        .bind(&q)
        .bind(r.anonymous)
        .bind(r.role_id)
        .bind(r.closes_at)
        .bind(r.open)
        .fetch_one(&st.db)
        .await?;
    audit(&st, id, u.id, "form_create", "form", Some(fid), json!({"title": r.title})).await;
    Ok(Json(one(&st, id, fid).await?))
}

async fn update(State(st): State<AppState>, u: AuthUser, Path((id, fid)): Path<(i64, i64)>, Json(mut r): Json<FormReq>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    st.actions.check(&st.db, u.id, "form_edit")?;
    let q = checked(&st, id, &mut r).await?;
    let old = one(&st, id, fid).await?;
    // Après la première réponse, on ne change plus ce à quoi les gens ont répondu, ni la promesse d'anonymat.
    if old["count"].as_i64() > Some(0) && (old["questions"] != q || old["anonymous"] != r.anonymous) {
        return Err(AppError::bad_request("Des personnes ont déjà répondu : les questions et l'anonymat ne changent plus"));
    }
    sqlx::query("UPDATE server_forms SET title = $3, intro = $4, questions = $5, anonymous = $6, role_id = $7, for_role = $7 IS NOT NULL, closes_at = $8, open = $9 WHERE id = $1 AND server_id = $2")
        .bind(fid)
        .bind(id)
        .bind(&r.title)
        .bind(&r.intro)
        .bind(&q)
        .bind(r.anonymous)
        .bind(r.role_id)
        .bind(r.closes_at)
        .bind(r.open)
        .execute(&st.db)
        .await?;
    audit(&st, id, u.id, "form_update", "form", Some(fid), json!({"title": r.title})).await;
    Ok(Json(one(&st, id, fid).await?))
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path((id, fid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let title: Option<String> = sqlx::query_scalar("DELETE FROM server_forms WHERE id = $1 AND server_id = $2 RETURNING title").bind(fid).bind(id).fetch_optional(&st.db).await?;
    if let Some(t) = title {
        audit(&st, id, u.id, "form_delete", "form", Some(fid), json!({"title": t})).await;
    }
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
struct SendReq {
    channel_id: i64,
}

/// Publie la carte du formulaire dans un salon.
async fn send(State(st): State<AppState>, u: AuthUser, Path((id, fid)): Path<(i64, i64)>, Json(r): Json<SendReq>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    one(&st, id, fid).await?;
    let ctx = messaging::channel_ctx(&st, u.id, r.channel_id).await?;
    if ctx.server_id != Some(id) {
        return Err(AppError::bad_request("Choisissez un salon de ce serveur"));
    }
    st.actions.check(&st.db, u.id, "social_card")?;
    Ok(Json(crate::social::post_card(&st, &u, &ctx, "form", format!("[[form:{fid}]]")).await?))
}

/// Accès d'un membre : renvoie le serveur, et si la personne a déjà répondu.
async fn access(st: &AppState, uid: i64, fid: i64) -> ApiResult<(i64, bool, Option<String>)> {
    let row: Option<(i64, bool, Option<i64>, bool)> =
        sqlx::query_as("SELECT server_id, for_role, role_id, EXISTS(SELECT 1 FROM server_form_done WHERE form_id = $1 AND user_id = $2) FROM server_forms WHERE id = $1").bind(fid).bind(uid).fetch_optional(&st.db).await?;
    let gone = || AppError::not_found("Ce formulaire n'existe plus");
    let (sid, for_role, role, done) = row.ok_or_else(gone)?;
    if member_perms(st, sid, uid).await?.is_none() {
        return Err(gone());
    }
    let mut why = None;
    if for_role {
        // Rôle supprimé : le formulaire se ferme plutôt que de s'ouvrir à tout le monde.
        let has: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM member_roles WHERE server_id = $1 AND user_id = $2 AND role_id = $3)").bind(sid).bind(uid).bind(role).fetch_one(&st.db).await?;
        if !has {
            why = Some("Ce formulaire est réservé à un rôle que vous n'avez pas".to_string());
        }
    }
    Ok((sid, done, why))
}

async fn show(State(st): State<AppState>, u: AuthUser, Path(fid): Path<i64>) -> ApiResult<Json<Value>> {
    let (sid, done, why) = access(&st, u.id, fid).await?;
    let mut v = one(&st, sid, fid).await?;
    v["done"] = json!(done);
    if let Some(w) = why {
        v["locked"] = json!(w);
        v["questions"] = json!([]);
    }
    Ok(Json(v))
}

#[derive(Deserialize)]
struct Answers {
    answers: Vec<Value>,
}

/// Réponse nettoyée d'une question ; `null` si elle est laissée vide.
fn one_answer(q: &Question, a: &Value) -> ApiResult<Value> {
    let bad = || AppError::bad_request(format!("Réponse invalide : {}", q.title));
    let v = match q.kind.as_str() {
        "one" => match a.as_u64() {
            Some(i) if (i as usize) < q.choices.len() => json!(i),
            None if a.is_null() => Value::Null,
            _ => return Err(bad()),
        },
        "many" => {
            let mut l: Vec<u64> = a.as_array().into_iter().flatten().filter_map(Value::as_u64).collect();
            l.sort_unstable();
            l.dedup();
            if l.iter().any(|i| *i as usize >= q.choices.len()) {
                return Err(bad());
            }
            if l.is_empty() { Value::Null } else { json!(l) }
        }
        "note" => match a.as_u64() {
            Some(n @ 1..=5) => json!(n),
            None if a.is_null() => Value::Null,
            _ => return Err(bad()),
        },
        _ => {
            let s: String = a.as_str().unwrap_or("").trim().chars().take(2000).collect();
            if s.is_empty() { Value::Null } else { json!(s) }
        }
    };
    if q.required && v.is_null() {
        return Err(AppError::bad_request(format!("Répondez à : {}", q.title)));
    }
    Ok(v)
}

async fn answer(State(st): State<AppState>, u: AuthUser, Path(fid): Path<i64>, Json(r): Json<Answers>) -> ApiResult<Json<Value>> {
    let (sid, _, why) = access(&st, u.id, fid).await?;
    if let Some(w) = why {
        return Err(AppError::forbidden(w));
    }
    messaging::server_write_guard(&st, sid, u.id).await?;
    st.actions.check(&st.db, u.id, "form_answer")?;
    let mut tx = st.db.begin().await?;
    // Verrou : les questions ne changent pas pendant l'envoi.
    let (qs, anonymous, open): (Value, bool, bool) =
        sqlx::query_as("SELECT questions, anonymous, open AND (closes_at IS NULL OR closes_at > now()) FROM server_forms WHERE id = $1 FOR SHARE").bind(fid).fetch_one(&mut *tx).await?;
    if !open {
        return Err(AppError::bad_request("Ce formulaire est fermé"));
    }
    let qs: Vec<Question> = serde_json::from_value(qs).unwrap_or_default();
    if r.answers.len() != qs.len() {
        return Err(AppError::conflict("Le formulaire a changé, rouvrez-le"));
    }
    let answers = qs.iter().zip(&r.answers).map(|(q, a)| one_answer(q, a)).collect::<ApiResult<Vec<_>>>()?;
    let new = sqlx::query("INSERT INTO server_form_done (form_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING").bind(fid).bind(u.id).execute(&mut *tx).await?;
    if new.rows_affected() == 0 {
        return Err(AppError::conflict("Vous avez déjà répondu"));
    }
    sqlx::query("INSERT INTO server_form_answers (form_id, user_id, answers) VALUES ($1,$2,$3)").bind(fid).bind((!anonymous).then_some(u.id)).bind(json!(answers)).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok": true})))
}

async fn load(st: &AppState, id: i64, fid: i64) -> ApiResult<(Value, Vec<Question>, Vec<(Option<String>, Value)>)> {
    let form = one(st, id, fid).await?;
    let qs: Vec<Question> = serde_json::from_value(form["questions"].clone()).unwrap_or_default();
    // Ordre tiré de l'identifiant aléatoire : il ne dit pas qui a répondu en premier.
    let rows: Vec<(Option<String>, Value)> =
        sqlx::query_as("SELECT CASE WHEN a.user_id IS NOT NULL THEN coalesce(nullif(u.display_name, ''), u.username) END, a.answers FROM server_form_answers a LEFT JOIN users u ON u.id = a.user_id WHERE a.form_id = $1 ORDER BY a.id")
            .bind(fid)
            .fetch_all(&st.db)
            .await?;
    Ok((form, qs, rows))
}

async fn results(State(st): State<AppState>, u: AuthUser, Path((id, fid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let (form, qs, rows) = load(&st, id, fid).await?;
    let can: i64 = match form["role_id"].as_i64() {
        Some(r) => sqlx::query_scalar("SELECT count(*) FROM member_roles WHERE server_id = $1 AND role_id = $2").bind(id).bind(r).fetch_one(&st.db).await?,
        None => sqlx::query_scalar("SELECT count(*) FROM server_members m JOIN users u ON u.id = m.user_id WHERE m.server_id = $1 AND NOT u.is_bot").bind(id).fetch_one(&st.db).await?,
    };
    let items: Vec<Value> = qs
        .iter()
        .enumerate()
        .map(|(i, q)| {
            let given: Vec<(&Option<String>, &Value)> = rows.iter().map(|(n, a)| (n, &a[i])).filter(|(_, a)| !a.is_null()).collect();
            let mut o = Map::new();
            o.insert("title".into(), json!(q.title));
            o.insert("kind".into(), json!(q.kind));
            o.insert("answered".into(), json!(given.len()));
            match q.kind.as_str() {
                "text" => {
                    o.insert("texts".into(), json!(given.iter().map(|(n, a)| json!({"by": n, "text": a})).collect::<Vec<_>>()));
                }
                "note" => {
                    let mut c = [0i64; 5];
                    given.iter().filter_map(|(_, a)| a.as_u64()).for_each(|n| c[(n.clamp(1, 5) - 1) as usize] += 1);
                    let sum: i64 = c.iter().enumerate().map(|(i, n)| (i as i64 + 1) * n).sum();
                    o.insert("counts".into(), json!(c.iter().enumerate().map(|(i, n)| json!({"label": (i + 1).to_string(), "n": n})).collect::<Vec<_>>()));
                    o.insert("average".into(), if given.is_empty() { Value::Null } else { json!((sum as f64 / given.len() as f64 * 10.0).round() / 10.0) });
                }
                _ => {
                    let mut c = vec![0i64; q.choices.len()];
                    for (_, a) in &given {
                        for k in a.as_array().map(|l| l.iter().filter_map(Value::as_u64).collect::<Vec<_>>()).unwrap_or_else(|| a.as_u64().into_iter().collect()) {
                            if let Some(x) = c.get_mut(k as usize) {
                                *x += 1;
                            }
                        }
                    }
                    o.insert("counts".into(), json!(q.choices.iter().zip(&c).map(|(l, n)| json!({"label": l, "n": n})).collect::<Vec<_>>()));
                }
            }
            Value::Object(o)
        })
        .collect();
    Ok(Json(json!({"form": form, "total": rows.len(), "can_answer": can, "items": items})))
}

/// Case d'un tableau : guillemets doublés, et une apostrophe devant ce qu'un tableur prendrait pour une formule.
fn cell(s: &str) -> String {
    let s = if s.starts_with(['=', '+', '-', '@', '\t', '\r']) { format!("'{s}") } else { s.to_string() };
    format!("\"{}\"", s.replace('"', "\"\""))
}

async fn export(State(st): State<AppState>, u: AuthUser, Path((id, fid)): Path<(i64, i64)>) -> ApiResult<Response> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    st.actions.check(&st.db, u.id, "backup")?;
    let (form, qs, rows) = load(&st, id, fid).await?;
    let named = form["anonymous"] == false;
    let mut out = String::from("\u{feff}");
    let mut head: Vec<String> = qs.iter().map(|q| cell(&q.title)).collect();
    if named {
        head.insert(0, cell("Personne"));
    }
    out.push_str(&head.join(";"));
    out.push_str("\r\n");
    for (name, a) in &rows {
        let mut line: Vec<String> = qs
            .iter()
            .enumerate()
            .map(|(i, q)| {
                let pick = |v: &Value| v.as_u64().and_then(|k| q.choices.get(k as usize)).cloned().unwrap_or_default();
                cell(&match &a[i] {
                    Value::Null => String::new(),
                    Value::String(s) => s.clone(),
                    Value::Array(l) => l.iter().map(pick).collect::<Vec<_>>().join(", "),
                    v if q.kind == "one" => pick(v),
                    v => v.to_string(),
                })
            })
            .collect();
        if named {
            line.insert(0, cell(name.as_deref().unwrap_or("")));
        }
        out.push_str(&line.join(";"));
        out.push_str("\r\n");
    }
    audit(&st, id, u.id, "form_export", "form", Some(fid), json!({"title": form["title"], "count": rows.len()})).await;
    Ok(([(header::CONTENT_TYPE, "text/csv; charset=utf-8"), (header::CACHE_CONTROL, "no-store"), (header::CONTENT_DISPOSITION, "attachment; filename=\"formulaire.csv\"")], out).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_sans_formule() {
        assert_eq!(cell("=HYPERLINK(\"x\")"), "\"'=HYPERLINK(\"\"x\"\")\"");
        assert_eq!(cell("bonjour"), "\"bonjour\"");
    }

    #[test]
    fn reponses_verifiees() {
        let q = |kind: &str, required| Question { title: "Q".into(), kind: kind.into(), required, choices: vec!["a".into(), "b".into()] };
        assert!(one_answer(&q("one", false), &json!(2)).is_err());
        assert!(one_answer(&q("note", false), &json!(6)).is_err());
        assert!(one_answer(&q("text", true), &json!("  ")).is_err());
        assert_eq!(one_answer(&q("many", true), &json!([1, 0, 1])).ok(), Some(json!([0, 1])));
    }
}
