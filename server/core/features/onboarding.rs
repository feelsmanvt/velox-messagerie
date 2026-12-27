//! Accueil guidé d'un serveur : jusqu'à 5 questions posées aux nouveaux membres. Chaque réponse donne
//! des rôles ou ouvre des salons. Au choix du serveur, on peut passer l'accueil ou il est obligatoire
//! (aucun salon visible avant d'avoir répondu : contrôlé par `channel_perms` et `member_perms`).

use std::collections::{BTreeMap, BTreeSet};

use axum::{
    extract::{Path, State},
    routing::{get, post, put},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    bots::ROLE_MENU_FORBIDDEN,
    error::{ApiResult, AppError},
    notifications::event,
    security::crypto,
    servers::{self, perm},
    state::AppState,
};

const MAX_QUESTIONS: usize = 5;
const MAX_ANSWERS: usize = 10;
const MAX_TARGETS: usize = 15;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/onboarding", get(view))
        .route("/servers/{id}/onboarding/settings", put(save).get(settings))
        .route("/servers/{id}/onboarding/answer", post(answer))
        .route("/servers/{id}/onboarding/skip", post(skip))
}

#[derive(Deserialize, Serialize, Clone)]
struct Answer {
    #[serde(default)]
    id: String,
    label: String,
    #[serde(default)]
    icon: String,
    #[serde(default)]
    roles: Vec<i64>,
    #[serde(default)]
    channels: Vec<i64>,
}

#[derive(Deserialize, Serialize, Clone)]
struct Question {
    #[serde(default)]
    id: String,
    title: String,
    #[serde(default)]
    multiple: bool,
    answers: Vec<Answer>,
}

struct Setup {
    enabled: bool,
    required: bool,
    questions: Vec<Question>,
}

async fn load(st: &AppState, server_id: i64) -> ApiResult<Setup> {
    let row: Option<(bool, bool, Value)> = sqlx::query_as("SELECT enabled, required, questions FROM server_onboarding WHERE server_id = $1").bind(server_id).fetch_optional(&st.db).await?;
    let (enabled, required, q) = row.unwrap_or((false, false, json!([])));
    Ok(Setup { enabled, required, questions: serde_json::from_value(q).unwrap_or_default() })
}

/// Accueil qui attend un nouveau membre ($1 serveur, $2 compte), à écrire dès l'ajout : aucun salon
/// n'est visible, même un instant. Les bots n'y répondent pas.
pub const JOIN_STATE_SQL: &str = "coalesce((SELECT CASE WHEN o.required THEN 'required' ELSE 'todo' END FROM server_onboarding o
    WHERE o.server_id = $1 AND o.enabled AND jsonb_array_length(o.questions) > 0
      AND NOT EXISTS(SELECT 1 FROM users u WHERE u.id = $2 AND u.is_bot)), '')";

// ------------------------------------------------------------------ Réglages

async fn settings(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let s = load(&st, id).await?;
    Ok(Json(json!({ "enabled": s.enabled, "required": s.required, "questions": s.questions })))
}

#[derive(Deserialize)]
struct SaveReq {
    enabled: bool,
    #[serde(default)]
    required: bool,
    questions: Vec<Question>,
}

/// Identifiant court gardé tel quel, sinon tiré ici.
fn clean_id(id: &str) -> String {
    if (4..=24).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric()) {
        id.to_string()
    } else {
        crypto::random_code(10)
    }
}

fn text(v: &str, max: usize, what: &str) -> ApiResult<String> {
    let t = v.trim();
    if t.is_empty() || t.chars().count() > max || t.chars().any(char::is_control) {
        return Err(AppError::bad_request(format!("{what} : 1 à {max} caractères")));
    }
    Ok(t.to_string())
}

fn uniq(v: &[i64]) -> Vec<i64> {
    v.iter().copied().collect::<BTreeSet<_>>().into_iter().collect()
}

