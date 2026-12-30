//! Candidatures : pour entrer sur un serveur (la personne attend dehors) ou pour obtenir un rôle.
//! L'équipe lit les réponses, puis accepte ou refuse avec un message.

use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    routing::{get, post, put},
    Json, Router,
};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{audit, broadcast_server, member_perms, perm, require_perm, top_role_position};
use crate::{
    auth::AuthUser,
    bots::ROLE_MENU_FORBIDDEN,
    error::{ApiResult, AppError},
    notifications::{event, notify},
    state::AppState,
    users::MINI_USER_SQL,
};

const MAX_FORMS: i64 = 10;
const MAX_QUESTIONS: usize = 10;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/applications", get(inbox))
        .route("/servers/{id}/application-forms", post(create_form))
        .route("/servers/{id}/application-forms/{fid}", put(update_form).delete(delete_form))
        .route("/application-forms/{fid}", get(view).post(apply))
        .route("/applications/{aid}/decide", post(decide))
}

#[derive(Deserialize, Serialize, Clone)]
struct Question {
    title: String,
    /// `long` (texte), `choice` (un choix) ou `yesno`.
    kind: String,
    #[serde(default)]
    required: bool,
    #[serde(default)]
    choices: Vec<String>,
}

#[derive(sqlx::FromRow)]
struct Form {
    id: i64,
    server_id: i64,
    title: String,
    purpose: String,
    role_id: Option<i64>,
    reviewer_role_id: Option<i64>,
    questions: Value,
    retry_days: i32,
    open: bool,
}

impl Form {
    fn questions(&self) -> Vec<Question> {
        serde_json::from_value(self.questions.clone()).unwrap_or_default()
    }
}

const FORM_COLS: &str = "id, server_id, title, purpose, role_id, reviewer_role_id, questions, retry_days, open";

async fn form(st: &AppState, fid: i64) -> ApiResult<Form> {
    sqlx::query_as(&format!("SELECT {FORM_COLS} FROM application_forms WHERE id = $1"))
        .bind(fid)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::not_found("Ce formulaire n'existe plus"))
}

/// Formulaires que cette personne traite : tous avec « Gérer le serveur », sinon ceux de ses rôles.
async fn reviewable(st: &AppState, server_id: i64, user_id: i64) -> ApiResult<Vec<i64>> {
    let Some(p) = member_perms(st, server_id, user_id).await? else { return Ok(vec![]) };
    Ok(sqlx::query_scalar(
        "SELECT f.id FROM application_forms f WHERE f.server_id = $1
           AND ($3 OR f.reviewer_role_id IN (SELECT role_id FROM member_roles WHERE server_id = $1 AND user_id = $2))",
    )
    .bind(server_id)
    .bind(user_id)
    .bind(p & perm::MANAGE_SERVER != 0)
    .fetch_all(&st.db)
    .await?)
}

/// Pour l'interface d'un membre : formulaires de rôle ouverts, et demandes à traiter s'il en a la charge.
pub async fn summary(st: &AppState, server_id: i64, user_id: i64) -> ApiResult<Value> {
    let forms: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'title', title) ORDER BY id), '[]') FROM application_forms
          WHERE server_id = $1 AND purpose = 'role' AND open AND role_id IS NOT NULL
            AND NOT role_id IN (SELECT role_id FROM member_roles WHERE server_id = $1 AND user_id = $2)",
    )
    .bind(server_id)
    .bind(user_id)
    .fetch_one(&st.db)
    .await?;
    let mine = reviewable(st, server_id, user_id).await?;
    let pending: i64 = if mine.is_empty() {
        0
    } else {
        sqlx::query_scalar("SELECT count(*) FROM applications WHERE form_id = ANY($1) AND status = 'pending' AND user_id <> $2").bind(&mine).bind(user_id).fetch_one(&st.db).await?
    };
    Ok(json!({"forms": forms, "review": !mine.is_empty(), "pending": pending}))
}

