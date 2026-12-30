//! Salons de projet : un tableau Kanban par salon de type `project`.
//!
//! - Colonnes modifiables (nom, ordre, « terminé »), tâches avec description, priorité, date limite,
//!   responsables et sous-tâches.
//! - Permissions : voir (VIEW_CHANNELS), créer des tâches, modifier toutes les tâches, gérer.
//!   L'auteur d'une tâche et ses responsables peuvent toujours la modifier.
//! - Chaque changement envoie `PROJECT_UPDATE` aux membres qui voient le salon : ils relisent le tableau.
//! - Notifications : à l'attribution, puis la veille de la date limite (9 h, heure du membre).

use axum::{
    extract::{Path, State},
    routing::{get, patch, post},
    Json, Router,
};
use chrono::{Datelike, NaiveDate};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{Postgres, Transaction};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging::{self, ChannelCtx},
    notifications::{event, notify},
    servers::{self, perm},
    state::AppState,
    users::MINI_USER_SQL,
};

const MAX_COLUMNS: i64 = 12;
const MAX_TASKS: i64 = 500;
const MAX_SUBTASKS: i64 = 50;
const MAX_ASSIGNEES: usize = 10;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/channels/{cid}/project", get(read))
        .route("/channels/{cid}/project/columns", post(add_column))
        .route("/project-columns/{id}", patch(edit_column).delete(delete_column))
        .route("/channels/{cid}/project/tasks", post(create_task))
        .route("/project-tasks/{id}", patch(edit_task).delete(delete_task))
        .route("/project-tasks/{id}/move", post(move_task))
        .route("/project-tasks/{id}/subtasks", post(add_subtask))
        .route("/project-subtasks/{id}", patch(edit_subtask).delete(delete_subtask))
}

// ------------------------------------------------------------------ Accès

async fn project_ctx(st: &AppState, user: i64, cid: i64) -> ApiResult<(ChannelCtx, i64)> {
    let ctx = messaging::channel_ctx(st, user, cid).await?;
    match ctx.server_id {
        Some(sid) if ctx.kind == "project" => Ok((ctx, sid)),
        _ => Err(AppError::not_found("Projet introuvable")),
    }
}

/// Accès en écriture : salon visible, règles du serveur acceptées, pas d'exclusion temporaire.
async fn write_ctx(st: &AppState, user: i64, cid: i64) -> ApiResult<(ChannelCtx, i64)> {
    let (ctx, sid) = project_ctx(st, user, cid).await?;
    messaging::server_write_guard(st, sid, user).await?;
    st.actions.check(&st.db, user, "task_edit")?;
    Ok((ctx, sid))
}

fn need_manage(ctx: &ChannelCtx) -> ApiResult<()> {
    if ctx.can(perm::MANAGE_PROJECTS) {
        Ok(())
    } else {
        Err(AppError::forbidden("Vous ne pouvez pas gérer ce projet"))
    }
}

struct Task {
    id: i64,
    cid: i64,
    sid: i64,
    author: Option<i64>,
    ctx: ChannelCtx,
}

/// Tâche que l'utilisateur peut modifier (permission, auteur ou responsable).
async fn editable_task(st: &AppState, user: i64, id: i64) -> ApiResult<Task> {
    let row: Option<(i64, Option<i64>, bool)> =
        sqlx::query_as("SELECT channel_id, author_id, EXISTS(SELECT 1 FROM project_assignees WHERE task_id = $1 AND user_id = $2) FROM project_tasks WHERE id = $1")
            .bind(id)
            .bind(user)
            .fetch_optional(&st.db)
            .await?;
    let (cid, author, assigned) = row.ok_or_else(|| AppError::not_found("Tâche introuvable"))?;
    let (ctx, sid) = write_ctx(st, user, cid).await?;
    if !(ctx.can(perm::EDIT_TASKS) || ctx.can(perm::MANAGE_PROJECTS) || author == Some(user) || assigned) {
        return Err(AppError::forbidden("Vous ne pouvez pas modifier cette tâche"));
    }
    Ok(Task { id, cid, sid, author, ctx })
}

/// Un seul changement d'ordre à la fois par projet.
async fn lock(tx: &mut Transaction<'_, Postgres>, cid: i64) -> ApiResult<()> {
    sqlx::query("SELECT id FROM channels WHERE id = $1 FOR UPDATE").bind(cid).execute(&mut **tx).await?;
    Ok(())
}

