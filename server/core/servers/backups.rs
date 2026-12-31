//! Sauvegarde d'un serveur : salons, rôles, permissions et réglages, jamais les messages ni les membres.
//!
//! La restauration remet ce qui manque ou a changé et ne supprime rien. Un salon ou un rôle recréé
//! reprend son ancien identifiant : les liens vers lui et les réglages qui le citent remarchent.

use std::collections::{HashMap, HashSet};

use axum::{
    extract::{Path, State},
    routing::{get, patch, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{Postgres, Transaction};

use super::{audit, broadcast_server, perm};
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    notifications::event,
    state::AppState,
};

const KEEP: i64 = 5;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/backups", get(list).post(create).put(set_auto))
        .route("/servers/{id}/backups/{bid}", patch(rename).delete(remove))
        .route("/servers/{id}/backups/{bid}/restore", get(preview))
        .route("/servers/{id}/backups/{bid}/restore", post(restore))
}

/// Une copie contient tous les salons et toutes les permissions : réservée à qui possède le serveur.
async fn require_owner(st: &AppState, id: i64, user_id: i64) -> ApiResult<()> {
    let owner: Option<i64> = sqlx::query_scalar("SELECT owner_id FROM servers WHERE id = $1").bind(id).fetch_optional(&st.db).await?;
    if owner != Some(user_id) {
        return Err(AppError::forbidden("Réservé au propriétaire du serveur"));
    }
    Ok(())
}

// ------------------------------------------------------------------ Contenu d'une copie

#[derive(Serialize, Deserialize)]
struct Snapshot {
    server: Settings,
    roles: Vec<Role>,
    categories: Vec<Category>,
    channels: Vec<Channel>,
}

#[derive(Serialize, Deserialize, PartialEq, Clone, sqlx::FromRow)]
struct Settings {
    name: String,
    description: String,
    rules: String,
    tags: Vec<String>,
    welcome_message: String,
    icon_url: Option<String>,
    banner_url: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, sqlx::FromRow)]
struct Role {
    id: i64,
    name: String,
    color: Option<String>,
    icon: Option<String>,
    icon_url: Option<String>,
    permissions: i64,
    position: i32,
    hoist: bool,
    is_default: bool,
}

#[derive(Serialize, Deserialize, Clone, sqlx::FromRow)]
struct Category {
    id: i64,
    name: String,
    position: i32,
}

#[derive(Serialize, Deserialize, Clone, sqlx::FromRow)]
struct Channel {
    id: i64,
    category_id: Option<i64>,
    kind: String,
    name: String,
    topic: String,
    position: i32,
    slowmode: i32,
    emoji: Option<String>,
    forum_tags: Value,
    temp_creator: bool,
    date_jump: bool,
    gallery: bool,
    followable: bool,
    counter: Option<Value>,
    /// Colonnes d'un salon de projet : [{name, position, done}]
    columns: Value,
    /// [{kind, target_id, allow, deny}]
    overwrites: Value,
}

type Rule = (String, i64, i64, i64);

fn rules_of(v: &Value) -> HashSet<Rule> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|o| Some((o["kind"].as_str()?.to_string(), o["target_id"].as_i64()?, o["allow"].as_i64()?, o["deny"].as_i64()?)))
        .collect()
}

impl Role {
    fn same(&self, o: &Role) -> bool {
        self.name == o.name && self.color == o.color && self.icon == o.icon && self.icon_url == o.icon_url && self.permissions == o.permissions && self.hoist == o.hoist
    }
}

impl Channel {
    /// Le nom d'un compteur change tout seul : il ne compte pas comme une différence.
    fn same(&self, o: &Channel, rules: &HashSet<Rule>) -> bool {
        (self.name == o.name || self.kind == "counter")
            && self.topic == o.topic
            && self.category_id == o.category_id
            && self.slowmode == o.slowmode
            && self.emoji == o.emoji
            && self.forum_tags == o.forum_tags
            && self.temp_creator == o.temp_creator
            && self.date_jump == o.date_jump
            && self.gallery == o.gallery
            && self.followable == o.followable
            && self.counter == o.counter
            && *rules == rules_of(&o.overwrites)
    }
}