/// Prévient ceux qui traitent un formulaire que la liste a changé.
async fn refresh_reviewers(st: &AppState, f: &Form) {
    let ids: Vec<i64> = sqlx::query_scalar("SELECT user_id FROM server_members WHERE server_id = $1").bind(f.server_id).fetch_all(&st.db).await.unwrap_or_default();
    for id in ids.into_iter().filter(|i| st.hub.is_online(*i)) {
        if reviewable(st, f.server_id, id).await.is_ok_and(|l| l.contains(&f.id)) {
            if let Ok(s) = summary(st, f.server_id, id).await {
                st.hub.send_user(id, &event("APPLICATIONS_UPDATE", json!({"server_id": f.server_id, "applications": s})));
            }
        }
    }
}

// ------------------------------------------------------------------ Entrée

/// À appeler avant de faire entrer quelqu'un : refusé tant que le serveur demande une candidature.
pub async fn gate(st: &AppState, server_id: i64, user_id: i64) -> ApiResult<()> {
    let row: Option<(i64, bool, String)> = sqlx::query_as("SELECT f.id, f.open, s.name FROM application_forms f JOIN servers s ON s.id = f.server_id WHERE f.server_id = $1 AND f.purpose = 'join'")
        .bind(server_id)
        .fetch_optional(&st.db)
        .await?;
    let Some((fid, open, name)) = row else { return Ok(()) };
    if member_perms(st, server_id, user_id).await?.is_some() {
        return Ok(());
    }
    if !open {
        return Err(AppError::forbidden(format!("Les candidatures pour entrer sur « {name} » sont fermées pour le moment")));
    }
    Err(AppError::new(StatusCode::FORBIDDEN, "application_required", "Ce serveur demande une candidature").details(json!({"form_id": fid})))
}

#[derive(Deserialize)]
struct ViaQ {
    /// Invitation ou lien court : preuve d'accès à un serveur qui n'est pas public.
    via: Option<String>,
}

/// Cette personne peut-elle voir ce formulaire et y répondre ?
async fn check_access(st: &AppState, f: &Form, user_id: i64, via: Option<&str>) -> ApiResult<()> {
    let member = member_perms(st, f.server_id, user_id).await?;
    let banned: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM server_bans WHERE server_id = $1 AND user_id = $2)").bind(f.server_id).bind(user_id).fetch_one(&st.db).await?;
    if f.purpose == "role" {
        return if member.is_some() { Ok(()) } else { Err(AppError::not_found("Ce formulaire n'existe plus")) };
    }
    if member.is_some() {
        return Err(AppError::conflict("Vous êtes déjà membre de ce serveur"));
    }
    if banned {
        return Err(AppError::forbidden("Vous êtes banni de ce serveur"));
    }
    // Une demande déjà envoyée reste consultable, même si l'invitation a expiré depuis.
    let known: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM applications WHERE form_id = $1 AND user_id = $2)").bind(f.id).bind(user_id).fetch_one(&st.db).await?;
    if known || super::pages::open_to_all(st, f.server_id).await? {
        return Ok(());
    }
    if let Some(code) = via.filter(|c| c.len() <= 32) {
        let ok: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM invites WHERE code = $1 AND server_id = $2 AND (expires_at IS NULL OR expires_at > now()) AND (max_uses IS NULL OR uses < max_uses))",
        )
        .bind(code)
        .bind(f.server_id)
        .fetch_one(&st.db)
        .await?;
        if ok || crate::community::vanity_server(st, code).await? == Some(f.server_id) {
            return Ok(());
        }
    }
    Err(AppError::not_found("Ce formulaire n'existe plus"))
}

/// Dernière demande de cette personne : en attente, ou refusée il y a trop peu de temps.
async fn standing(st: &AppState, f: &Form, user_id: i64) -> ApiResult<(&'static str, Option<DateTime<Utc>>)> {
    let last: Option<(String, Option<DateTime<Utc>>)> =
        sqlx::query_as("SELECT status, decided_at FROM applications WHERE form_id = $1 AND user_id = $2 ORDER BY id DESC LIMIT 1").bind(f.id).bind(user_id).fetch_optional(&st.db).await?;
    Ok(match last {
        Some((s, _)) if s == "pending" => ("pending", None),
        Some((s, Some(at))) if s == "refused" => {
            let until = at + Duration::days(f.retry_days as i64);
            if until > Utc::now() {
                ("refused", Some(until))
            } else {
                ("", None)
            }
        }
        _ => ("", None),
    })
}