async fn save(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<SaveReq>) -> ApiResult<Json<Value>> {
    let perms = servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    if r.questions.len() > MAX_QUESTIONS {
        return Err(AppError::bad_request("5 questions au plus"));
    }
    let mut seen = BTreeSet::new();
    let mut questions = Vec::new();
    for q in &r.questions {
        if q.answers.is_empty() || q.answers.len() > MAX_ANSWERS {
            return Err(AppError::bad_request("Chaque question a de 1 à 10 réponses"));
        }
        let mut answers = Vec::new();
        for a in &q.answers {
            if a.roles.len() > MAX_TARGETS || a.channels.len() > MAX_TARGETS {
                return Err(AppError::bad_request("15 rôles et 15 salons au plus par réponse"));
            }
            if a.icon.len() > 24 || !a.icon.chars().all(|c| c.is_ascii_alphanumeric()) {
                return Err(AppError::bad_request("Icône invalide"));
            }
            answers.push(Answer { id: clean_id(&a.id), label: text(&a.label, 60, "Réponse")?, icon: a.icon.clone(), roles: uniq(&a.roles), channels: uniq(&a.channels) });
        }
        let q = Question { id: clean_id(&q.id), title: text(&q.title, 120, "Question")?, multiple: q.multiple, answers };
        for i in std::iter::once(&q.id).chain(q.answers.iter().map(|a| &a.id)) {
            if !seen.insert(i.clone()) {
                return Err(AppError::bad_request("Identifiant en double"));
            }
        }
        questions.push(q);
    }
    if r.enabled && questions.is_empty() {
        return Err(AppError::bad_request("Ajoutez au moins une question avant d'activer l'accueil"));
    }
    let old = load(&st, id).await?;
    let all = |qs: &[Question], roles: bool| -> BTreeSet<i64> {
        qs.iter().flat_map(|q| &q.answers).flat_map(|a| if roles { a.roles.clone() } else { a.channels.clone() }).collect()
    };
    // Un rôle ajouté sera distribué : mêmes règles que l'attribution à la main.
    let new_roles: Vec<i64> = all(&questions, true).difference(&all(&old.questions, true)).copied().collect();
    if !new_roles.is_empty() {
        if perms & perm::MANAGE_ROLES == 0 {
            return Err(AppError::forbidden("Il faut la permission Gérer les rôles pour donner des rôles à l'accueil"));
        }
        let top = servers::top_role_position(&st, id, u.id).await?;
        let ok: i64 = sqlx::query_scalar("SELECT count(*) FROM roles WHERE id = ANY($2) AND server_id = $1 AND NOT is_default AND position < $3 AND permissions & $4 = 0")
            .bind(id)
            .bind(&new_roles)
            .bind(top)
            .bind(ROLE_MENU_FORBIDDEN)
            .fetch_one(&st.db)
            .await?;
        if ok as usize != new_roles.len() {
            return Err(AppError::forbidden("Rôle invalide : rôle supérieur au vôtre ou avec des permissions de modération"));
        }
    }
    // Un salon ajouté sera ouvert à qui le demande : il faut pouvoir régler les accès de ce salon.
    for cid in all(&questions, false).difference(&all(&old.questions, false)) {
        servers::require_channel_perm(&st, id, *cid, u.id, perm::MANAGE_ROLES).await?;
        let ok: bool = sqlx::query_scalar("SELECT kind <> 'thread' AND NOT is_ticket FROM channels WHERE id = $1").bind(cid).fetch_one(&st.db).await?;
        if !ok {
            return Err(AppError::bad_request("Salon invalide pour l'accueil"));
        }
    }
    sqlx::query(
        "INSERT INTO server_onboarding (server_id, enabled, required, questions) VALUES ($1,$2,$3,$4)
         ON CONFLICT (server_id) DO UPDATE SET enabled = $2, required = $3, questions = $4, updated_at = now()",
    )
    .bind(id)
    .bind(r.enabled)
    .bind(r.required)
    .bind(json!(questions))
    .execute(&st.db)
    .await?;
    // Accueil coupé ou devenu facultatif : personne ne reste bloqué dehors.
    if !r.enabled || !r.required {
        sqlx::query("UPDATE server_members SET onboarding = $2 WHERE server_id = $1 AND onboarding = 'required'")
            .bind(id)
            .bind(if r.enabled { "todo" } else { "" })
            .execute(&st.db)
            .await?;
    }
    if !r.enabled {
        sqlx::query("UPDATE server_members SET onboarding = '' WHERE server_id = $1 AND onboarding = 'todo'").bind(id).execute(&st.db).await?;
    }
    servers::audit(&st, id, u.id, "onboarding_update", "server", Some(id), json!({ "enabled": r.enabled, "required": r.required, "questions": questions.len() })).await;
    servers::broadcast_server(&st, id, event("SERVER_UPDATE", json!({ "server_id": id }))).await;
    Ok(Json(json!({ "enabled": r.enabled, "required": r.required, "questions": questions })))
}