/// Sans les tickets, les salons temporaires, les fils et les notes (leur contenu est un message).
async fn snapshot(tx: &mut Transaction<'_, Postgres>, id: i64) -> ApiResult<Snapshot> {
    Ok(Snapshot {
        server: sqlx::query_as("SELECT name, description, rules, tags, welcome_message, icon_url, banner_url FROM servers WHERE id = $1").bind(id).fetch_one(&mut **tx).await?,
        roles: sqlx::query_as("SELECT id, name, color, icon, icon_url, permissions, position, hoist, is_default FROM roles WHERE server_id = $1 ORDER BY position DESC, id").bind(id).fetch_all(&mut **tx).await?,
        categories: sqlx::query_as("SELECT id, name, position FROM categories WHERE server_id = $1 ORDER BY position, id").bind(id).fetch_all(&mut **tx).await?,
        channels: sqlx::query_as(
            "SELECT id, category_id, kind, name, topic, position, slowmode, emoji, forum_tags, temp_creator, date_jump, gallery, followable, counter,
                CASE WHEN kind = 'project' THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('name', p.name, 'position', p.position, 'done', p.done) ORDER BY p.position), '[]')
                                                   FROM project_columns p WHERE p.channel_id = c.id) ELSE '[]'::jsonb END AS columns,
                (SELECT coalesce(jsonb_agg(jsonb_build_object('kind', o.kind, 'target_id', o.target_id, 'allow', o.allow, 'deny', o.deny)), '[]')
                   FROM channel_overwrites o WHERE o.channel_id = c.id) AS overwrites
               FROM channels c WHERE server_id = $1 AND kind NOT IN ('thread', 'note') AND NOT is_ticket AND temp_owner IS NULL ORDER BY position, id",
        )
        .bind(id)
        .fetch_all(&mut **tx)
        .await?,
    })
}

/// Enregistre une copie et ne garde que les 5 dernières (`spare` : celle que l'on est en train de restaurer).
async fn store(tx: &mut Transaction<'_, Postgres>, id: i64, name: &str, auto: bool, by: Option<i64>, spare: Option<i64>) -> ApiResult<()> {
    let snap = snapshot(tx, id).await?;
    sqlx::query("INSERT INTO server_backups (server_id, name, auto, created_by, channels, roles, data) VALUES ($1,$2,$3,$4,$5,$6,$7)")
        .bind(id)
        .bind(name)
        .bind(auto)
        .bind(by)
        .bind(snap.channels.len() as i32)
        .bind(snap.roles.iter().filter(|r| !r.is_default).count() as i32)
        .bind(sqlx::types::Json(&snap))
        .execute(&mut **tx)
        .await?;
    sqlx::query("DELETE FROM server_backups WHERE server_id = $1 AND id NOT IN (SELECT id FROM server_backups WHERE server_id = $1 ORDER BY id = $3 DESC NULLS LAST, id DESC LIMIT $2)")
        .bind(id)
        .bind(KEEP)
        .bind(spare.unwrap_or(0))
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Une seule opération à la fois par serveur.
async fn lock(tx: &mut Transaction<'_, Postgres>, id: i64) -> ApiResult<()> {
    sqlx::query("SELECT pg_advisory_xact_lock(3434, ($1 % 2147483647)::int)").bind(id).execute(&mut **tx).await?;
    Ok(())
}

// ------------------------------------------------------------------ Liste

async fn list(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    require_owner(&st, id, u.id).await?;
    Ok(Json(
        sqlx::query_scalar(
            "SELECT jsonb_build_object('auto', s.backup_auto, 'max', $2::bigint, 'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'auto', b.auto,
                    'channels', b.channels, 'roles', b.roles, 'at', b.created_at, 'by', (SELECT coalesce(NULLIF(u.display_name, ''), u.username) FROM users u WHERE u.id = b.created_by)) ORDER BY b.id DESC), '[]')
                FROM server_backups b WHERE b.server_id = s.id)) FROM servers s WHERE s.id = $1",
        )
        .bind(id)
        .bind(KEEP)
        .fetch_one(&st.db)
        .await?,
    ))
}