async fn view(State(st): State<AppState>, u: AuthUser, Path(fid): Path<i64>, Query(q): Query<ViaQ>) -> ApiResult<Json<Value>> {
    let f = form(&st, fid).await?;
    check_access(&st, &f, u.id, q.via.as_deref()).await?;
    let server: Value = sqlx::query_scalar("SELECT jsonb_build_object('id', id, 'name', name, 'icon_url', icon_url, 'rules', coalesce(rules, '')) FROM servers WHERE id = $1").bind(f.server_id).fetch_one(&st.db).await?;
    let (state, until) = standing(&st, &f, u.id).await?;
    Ok(Json(json!({"id": f.id, "title": f.title, "purpose": f.purpose, "open": f.open, "questions": f.questions(), "server": server, "state": state, "until": until})))
}

#[derive(Deserialize)]
struct ApplyReq {
    answers: Vec<String>,
    via: Option<String>,
}

async fn apply(State(st): State<AppState>, u: AuthUser, Path(fid): Path<i64>, Json(r): Json<ApplyReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "application")?;
    super::refuse_bot(&st, u.id).await?;
    let f = form(&st, fid).await?;
    check_access(&st, &f, u.id, r.via.as_deref()).await?;
    if !f.open || (f.purpose == "role" && f.role_id.is_none()) {
        return Err(AppError::forbidden("Les candidatures sont fermées pour le moment"));
    }
    if f.purpose == "role" {
        super::require_perm(&st, f.server_id, u.id, 0).await?;
        crate::messaging::server_write_guard(&st, f.server_id, u.id).await?;
        let has: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM member_roles WHERE server_id = $1 AND user_id = $2 AND role_id = $3)")
            .bind(f.server_id)
            .bind(u.id)
            .bind(f.role_id)
            .fetch_one(&st.db)
            .await?;
        if has {
            return Err(AppError::conflict("Vous avez déjà ce rôle"));
        }
    }
    match standing(&st, &f, u.id).await? {
        ("pending", _) => return Err(AppError::conflict("Votre candidature est déjà envoyée")),
        ("refused", Some(until)) => {
            let local = until.with_timezone(&chrono_tz::Europe::Paris);
            return Err(AppError::forbidden(format!("Vous pourrez réessayer à partir du {}", local.format("%d/%m/%Y à %H:%M"))));
        }
        _ => {}
    }
    let questions = f.questions();
    if r.answers.len() != questions.len() {
        return Err(AppError::bad_request("Ce formulaire a changé : rouvrez-le et réessayez"));
    }
    let mut answers = Vec::new();
    for (q, a) in questions.iter().zip(&r.answers) {
        let a = a.trim();
        if a.is_empty() {
            if q.required {
                return Err(AppError::bad_request(format!("Répondez à « {} »", q.title)));
            }
        } else {
            let ok = match q.kind.as_str() {
                "long" => a.chars().count() <= 1500,
                "yesno" => a == "Oui" || a == "Non",
                _ => q.choices.iter().any(|c| c == a),
            };
            if !ok {
                return Err(AppError::bad_request(if q.kind == "long" { "Réponse : 1500 caractères maximum" } else { "Réponse invalide : rouvrez le formulaire" }));
            }
        }
        answers.push(json!({"q": q.title, "a": a}));
    }
    let done = sqlx::query("INSERT INTO applications (form_id, user_id, answers) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING").bind(f.id).bind(u.id).bind(json!(answers)).execute(&st.db).await?;
    if done.rows_affected() == 0 {
        return Err(AppError::conflict("Votre candidature est déjà envoyée"));
    }
    // Invitation à nombre limité : la candidature compte comme une utilisation.
    if f.purpose == "join" && !super::pages::open_to_all(&st, f.server_id).await? {
        sqlx::query("UPDATE invites SET uses = uses + 1 WHERE code = $1 AND server_id = $2").bind(&r.via).bind(f.server_id).execute(&st.db).await?;
    }
    refresh_reviewers(&st, &f).await;
    Ok(Json(json!({"state": "pending"})))
}

// ------------------------------------------------------------------ Équipe