// ------------------------------------------------------------------ Côté membre

/// Questions vues par un membre : les noms des salons et rôles, et ses réponses actuelles.
async fn view(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let (state, answers) = member_state(&st, id, u.id).await?;
    let s = load(&st, id).await?;
    if !s.enabled {
        return Err(AppError::not_found("L'accueil guidé n'est pas activé sur ce serveur"));
    }
    let roles: BTreeMap<i64, String> = sqlx::query_as("SELECT id, name FROM roles WHERE server_id = $1").bind(id).fetch_all(&st.db).await?.into_iter().collect();
    let channels: BTreeMap<i64, String> = sqlx::query_as("SELECT id, name FROM channels WHERE server_id = $1 AND kind <> 'thread' AND NOT is_ticket").bind(id).fetch_all(&st.db).await?.into_iter().collect();
    let names = |ids: &[i64], from: &BTreeMap<i64, String>| ids.iter().filter_map(|i| from.get(i).cloned()).collect::<Vec<_>>();
    let questions: Vec<Value> = s
        .questions
        .iter()
        .map(|q| {
            json!({ "id": q.id, "title": q.title, "multiple": q.multiple, "answers": q.answers.iter().map(|a| json!({
                "id": a.id, "label": a.label, "icon": a.icon, "roles": names(&a.roles, &roles), "channels": names(&a.channels, &channels)
            })).collect::<Vec<_>>() })
        })
        .collect();
    Ok(Json(json!({ "required": s.required, "state": state, "questions": questions, "answers": answers })))
}

async fn member_state(st: &AppState, id: i64, user: i64) -> ApiResult<(String, Value)> {
    sqlx::query_as("SELECT onboarding, onboarding_answers FROM server_members WHERE server_id = $1 AND user_id = $2")
        .bind(id)
        .bind(user)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))
}

#[derive(Deserialize)]
struct AnswerReq {
    /// question → réponses choisies
    answers: BTreeMap<String, Vec<String>>,
}