#[derive(Deserialize)]
struct NameReq {
    #[serde(default)]
    name: String,
}

fn clean_name(n: &str) -> ApiResult<String> {
    let n: String = n.chars().filter(|c| !c.is_control()).collect::<String>().trim().to_string();
    if n.chars().count() > 60 {
        return Err(AppError::bad_request("60 caractères maximum"));
    }
    Ok(if n.is_empty() { "Copie manuelle".into() } else { n })
}

async fn create(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<NameReq>) -> ApiResult<Json<Value>> {
    require_owner(&st, id, u.id).await?;
    st.actions.check(&st.db, u.id, "backup")?;
    let name = clean_name(&r.name)?;
    let mut tx = st.db.begin().await?;
    lock(&mut tx, id).await?;
    store(&mut tx, id, &name, false, Some(u.id), None).await?;
    tx.commit().await?;
    audit(&st, id, u.id, "backup_create", "server", Some(id), json!({"name": name})).await;
    list(State(st), u, Path(id)).await
}

#[derive(Deserialize)]
struct AutoReq {
    auto: bool,
}

async fn set_auto(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<AutoReq>) -> ApiResult<Json<Value>> {
    require_owner(&st, id, u.id).await?;
    sqlx::query("UPDATE servers SET backup_auto = $2 WHERE id = $1").bind(id).bind(r.auto).execute(&st.db).await?;
    list(State(st), u, Path(id)).await
}