async fn inbox(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let mine = reviewable(&st, id, u.id).await?;
    let manage = member_perms(&st, id, u.id).await?.unwrap_or(0) & perm::MANAGE_SERVER != 0;
    if mine.is_empty() && !manage {
        return Err(AppError::forbidden("Permission insuffisante"));
    }
    let pending: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'form_id', f.id, 'form', f.title, 'purpose', f.purpose, 'role_id', f.role_id, 'answers', a.answers,
                'created_at', a.created_at, 'user', {MINI_USER_SQL}, 'account_at', u.created_at,
                'joined_at', (SELECT joined_at FROM server_members WHERE server_id = f.server_id AND user_id = u.id),
                'level', (SELECT level FROM member_xp WHERE server_id = f.server_id AND user_id = u.id),
                'cases', (SELECT count(*) FROM mod_cases WHERE server_id = f.server_id AND user_id = u.id)) ORDER BY a.id), '[]')
           FROM applications a JOIN application_forms f ON f.id = a.form_id JOIN users u ON u.id = a.user_id
          WHERE a.form_id = ANY($1) AND a.status = 'pending' AND a.user_id <> $2"
    ))
    .bind(&mine)
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    let forms: Value = if manage {
        sqlx::query_scalar("SELECT coalesce(jsonb_agg(to_jsonb(f) ORDER BY f.id), '[]') FROM application_forms f WHERE server_id = $1").bind(id).fetch_one(&st.db).await?
    } else {
        Value::Null
    };
    Ok(Json(json!({"pending": pending, "forms": forms})))
}

#[derive(Deserialize)]
struct FormReq {
    title: String,
    purpose: String,
    role_id: Option<i64>,
    reviewer_role_id: Option<i64>,
    questions: Vec<Question>,
    retry_days: i32,
    open: bool,
}

fn text(v: &str, max: usize, what: &str) -> ApiResult<String> {
    let t = v.trim();
    if t.is_empty() || t.chars().count() > max || t.chars().any(char::is_control) {
        return Err(AppError::bad_request(format!("{what} : 1 à {max} caractères")));
    }
    Ok(t.to_string())
}

fn clean_questions(list: &[Question]) -> ApiResult<Vec<Question>> {
    if list.is_empty() || list.len() > MAX_QUESTIONS {
        return Err(AppError::bad_request("Un formulaire a de 1 à 10 questions"));
    }
    list.iter()
        .map(|q| {
            let choices = match q.kind.as_str() {
                "long" | "yesno" => vec![],
                "choice" => {
                    let c = q.choices.iter().map(|c| text(c, 80, "Choix")).collect::<ApiResult<Vec<_>>>()?;
                    let unique: std::collections::BTreeSet<_> = c.iter().collect();
                    if !(2..=10).contains(&c.len()) || unique.len() != c.len() {
                        return Err(AppError::bad_request("Une question à choix a de 2 à 10 réponses différentes"));
                    }
                    c
                }
                _ => return Err(AppError::bad_request("Type de question invalide")),
            };
            Ok(Question { title: text(&q.title, 150, "Question")?, kind: q.kind.clone(), required: q.required, choices })
        })
        .collect()
}

/// Rôle donné et rôle de l'équipe : mêmes règles que l'attribution à la main, quand ils changent.
async fn check_form(st: &AppState, id: i64, user_id: i64, r: &FormReq, old: Option<&Form>) -> ApiResult<(String, Vec<Question>)> {
    let perms = require_perm(st, id, user_id, perm::MANAGE_SERVER).await?;
    if !matches!(r.purpose.as_str(), "join" | "role") {
        return Err(AppError::bad_request("But du formulaire invalide"));
    }
    if !(0..=90).contains(&r.retry_days) {
        return Err(AppError::bad_request("Attente après un refus : 0 à 90 jours"));
    }
    if r.purpose == "role" && r.role_id.is_none() {
        return Err(AppError::bad_request("Choisissez le rôle donné si la candidature est acceptée"));
    }
    let new: Vec<i64> = [(r.role_id.filter(|_| r.purpose == "role"), old.and_then(|o| o.role_id)), (r.reviewer_role_id, old.and_then(|o| o.reviewer_role_id))]
        .into_iter()
        .filter(|(a, b)| a != b)
        .filter_map(|(a, _)| a)
        .collect();
    if !new.is_empty() {
        if perms & perm::MANAGE_ROLES == 0 {
            return Err(AppError::forbidden("Il faut la permission Gérer les rôles pour choisir ces rôles"));
        }
        let top = top_role_position(st, id, user_id).await?;
        let bad: i64 = sqlx::query_scalar("SELECT count(*) FROM unnest($2::bigint[]) x WHERE NOT EXISTS(SELECT 1 FROM roles r WHERE r.id = x AND r.server_id = $1 AND NOT r.is_default AND r.position < $3)")
            .bind(id)
            .bind(&new)
            .bind(top)
            .fetch_one(&st.db)
            .await?;
        if bad > 0 {
            return Err(AppError::forbidden("Rôle invalide ou supérieur au vôtre"));
        }
    }
    Ok((text(&r.title, 60, "Nom du formulaire")?, clean_questions(&r.questions)?))
}