async fn changed(st: &AppState, sid: i64, cid: i64) {
    if let Ok(ids) = servers::channel_audience(st, sid, Some(cid)).await {
        st.hub.send_users(&ids, &event("PROJECT_UPDATE", json!({"channel_id": cid, "server_id": sid})));
    }
}

fn clean(text: &str, max: usize, what: &str) -> ApiResult<String> {
    let t: String = text.trim().chars().filter(|c| !c.is_control()).collect();
    if t.is_empty() || t.chars().count() > max {
        return Err(AppError::bad_request(format!("{what} : 1 à {max} caractères")));
    }
    Ok(t)
}

fn check_priority(p: Option<i16>) -> ApiResult<()> {
    match p {
        Some(p) if !(0..=2).contains(&p) => Err(AppError::bad_request("Priorité invalide")),
        _ => Ok(()),
    }
}

fn check_date(d: Option<NaiveDate>) -> ApiResult<()> {
    match d {
        Some(d) if !(2000..=2100).contains(&d.year()) => Err(AppError::bad_request("Date limite invalide")),
        _ => Ok(()),
    }
}

/// Texte ou `null` explicite : un champ absent reste inchangé, `null` l'efface.
fn some<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(d).map(Some)
}

// ------------------------------------------------------------------ Lecture

/// Colonnes de départ, créées à la première ouverture.
async fn ensure_columns(st: &AppState, cid: i64) -> ApiResult<()> {
    let has: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM project_columns WHERE channel_id = $1)").bind(cid).fetch_one(&st.db).await?;
    if has {
        return Ok(());
    }
    let mut tx = st.db.begin().await?;
    lock(&mut tx, cid).await?;
    sqlx::query(
        "INSERT INTO project_columns (channel_id, name, position, done)
         SELECT $1, v.name, v.pos, v.done FROM (VALUES ('À faire', 0, FALSE), ('En cours', 1, FALSE), ('Terminé', 2, TRUE)) AS v(name, pos, done)
         WHERE NOT EXISTS (SELECT 1 FROM project_columns WHERE channel_id = $1)",
    )
    .bind(cid)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

async fn read(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>) -> ApiResult<Json<Value>> {
    let (ctx, sid) = project_ctx(&st, u.id, cid).await?;
    ensure_columns(&st, cid).await?;
    // Un responsable qui a quitté le serveur n'est plus affiché.
    let sql = format!(
        "SELECT jsonb_build_object(
            'columns', (SELECT coalesce(jsonb_agg(to_jsonb(c) - 'channel_id' ORDER BY c.position, c.id), '[]') FROM project_columns c WHERE c.channel_id = $1),
            'tasks', (SELECT coalesce(jsonb_agg(to_jsonb(t) || jsonb_build_object(
                    'author', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = t.author_id),
                    'assignees', (SELECT coalesce(jsonb_agg({MINI_USER_SQL} ORDER BY a.assigned_at, u.id), '[]') FROM project_assignees a JOIN users u ON u.id = a.user_id
                                  JOIN server_members sm ON sm.user_id = a.user_id AND sm.server_id = $2 WHERE a.task_id = t.id),
                    'source_channel_id', (SELECT m.channel_id FROM messages m JOIN channels mc ON mc.id = m.channel_id WHERE m.id = t.source_message_id AND channel_perms($2, coalesce(mc.parent_channel_id, mc.id), $3) & 1 <> 0),
                    'subtasks', (SELECT coalesce(jsonb_agg(to_jsonb(s) - 'task_id' ORDER BY s.id), '[]') FROM project_subtasks s WHERE s.task_id = t.id)
                ) ORDER BY t.position, t.id), '[]') FROM project_tasks t WHERE t.channel_id = $1))"
    );
    let mut v: Value = sqlx::query_scalar(&sql).bind(cid).bind(sid).bind(u.id).fetch_one(&st.db).await?;
    let manage = ctx.can(perm::MANAGE_PROJECTS);
    v["rights"] = json!({
        "create": manage || ctx.can(perm::CREATE_TASKS),
        "edit": manage || ctx.can(perm::EDIT_TASKS),
        "manage": manage,
    });
    Ok(Json(v))
}

// ------------------------------------------------------------------ Colonnes

#[derive(Deserialize)]
struct ColumnReq {
    name: Option<String>,
    done: Option<bool>,
    /// Nouvelle place (0 = première).
    index: Option<usize>,
}