async fn rename(State(st): State<AppState>, u: AuthUser, Path((id, bid)): Path<(i64, i64)>, Json(r): Json<NameReq>) -> ApiResult<Json<Value>> {
    require_owner(&st, id, u.id).await?;
    sqlx::query("UPDATE server_backups SET name = $3 WHERE id = $1 AND server_id = $2").bind(bid).bind(id).bind(clean_name(&r.name)?).execute(&st.db).await?;
    list(State(st), u, Path(id)).await
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path((id, bid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    require_owner(&st, id, u.id).await?;
    sqlx::query("DELETE FROM server_backups WHERE id = $1 AND server_id = $2").bind(bid).bind(id).execute(&st.db).await?;
    audit(&st, id, u.id, "backup_delete", "server", Some(id), json!({"backup": bid})).await;
    list(State(st), u, Path(id)).await
}

// ------------------------------------------------------------------ Restauration

async fn load(tx: &mut Transaction<'_, Postgres>, id: i64, bid: i64) -> ApiResult<Snapshot> {
    let data: Option<sqlx::types::Json<Snapshot>> = sqlx::query_scalar("SELECT data FROM server_backups WHERE id = $1 AND server_id = $2").bind(bid).bind(id).fetch_optional(&mut **tx).await?;
    data.map(|d| d.0).ok_or_else(|| AppError::not_found("Copie introuvable"))
}

/// Ce qui sépare une copie de l'état actuel.
struct Diff {
    roles: Vec<Role>,
    categories: Vec<Category>,
    channels: Vec<Channel>,
    changed_roles: Vec<Role>,
    changed_categories: Vec<Category>,
    changed_channels: Vec<Channel>,
    settings: Vec<&'static str>,
    kept_roles: Vec<String>,
    kept_channels: Vec<String>,
}

/// Permissions d'un salon de la copie dont la cible existe encore (ou sera recréée).
fn valid_rules(c: &Channel, roles: &HashSet<i64>, members: &HashSet<i64>) -> HashSet<Rule> {
    rules_of(&c.overwrites).into_iter().filter(|(k, t, _, _)| if k == "role" { roles.contains(t) } else { members.contains(t) }).collect()
}

async fn members(tx: &mut Transaction<'_, Postgres>, id: i64, snap: &Snapshot) -> ApiResult<HashSet<i64>> {
    let ids: Vec<i64> = snap.channels.iter().flat_map(|c| rules_of(&c.overwrites)).filter(|r| r.0 == "user").map(|r| r.1).collect();
    Ok(sqlx::query_scalar::<_, i64>("SELECT user_id FROM server_members WHERE server_id = $1 AND user_id = ANY($2)").bind(id).bind(ids).fetch_all(&mut **tx).await?.into_iter().collect())
}

fn diff(old: &Snapshot, now: &Snapshot, members: &HashSet<i64>) -> Diff {
    let roles: HashMap<i64, &Role> = now.roles.iter().map(|r| (r.id, r)).collect();
    let cats: HashMap<i64, &Category> = now.categories.iter().map(|c| (c.id, c)).collect();
    let chans: HashMap<i64, &Channel> = now.channels.iter().map(|c| (c.id, c)).collect();
    let all_roles: HashSet<i64> = old.roles.iter().map(|r| r.id).chain(roles.keys().copied()).collect();
    let (a, b) = (&old.server, &now.server);
    let mut settings = Vec::new();
    for (changed, label) in [
        (a.name != b.name, "nom"),
        (a.description != b.description, "description"),
        (a.rules != b.rules, "règles"),
        (a.tags != b.tags, "étiquettes"),
        (a.welcome_message != b.welcome_message, "message de bienvenue"),
        (a.icon_url != b.icon_url, "icône"),
        (a.banner_url != b.banner_url, "bannière"),
    ] {
        if changed {
            settings.push(label);
        }
    }
    Diff {
        roles: old.roles.iter().filter(|r| !r.is_default && !roles.contains_key(&r.id)).cloned().collect(),
        categories: old.categories.iter().filter(|c| !cats.contains_key(&c.id)).cloned().collect(),
        channels: old.channels.iter().filter(|c| !chans.contains_key(&c.id)).cloned().collect(),
        changed_roles: old.roles.iter().filter(|r| roles.get(&r.id).is_some_and(|n| !r.same(n))).cloned().collect(),
        changed_categories: old.categories.iter().filter(|c| cats.get(&c.id).is_some_and(|n| n.name != c.name)).cloned().collect(),
        changed_channels: old.channels.iter().filter(|c| chans.get(&c.id).is_some_and(|n| !c.same(n, &valid_rules(c, &all_roles, members)))).cloned().collect(),
        settings,
        kept_roles: now.roles.iter().filter(|r| !old.roles.iter().any(|o| o.id == r.id)).map(|r| r.name.clone()).collect(),
        kept_channels: now.channels.iter().filter(|c| !old.channels.iter().any(|o| o.id == c.id)).map(|c| c.name.clone()).collect(),
    }
}

async fn preview(State(st): State<AppState>, u: AuthUser, Path((id, bid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    require_owner(&st, id, u.id).await?;
    let mut tx = st.db.begin().await?;
    let old = load(&mut tx, id, bid).await?;
    let now = snapshot(&mut tx, id).await?;
    let m = members(&mut tx, id, &old).await?;
    let d = diff(&old, &now, &m);
    let names: Vec<&str> =
        d.changed_channels.iter().map(|c| c.name.as_str()).chain(d.changed_categories.iter().map(|c| c.name.as_str())).chain(d.changed_roles.iter().map(|r| r.name.as_str())).collect();
    Ok(Json(json!({
        "channels": d.channels.iter().map(|c| &c.name).collect::<Vec<_>>(),
        "categories": d.categories.iter().map(|c| &c.name).collect::<Vec<_>>(),
        "roles": d.roles.iter().map(|r| &r.name).collect::<Vec<_>>(),
        "names": names, "settings": d.settings, "kept_channels": d.kept_channels, "kept_roles": d.kept_roles,
    })))
}

#[derive(Deserialize)]
struct RestoreReq {
    channels: bool,
    roles: bool,
    names: bool,
    settings: bool,
}

async fn put_rules(tx: &mut Transaction<'_, Postgres>, cid: i64, rules: HashSet<Rule>) -> ApiResult<()> {
    sqlx::query("DELETE FROM channel_overwrites WHERE channel_id = $1").bind(cid).execute(&mut **tx).await?;
    for (kind, target, allow, deny) in rules {
        let allow = allow & perm::ALL & !perm::ADMINISTRATOR;
        sqlx::query("INSERT INTO channel_overwrites (channel_id, kind, target_id, allow, deny) VALUES ($1,$2,$3,$4,$5)")
            .bind(cid)
            .bind(kind)
            .bind(target)
            .bind(allow)
            .bind(deny & perm::ALL & !perm::ADMINISTRATOR & !allow)
            .execute(&mut **tx)
            .await?;
    }
    Ok(())
}

async fn restore(State(st): State<AppState>, u: AuthUser, Path((id, bid)): Path<(i64, i64)>, Json(r): Json<RestoreReq>) -> ApiResult<Json<Value>> {
    require_owner(&st, id, u.id).await?;
    st.actions.check(&st.db, u.id, "backup")?;
    let mut tx = st.db.begin().await?;
    lock(&mut tx, id).await?;
    let old = load(&mut tx, id, bid).await?;
    let now = snapshot(&mut tx, id).await?;
    let m = members(&mut tx, id, &old).await?;
    let d = diff(&old, &now, &m);
    // Limites habituelles d'un serveur.
    let (nc, nr): (i64, i64) = sqlx::query_as("SELECT (SELECT count(*) FROM channels WHERE server_id = $1 AND kind <> 'thread'), (SELECT count(*) FROM roles WHERE server_id = $1)").bind(id).fetch_one(&mut *tx).await?;
    if r.channels && nc + d.channels.len() as i64 > 1000 || r.roles && nr + d.roles.len() as i64 > 500 {
        return Err(AppError::bad_request("Le serveur dépasserait 1 000 salons ou 500 rôles : supprimez-en d'abord"));
    }
    store(&mut tx, id, "Avant la restauration", false, Some(u.id), Some(bid)).await?;
    let mut roles: HashSet<i64> = now.roles.iter().map(|x| x.id).collect();
    let mut cats: HashSet<i64> = now.categories.iter().map(|x| x.id).collect();
    if r.roles {
        for x in &d.roles {
            sqlx::query("INSERT INTO roles (id, server_id, name, color, icon, icon_url, permissions, position, hoist) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)")
                .bind(x.id)
                .bind(id)
                .bind(&x.name)
                .bind(&x.color)
                .bind(&x.icon)
                .bind(&x.icon_url)
                .bind(x.permissions & perm::ALL)
                .bind(x.position)
                .bind(x.hoist)
                .execute(&mut *tx)
                .await?;
            roles.insert(x.id);
        }
    }
    if r.channels {
        for x in &d.categories {
            sqlx::query("INSERT INTO categories (id, server_id, name, position) VALUES ($1,$2,$3,$4)").bind(x.id).bind(id).bind(&x.name).bind(x.position).execute(&mut *tx).await?;
            cats.insert(x.id);
        }
        for x in &d.channels {
            sqlx::query(
                "INSERT INTO channels (id, server_id, category_id, kind, name, topic, position, slowmode, emoji, forum_tags, temp_creator, date_jump, gallery, followable, counter, counter_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, CASE WHEN $15::jsonb IS NULL THEN NULL ELSE now() END)",
            )
            .bind(x.id)
            .bind(id)
            .bind(x.category_id.filter(|c| cats.contains(c)))
            .bind(&x.kind)
            .bind(&x.name)
            .bind(&x.topic)
            .bind(x.position)
            .bind(x.slowmode)
            .bind(&x.emoji)
            .bind(&x.forum_tags)
            .bind(x.temp_creator)
            .bind(x.date_jump)
            .bind(x.gallery)
            .bind(x.followable)
            .bind(&x.counter)
            .execute(&mut *tx)
            .await?;
            sqlx::query("INSERT INTO project_columns (channel_id, name, position, done) SELECT $1, k->>'name', (k->>'position')::int, (k->>'done')::boolean FROM jsonb_array_elements($2) k")
                .bind(x.id)
                .bind(&x.columns)
                .execute(&mut *tx)
                .await?;
            put_rules(&mut tx, x.id, valid_rules(x, &roles, &m)).await?;
        }
    }
    if r.names {
        for x in &d.changed_roles {
            sqlx::query("UPDATE roles SET name = $2, color = $3, icon = $4, icon_url = $5, permissions = $6, hoist = $7 WHERE id = $1")
                .bind(x.id)
                .bind(&x.name)
                .bind(&x.color)
                .bind(&x.icon)
                .bind(&x.icon_url)
                .bind(x.permissions & perm::ALL)
                .bind(x.hoist)
                .execute(&mut *tx)
                .await?;
        }
        for x in &d.changed_categories {
            sqlx::query("UPDATE categories SET name = $2 WHERE id = $1").bind(x.id).bind(&x.name).execute(&mut *tx).await?;
        }
        for x in &d.changed_channels {
            // Catégorie supprimée et pas recréée : le salon reste où il est.
            let move_it = x.category_id.is_none_or(|c| cats.contains(&c));
            sqlx::query(
                "UPDATE channels SET name = $2, topic = $3, slowmode = $4, emoji = $5, forum_tags = $6, temp_creator = $7, date_jump = $8, gallery = $9, followable = $10, counter = $11,
                    category_id = CASE WHEN $12 THEN $13 ELSE category_id END WHERE id = $1",
            )
            .bind(x.id)
            .bind(&x.name)
            .bind(&x.topic)
            .bind(x.slowmode)
            .bind(&x.emoji)
            .bind(&x.forum_tags)
            .bind(x.temp_creator)
            .bind(x.date_jump)
            .bind(x.gallery)
            .bind(x.followable)
            .bind(&x.counter)
            .bind(move_it)
            .bind(x.category_id)
            .execute(&mut *tx)
            .await?;
            put_rules(&mut tx, x.id, valid_rules(x, &roles, &m)).await?;
        }
    }
    if r.settings && !d.settings.is_empty() {
        let s = &old.server;
        sqlx::query("UPDATE servers SET name = $2, description = $3, rules = $4, tags = $5, welcome_message = $6, icon_url = $7, banner_url = $8 WHERE id = $1")
            .bind(id)
            .bind(&s.name)
            .bind(&s.description)
            .bind(&s.rules)
            .bind(&s.tags)
            .bind(&s.welcome_message)
            .bind(&s.icon_url)
            .bind(&s.banner_url)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    audit(&st, id, u.id, "backup_restore", "server", Some(id), json!({"backup": bid, "channels": r.channels, "roles": r.roles, "names": r.names, "settings": r.settings})).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(json!({"ok": true})))
}

// ------------------------------------------------------------------ Copie du dimanche

/// Le dimanche à 3 h (heure de Paris), ou dès que le serveur Zouplin est revenu en ligne après cette heure.
pub async fn tick(st: &AppState) {
    let due: Vec<i64> = sqlx::query_scalar(
        "WITH w AS (SELECT (date_trunc('week', (now() AT TIME ZONE 'Europe/Paris') + interval '21 hours') - interval '21 hours') AT TIME ZONE 'Europe/Paris' AS last)
         UPDATE servers SET backup_auto_at = now() WHERE id IN (SELECT s.id FROM servers s, w WHERE s.backup_auto AND s.created_at < w.last AND (s.backup_auto_at IS NULL OR s.backup_auto_at < w.last) ORDER BY s.id LIMIT 20)
         RETURNING id",
    )
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    for id in due {
        let done: ApiResult<()> = async {
            let mut tx = st.db.begin().await?;
            lock(&mut tx, id).await?;
            store(&mut tx, id, "Copie automatique", true, None, None).await?;
            tx.commit().await?;
            Ok(())
        }
        .await;
        if let Err(e) = done {
            tracing::warn!(id, "sauvegarde automatique : {e:?}");
        }
    }
}