async fn create_form(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<FormReq>) -> ApiResult<Json<Value>> {
    let (title, questions) = check_form(&st, id, u.id, &r, None).await?;
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM application_forms WHERE server_id = $1").bind(id).fetch_one(&st.db).await?;
    if n >= MAX_FORMS {
        return Err(AppError::bad_request("10 formulaires au plus par serveur"));
    }
    let fid: Option<i64> = sqlx::query_scalar(
        "INSERT INTO application_forms (server_id, title, purpose, role_id, reviewer_role_id, questions, retry_days, open)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id",
    )
    .bind(id)
    .bind(&title)
    .bind(&r.purpose)
    .bind(r.role_id.filter(|_| r.purpose == "role"))
    .bind(r.reviewer_role_id)
    .bind(json!(questions))
    .bind(r.retry_days)
    .bind(r.open)
    .fetch_optional(&st.db)
    .await?;
    let fid = fid.ok_or_else(|| AppError::conflict("Ce serveur a déjà un formulaire pour entrer"))?;
    audit(&st, id, u.id, "application_form", "server", Some(id), json!({"name": title, "purpose": r.purpose, "open": r.open})).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(json!({"id": fid})))
}

async fn update_form(State(st): State<AppState>, u: AuthUser, Path((id, fid)): Path<(i64, i64)>, Json(r): Json<FormReq>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let old = form(&st, fid).await?;
    if old.server_id != id {
        return Err(AppError::not_found("Ce formulaire n'existe plus"));
    }
    if old.purpose != r.purpose {
        return Err(AppError::bad_request("Le but d'un formulaire ne change pas : créez-en un autre"));
    }
    let (title, questions) = check_form(&st, id, u.id, &r, Some(&old)).await?;
    sqlx::query("UPDATE application_forms SET title = $2, role_id = $3, reviewer_role_id = $4, questions = $5, retry_days = $6, open = $7 WHERE id = $1")
        .bind(fid)
        .bind(&title)
        .bind(r.role_id.filter(|_| r.purpose == "role"))
        .bind(r.reviewer_role_id)
        .bind(json!(questions))
        .bind(r.retry_days)
        .bind(r.open)
        .execute(&st.db)
        .await?;
    audit(&st, id, u.id, "application_form", "server", Some(id), json!({"name": title, "purpose": r.purpose, "open": r.open})).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(json!({"id": fid})))
}