async fn add_column(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>, Json(r): Json<ColumnReq>) -> ApiResult<Json<Value>> {
    let (ctx, sid) = write_ctx(&st, u.id, cid).await?;
    need_manage(&ctx)?;
    let name = clean(r.name.as_deref().unwrap_or(""), 40, "Nom de la colonne")?;
    ensure_columns(&st, cid).await?;
    let mut tx = st.db.begin().await?;
    lock(&mut tx, cid).await?;
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM project_columns WHERE channel_id = $1").bind(cid).fetch_one(&mut *tx).await?;
    if n >= MAX_COLUMNS {
        return Err(AppError::bad_request(format!("{MAX_COLUMNS} colonnes au maximum")));
    }
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO project_columns (channel_id, name, done, position) VALUES ($1, $2, $3, (SELECT coalesce(max(position) + 1, 0) FROM project_columns WHERE channel_id = $1)) RETURNING id",
    )
    .bind(cid)
    .bind(&name)
    .bind(r.done.unwrap_or(false))
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    changed(&st, sid, cid).await;
    Ok(Json(json!({ "id": id })))
}

async fn column_channel(st: &AppState, id: i64) -> ApiResult<i64> {
    sqlx::query_scalar("SELECT channel_id FROM project_columns WHERE id = $1")
        .bind(id)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::not_found("Colonne introuvable"))
}