async fn answer(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<AnswerReq>) -> ApiResult<Json<Value>> {
    member_state(&st, id, u.id).await?;
    st.actions.check(&st.db, u.id, "onboarding")?;
    let s = load(&st, id).await?;
    if !s.enabled {
        return Err(AppError::not_found("L'accueil guidé n'est pas activé sur ce serveur"));
    }
    let (mut roles, mut channels, mut kept) = (BTreeSet::new(), BTreeSet::new(), BTreeMap::new());
    for q in &s.questions {
        let picked: BTreeSet<&String> = r.answers.get(&q.id).into_iter().flatten().collect();
        let chosen: Vec<&Answer> = q.answers.iter().filter(|a| picked.contains(&a.id)).collect();
        if chosen.len() != picked.len() || (!q.multiple && chosen.len() > 1) {
            return Err(AppError::bad_request("Réponse invalide : rechargez la page et réessayez"));
        }
        if chosen.is_empty() && s.required {
            return Err(AppError::bad_request("Répondez à toutes les questions"));
        }
        for a in &chosen {
            roles.extend(a.roles.iter().copied());
            channels.extend(a.channels.iter().copied());
        }
        kept.insert(q.id.clone(), chosen.iter().map(|a| a.id.clone()).collect::<Vec<_>>());
    }
    let (roles, channels): (Vec<i64>, Vec<i64>) = (roles.into_iter().collect(), channels.into_iter().collect());
    let mut tx = st.db.begin().await?;
    // Ligne du membre verrouillée : deux envois simultanés ne se mélangent pas.
    let still: Option<i64> = sqlx::query_scalar("SELECT user_id FROM server_members WHERE server_id = $1 AND user_id = $2 FOR UPDATE").bind(id).bind(u.id).fetch_optional(&mut *tx).await?;
    if still.is_none() {
        return Err(AppError::forbidden("Vous n'êtes pas membre de ce serveur"));
    }
    // Ce qu'une ancienne réponse avait donné est repris ; un rôle reçu autrement n'est jamais retiré.
    sqlx::query(
        "DELETE FROM member_roles mr USING onboarding_grants g
          WHERE g.server_id = $1 AND g.user_id = $2 AND g.kind = 'role' AND NOT g.target_id = ANY($3)
            AND mr.server_id = $1 AND mr.user_id = $2 AND mr.role_id = g.target_id",
    )
    .bind(id)
    .bind(u.id)
    .bind(&roles)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM onboarding_grants WHERE server_id = $1 AND user_id = $2 AND ((kind = 'role' AND NOT target_id = ANY($3)) OR (kind = 'channel' AND NOT target_id = ANY($4)))")
        .bind(id)
        .bind(u.id)
        .bind(&roles)
        .bind(&channels)
        .execute(&mut *tx)
        .await?;
    // Revérifié ici : un rôle devenu « modérateur » depuis le réglage n'est plus distribué.
    sqlx::query(
        "WITH given AS (
           INSERT INTO member_roles (server_id, user_id, role_id)
           SELECT $1, $2, id FROM roles WHERE id = ANY($3) AND server_id = $1 AND NOT is_default AND permissions & $4 = 0
           ON CONFLICT DO NOTHING RETURNING role_id)
         INSERT INTO onboarding_grants (server_id, user_id, kind, target_id) SELECT $1, $2, 'role', role_id FROM given ON CONFLICT DO NOTHING",
    )
    .bind(id)
    .bind(u.id)
    .bind(&roles)
    .bind(ROLE_MENU_FORBIDDEN)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO onboarding_grants (server_id, user_id, kind, target_id)
         SELECT $1, $2, 'channel', id FROM channels WHERE id = ANY($3) AND server_id = $1 AND kind <> 'thread' AND NOT is_ticket ON CONFLICT DO NOTHING",
    )
    .bind(id)
    .bind(u.id)
    .bind(&channels)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE server_members SET onboarding = 'done', onboarding_answers = $3 WHERE server_id = $1 AND user_id = $2").bind(id).bind(u.id).bind(json!(kept)).execute(&mut *tx).await?;
    tx.commit().await?;
    servers::broadcast_server(&st, id, event("MEMBER_UPDATE", json!({ "server_id": id, "user_id": u.id }))).await;
    Ok(Json(servers::server_payload(&st, id, u.id).await?))
}

async fn skip(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let (state, _) = member_state(&st, id, u.id).await?;
    if state == "required" {
        return Err(AppError::forbidden("Ce serveur demande de répondre pour voir ses salons"));
    }
    sqlx::query("UPDATE server_members SET onboarding = 'skipped' WHERE server_id = $1 AND user_id = $2 AND onboarding = 'todo'").bind(id).bind(u.id).execute(&st.db).await?;
    Ok(Json(json!({ "ok": true })))
}