async fn delete_form(State(st): State<AppState>, u: AuthUser, Path((id, fid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let title: Option<String> = sqlx::query_scalar("DELETE FROM application_forms WHERE id = $1 AND server_id = $2 RETURNING title").bind(fid).bind(id).fetch_optional(&st.db).await?;
    let title = title.ok_or_else(|| AppError::not_found("Ce formulaire n'existe plus"))?;
    audit(&st, id, u.id, "application_form_delete", "server", Some(id), json!({"name": title})).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
struct DecideReq {
    accept: bool,
    #[serde(default)]
    message: String,
}

async fn decide(State(st): State<AppState>, u: AuthUser, Path(aid): Path<i64>, Json(r): Json<DecideReq>) -> ApiResult<Json<Value>> {
    let gone = || AppError::not_found("Cette candidature n'est plus en attente");
    let row: Option<(i64, i64)> = sqlx::query_as("SELECT form_id, user_id FROM applications WHERE id = $1 AND status = 'pending'").bind(aid).fetch_optional(&st.db).await?;
    let (fid, uid) = row.ok_or_else(gone)?;
    let f = form(&st, fid).await?;
    if !reviewable(&st, f.server_id, u.id).await?.contains(&fid) {
        return Err(gone());
    }
    if uid == u.id {
        return Err(AppError::forbidden("Quelqu'un d'autre doit traiter votre candidature"));
    }
    let message = r.message.trim();
    if message.chars().count() > 500 {
        return Err(AppError::bad_request("Message : 500 caractères maximum"));
    }
    if r.accept && f.purpose == "role" {
        // Un rôle de modération n'est donné que par une personne qui pourrait le donner elle-même.
        let (rights, position): (i64, i32) = sqlx::query_as("SELECT permissions, position FROM roles WHERE id = $1 AND server_id = $2")
            .bind(f.role_id)
            .bind(f.server_id)
            .fetch_optional(&st.db)
            .await?
            .ok_or_else(|| AppError::bad_request("Le rôle de ce formulaire n'existe plus"))?;
        if rights & ROLE_MENU_FORBIDDEN != 0 {
            let p = member_perms(&st, f.server_id, u.id).await?.unwrap_or(0);
            if p & perm::MANAGE_ROLES == 0 || position >= top_role_position(&st, f.server_id, u.id).await? {
                return Err(AppError::forbidden("Ce rôle donne des permissions de modération : une personne qui peut le donner doit accepter"));
            }
        }
        if member_perms(&st, f.server_id, uid).await?.is_none() {
            return Err(AppError::bad_request("Cette personne n'est plus sur le serveur"));
        }
    }
    // Décision prise une seule fois, même si deux personnes répondent en même temps.
    let done = sqlx::query("UPDATE applications SET status = $2, decided_by = $3, decided_at = now() WHERE id = $1 AND status = 'pending'")
        .bind(aid)
        .bind(if r.accept { "accepted" } else { "refused" })
        .bind(u.id)
        .execute(&st.db)
        .await?;
    if done.rows_affected() == 0 {
        return Err(gone());
    }
    if r.accept {
        let res: ApiResult<()> = async {
            if f.purpose == "join" {
                if super::add_member(&st, f.server_id, uid).await? {
                    super::set_join_source(&st, f.server_id, uid, "candidature").await;
                    super::invite_stats::record(&st, f.server_id, uid, "public", "").await;
                }
                let payload = super::server_payload(&st, f.server_id, uid).await?;
                st.hub.send_user(uid, &event("SERVER_CREATE", payload));
            } else {
                sqlx::query("INSERT INTO member_roles (server_id, user_id, role_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING").bind(f.server_id).bind(uid).bind(f.role_id).execute(&st.db).await?;
                broadcast_server(&st, f.server_id, event("MEMBER_UPDATE", json!({"server_id": f.server_id, "user_id": uid}))).await;
            }
            Ok(())
        }
        .await;
        if let Err(e) = res {
            sqlx::query("UPDATE applications SET status = 'pending', decided_by = NULL, decided_at = NULL WHERE id = $1").bind(aid).execute(&st.db).await?;
            return Err(e);
        }
    }
    let server: String = sqlx::query_scalar("SELECT name FROM servers WHERE id = $1").bind(f.server_id).fetch_one(&st.db).await?;
    let mut text = match (r.accept, f.purpose == "join") {
        (true, true) => "Votre candidature est acceptée : le serveur vous est ouvert.".to_string(),
        (true, false) => format!("Votre candidature « {} » est acceptée : le rôle vous est donné.", f.title),
        (false, _) => format!("Votre candidature « {} » n'est pas retenue.", f.title),
    };
    if !message.is_empty() {
        text.push_str(&format!(" Message de l'équipe : {message}"));
    }
    let opens = r.accept || f.purpose == "role";
    notify(&st, uid, "server_notice", json!({"server_name": server, "server_id": opens.then_some(f.server_id), "text": text})).await;
    audit(&st, f.server_id, u.id, if r.accept { "application_accept" } else { "application_refuse" }, "user", Some(uid), json!({"name": f.title})).await;
    refresh_reviewers(&st, &f).await;
    Ok(Json(json!({"ok": true})))
}

/// Une fois par jour : candidatures traitées depuis plus de 90 jours effacées (réponses comprises).
pub async fn cleanup(st: &AppState) {
    let _ = sqlx::query("DELETE FROM applications WHERE decided_at < now() - interval '91 days'").execute(&st.db).await;
}