async fn edit_column(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<ColumnReq>) -> ApiResult<Json<Value>> {
    let cid = column_channel(&st, id).await?;
    let (ctx, sid) = write_ctx(&st, u.id, cid).await?;
    need_manage(&ctx)?;
    let name = r.name.as_deref().map(|n| clean(n, 40, "Nom de la colonne")).transpose()?;
    let mut tx = st.db.begin().await?;
    lock(&mut tx, cid).await?;
    sqlx::query("UPDATE project_columns SET name = coalesce($2, name), done = coalesce($3, done) WHERE id = $1").bind(id).bind(name).bind(r.done).execute(&mut *tx).await?;
    if let Some(index) = r.index {
        let mut ids: Vec<i64> =
            sqlx::query_scalar("SELECT id FROM project_columns WHERE channel_id = $1 AND id <> $2 ORDER BY position, id").bind(cid).bind(id).fetch_all(&mut *tx).await?;
        ids.insert(index.min(ids.len()), id);
        sqlx::query("UPDATE project_columns c SET position = x.n FROM unnest($1::bigint[]) WITH ORDINALITY AS x(id, n) WHERE c.id = x.id").bind(&ids).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    changed(&st, sid, cid).await;
    Ok(Json(json!({ "ok": true })))
}

async fn delete_column(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let cid = column_channel(&st, id).await?;
    let (ctx, sid) = write_ctx(&st, u.id, cid).await?;
    need_manage(&ctx)?;
    let mut tx = st.db.begin().await?;
    lock(&mut tx, cid).await?;
    let (tasks, others): (i64, i64) =
        sqlx::query_as("SELECT (SELECT count(*) FROM project_tasks WHERE column_id = $1), (SELECT count(*) FROM project_columns WHERE channel_id = $2 AND id <> $1)")
            .bind(id)
            .bind(cid)
            .fetch_one(&mut *tx)
            .await?;
    // Jamais de tâche perdue avec sa colonne.
    if tasks > 0 {
        return Err(AppError::bad_request("Déplacez ou supprimez d'abord les tâches de cette colonne"));
    }
    if others == 0 {
        return Err(AppError::bad_request("Un projet garde au moins une colonne"));
    }
    sqlx::query("DELETE FROM project_columns WHERE id = $1").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    changed(&st, sid, cid).await;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Tâches

#[derive(Deserialize)]
struct TaskReq {
    title: Option<String>,
    description: Option<String>,
    priority: Option<i16>,
    #[serde(default, deserialize_with = "some")]
    due_date: Option<Option<NaiveDate>>,
    assignees: Option<Vec<i64>>,
    column_id: Option<i64>,
    /// Message d'où vient la tâche (« Créer une tâche »).
    source_message_id: Option<i64>,
}

impl TaskReq {
    fn check(&self) -> ApiResult<()> {
        check_priority(self.priority)?;
        check_date(self.due_date.flatten())?;
        if self.description.as_ref().is_some_and(|d| d.chars().count() > 4000) {
            return Err(AppError::bad_request("Description trop longue (4 000 caractères au maximum)"));
        }
        Ok(())
    }
}

/// Remplace les responsables et renvoie les nouveaux. Seuls les membres qui voient le salon sont acceptés.
async fn set_assignees(tx: &mut Transaction<'_, Postgres>, sid: i64, cid: i64, task: i64, wanted: &[i64]) -> ApiResult<Vec<i64>> {
    let mut wanted = wanted.to_vec();
    wanted.sort_unstable();
    wanted.dedup();
    if wanted.len() > MAX_ASSIGNEES {
        return Err(AppError::bad_request(format!("{MAX_ASSIGNEES} responsables au maximum")));
    }
    sqlx::query("DELETE FROM project_assignees WHERE task_id = $1 AND user_id <> ALL($2)").bind(task).bind(&wanted).execute(&mut **tx).await?;
    let new: Vec<i64> = sqlx::query_scalar(
        "INSERT INTO project_assignees (task_id, user_id)
         SELECT $1, w FROM unnest($2::bigint[]) w WHERE channel_perms($3, $4, w) & 1 <> 0
         ON CONFLICT DO NOTHING RETURNING user_id",
    )
    .bind(task)
    .bind(&wanted)
    .bind(sid)
    .bind(cid)
    .fetch_all(&mut **tx)
    .await?;
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM project_assignees WHERE task_id = $1").bind(task).fetch_one(&mut **tx).await?;
    if n < wanted.len() as i64 {
        return Err(AppError::bad_request("Un responsable doit être membre du serveur et voir ce salon"));
    }
    Ok(new)
}

async fn notify_assigned(st: &AppState, u: &AuthUser, sid: i64, cid: i64, task: i64, new: &[i64]) {
    let title: String = sqlx::query_scalar("SELECT title FROM project_tasks WHERE id = $1").bind(task).fetch_one(&st.db).await.unwrap_or_default();
    for id in new.iter().filter(|i| **i != u.id) {
        notify(st, *id, "task_assigned", json!({"channel_id": cid, "server_id": sid, "task_id": task, "title": title, "username": u.username, "from": u.id})).await;
    }
}

async fn create_task(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>, Json(r): Json<TaskReq>) -> ApiResult<Json<Value>> {
    let (ctx, sid) = write_ctx(&st, u.id, cid).await?;
    if !ctx.can(perm::CREATE_TASKS) && !ctx.can(perm::MANAGE_PROJECTS) {
        return Err(AppError::forbidden("Vous ne pouvez pas créer de tâche dans ce projet"));
    }
    st.actions.check(&st.db, u.id, "task_create")?;
    r.check()?;
    let title = clean(r.title.as_deref().unwrap_or(""), 200, "Titre de la tâche")?;
    // Un message du même serveur, que la personne voit : le lien ne révèle rien à qui ne le voit pas.
    if let Some(m) = r.source_message_id {
        let from: Option<i64> = sqlx::query_scalar("SELECT channel_id FROM messages WHERE id = $1").bind(m).fetch_optional(&st.db).await?;
        let ok = match from {
            Some(c) => messaging::channel_ctx(&st, u.id, c).await.is_ok_and(|x| x.server_id == Some(sid)),
            None => false,
        };
        if !ok {
            return Err(AppError::bad_request("Message introuvable"));
        }
    }
    ensure_columns(&st, cid).await?;
    let mut tx = st.db.begin().await?;
    lock(&mut tx, cid).await?;
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM project_tasks WHERE channel_id = $1").bind(cid).fetch_one(&mut *tx).await?;
    if n >= MAX_TASKS {
        return Err(AppError::bad_request(format!("{MAX_TASKS} tâches au maximum par projet : supprimez les anciennes")));
    }
    let column: i64 = sqlx::query_scalar("SELECT id FROM project_columns WHERE channel_id = $1 AND ($2::bigint IS NULL OR id = $2) ORDER BY position, id LIMIT 1")
        .bind(cid)
        .bind(r.column_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::bad_request("Colonne introuvable"))?;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO project_tasks (channel_id, column_id, title, description, priority, due_date, author_id, source_message_id, position)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,(SELECT coalesce(max(position) + 1, 0) FROM project_tasks WHERE column_id = $2)) RETURNING id",
    )
    .bind(cid)
    .bind(column)
    .bind(&title)
    .bind(r.description.as_deref().unwrap_or("").trim())
    .bind(r.priority.unwrap_or(1))
    .bind(r.due_date.flatten())
    .bind(u.id)
    .bind(r.source_message_id)
    .fetch_one(&mut *tx)
    .await?;
    let new = set_assignees(&mut tx, sid, cid, id, r.assignees.as_deref().unwrap_or(&[])).await?;
    tx.commit().await?;
    changed(&st, sid, cid).await;
    notify_assigned(&st, &u, sid, cid, id, &new).await;
    Ok(Json(json!({ "id": id })))
}

async fn edit_task(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<TaskReq>) -> ApiResult<Json<Value>> {
    let t = editable_task(&st, u.id, id).await?;
    r.check()?;
    let title = r.title.as_deref().map(|x| clean(x, 200, "Titre de la tâche")).transpose()?;
    let mut tx = st.db.begin().await?;
    if let Some(due) = r.due_date {
        // Nouvelle date : le rappel repart à zéro.
        sqlx::query("UPDATE project_assignees SET reminded = FALSE WHERE task_id = $1 AND (SELECT due_date FROM project_tasks WHERE id = $1) IS DISTINCT FROM $2")
            .bind(id)
            .bind(due)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query(
        "UPDATE project_tasks SET title = coalesce($2, title), description = coalesce($3, description), priority = coalesce($4, priority),
            due_date = CASE WHEN $5 THEN $6 ELSE due_date END, updated_at = now() WHERE id = $1",
    )
    .bind(id)
    .bind(title)
    .bind(r.description.as_deref().map(str::trim))
    .bind(r.priority)
    .bind(r.due_date.is_some())
    .bind(r.due_date.flatten())
    .execute(&mut *tx)
    .await?;
    let new = match &r.assignees {
        Some(a) => set_assignees(&mut tx, t.sid, t.cid, id, a).await?,
        None => vec![],
    };
    tx.commit().await?;
    changed(&st, t.sid, t.cid).await;
    notify_assigned(&st, &u, t.sid, t.cid, id, &new).await;
    Ok(Json(json!({ "ok": true })))
}

async fn delete_task(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let t = editable_task(&st, u.id, id).await?;
    if t.author != Some(u.id) && !t.ctx.can(perm::MANAGE_PROJECTS) {
        return Err(AppError::forbidden("Seul l'auteur de la tâche ou un gestionnaire du projet peut la supprimer"));
    }
    sqlx::query("DELETE FROM project_tasks WHERE id = $1").bind(t.id).execute(&st.db).await?;
    changed(&st, t.sid, t.cid).await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct MoveReq {
    column_id: i64,
    /// Tâche devant laquelle se placer ; absente : à la fin de la colonne.
    before: Option<i64>,
}

async fn move_task(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<MoveReq>) -> ApiResult<Json<Value>> {
    let t = editable_task(&st, u.id, id).await?;
    let mut tx = st.db.begin().await?;
    lock(&mut tx, t.cid).await?;
    let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM project_columns WHERE id = $1 AND channel_id = $2)").bind(r.column_id).bind(t.cid).fetch_one(&mut *tx).await?;
    if !ok {
        return Err(AppError::bad_request("Colonne introuvable"));
    }
    let mut ids: Vec<i64> = sqlx::query_scalar("SELECT id FROM project_tasks WHERE column_id = $1 AND id <> $2 ORDER BY position, id").bind(r.column_id).bind(id).fetch_all(&mut *tx).await?;
    let at = r.before.and_then(|b| ids.iter().position(|i| *i == b)).unwrap_or(ids.len());
    ids.insert(at, id);
    sqlx::query("UPDATE project_tasks SET column_id = $2, updated_at = now() WHERE id = $1").bind(id).bind(r.column_id).execute(&mut *tx).await?;
    sqlx::query("UPDATE project_tasks t SET position = x.n FROM unnest($1::bigint[]) WITH ORDINALITY AS x(id, n) WHERE t.id = x.id").bind(&ids).execute(&mut *tx).await?;
    let finished: bool = sqlx::query_scalar("SELECT done FROM project_columns WHERE id = $1").bind(r.column_id).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    if finished {
        crate::social::quests::hit(&st, u.id, "task", &id.to_string()).await;
    }
    changed(&st, t.sid, t.cid).await;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Sous-tâches

#[derive(Deserialize)]
struct SubtaskReq {
    title: Option<String>,
    done: Option<bool>,
}

async fn add_subtask(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<SubtaskReq>) -> ApiResult<Json<Value>> {
    let t = editable_task(&st, u.id, id).await?;
    let title = clean(r.title.as_deref().unwrap_or(""), 200, "Sous-tâche")?;
    let new: Option<i64> = sqlx::query_scalar(
        "INSERT INTO project_subtasks (task_id, title) SELECT $1, $2 WHERE (SELECT count(*) FROM project_subtasks WHERE task_id = $1) < $3 RETURNING id",
    )
    .bind(id)
    .bind(&title)
    .bind(MAX_SUBTASKS)
    .fetch_optional(&st.db)
    .await?;
    let new = new.ok_or_else(|| AppError::bad_request(format!("{MAX_SUBTASKS} sous-tâches au maximum")))?;
    changed(&st, t.sid, t.cid).await;
    Ok(Json(json!({ "id": new })))
}

async fn subtask_task(st: &AppState, user: i64, id: i64) -> ApiResult<Task> {
    let task: i64 = sqlx::query_scalar("SELECT task_id FROM project_subtasks WHERE id = $1")
        .bind(id)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::not_found("Sous-tâche introuvable"))?;
    editable_task(st, user, task).await
}

async fn edit_subtask(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<SubtaskReq>) -> ApiResult<Json<Value>> {
    let t = subtask_task(&st, u.id, id).await?;
    let title = r.title.as_deref().map(|x| clean(x, 200, "Sous-tâche")).transpose()?;
    sqlx::query("UPDATE project_subtasks SET title = coalesce($2, title), done = coalesce($3, done) WHERE id = $1").bind(id).bind(title).bind(r.done).execute(&st.db).await?;
    changed(&st, t.sid, t.cid).await;
    Ok(Json(json!({ "ok": true })))
}

async fn delete_subtask(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let t = subtask_task(&st, u.id, id).await?;
    sqlx::query("DELETE FROM project_subtasks WHERE id = $1").bind(id).execute(&st.db).await?;
    changed(&st, t.sid, t.cid).await;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Rappels

/// Prévient chaque responsable une fois, à partir de 9 h (heure du membre) la veille de la date limite.
/// Attribution de moins d'une heure : la notification d'attribution vient d'arriver, le rappel attend.
pub async fn due_reminders(st: &AppState) {
    let due: Vec<(i64, i64, String, i64, i64, bool)> = sqlx::query_as(
        "UPDATE project_assignees a SET reminded = TRUE
         FROM project_tasks t JOIN project_columns k ON k.id = t.column_id JOIN channels c ON c.id = t.channel_id, users u
         WHERE a.task_id = t.id AND u.id = a.user_id AND NOT a.reminded AND NOT k.done
           AND a.assigned_at < now() - interval '1 hour'
           AND t.due_date BETWEEN current_date - 2 AND current_date + 2
           AND velox_local_now(u.timezone) >= t.due_date - interval '15 hours'
           AND velox_local_now(u.timezone)::date <= t.due_date
           AND channel_perms(c.server_id, c.id, a.user_id) & 1 <> 0
         RETURNING a.user_id, t.id, t.title, c.id, c.server_id, velox_local_now(u.timezone)::date = t.due_date",
    )
    .fetch_all(&st.db)
    .await
    .unwrap_or_else(|e| {
        tracing::warn!("rappels de tâches impossibles : {e}");
        vec![]
    });
    for (user, task, title, cid, sid, today) in due {
        notify(st, user, "task_due", json!({"channel_id": cid, "server_id": sid, "task_id": task, "title": title, "today": today})).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn date_absente_effacee_ou_donnee() {
        let r: TaskReq = serde_json::from_str("{}").unwrap();
        assert!(r.due_date.is_none());
        let r: TaskReq = serde_json::from_str(r#"{"due_date":null}"#).unwrap();
        assert_eq!(r.due_date, Some(None));
        let r: TaskReq = serde_json::from_str(r#"{"due_date":"2027-01-08"}"#).unwrap();
        assert_eq!(r.due_date.flatten().map(|d| d.day()), Some(8));
        assert!(serde_json::from_str::<TaskReq>(r#"{"due_date":"2027-13-08"}"#).is_err());
    }

    #[test]
    fn textes_verifies() {
        assert!(clean("  ", 10, "x").is_err());
        assert!(clean("abcdefghijk", 10, "x").is_err());
        assert_eq!(clean(" a\nb ", 10, "x").unwrap(), "ab");
    }
}
