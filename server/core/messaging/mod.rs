//! Messagerie : conversations privées et groupes (E2EE), salons de serveur, fils de discussion,
//! réactions, épingles, signets, messages programmés, sondages, suppression programmée,
//! mentions (`@pseudo`, `<@ID>`), indicateurs d'écriture et de lecture, recherche.

use axum::{
    extract::{Path, Query, State},
    routing::{delete, get, post, put},
    Json, Router,
};
use chrono::{DateTime, Utc};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::atomic::Ordering;
use uuid::Uuid;

mod checklists;
mod dates;
pub mod capsules;
pub mod drafts;
pub mod files;
pub mod repeats;
pub mod view_once;

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    notifications::{event, notify},
    security,
    servers::{self, perm},
    state::AppState,
    users::{self, MINI_USER_SQL},
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .merge(checklists::routes())
        .merge(dates::routes())
        .merge(view_once::routes())
        .merge(drafts::routes())
        .merge(repeats::routes())
        .merge(files::routes())
        .route("/channels", get(list_private_channels))
        .route("/channels/dm", post(open_dm))
        .route("/channels/groups", post(create_group))
        .route("/channels/{id}", get(get_channel).patch(update_group))
        .route("/channels/{id}/members", post(add_group_member))
        .route("/channels/{id}/members/{uid}", delete(remove_group_member))
        .route("/channels/{id}/messages", get(list_messages).post(send_message))
        .route("/channels/{id}/gallery", get(gallery))
        .route("/channels/{id}/messages/{mid}", axum::routing::patch(edit_message).delete(delete_message))
        .route("/channels/{id}/messages/{mid}/reactions", get(list_reactions))
        .route("/channels/{id}/messages/{mid}/reactions/{emoji}", put(add_reaction).delete(remove_reaction))
        .route("/channels/{id}/messages/{mid}/reactions/{emoji}/{uid}", delete(remove_user_reaction))
        .route("/channels/{id}/messages/{mid}/thread", post(create_thread))
        .route("/channels/{id}/threads", get(list_threads))
        .route("/channels/{id}/thread", axum::routing::patch(update_thread))
        .route("/channels/{id}/pins", get(list_pins))
        .route("/channels/{id}/pins/{mid}", put(pin).delete(unpin))
        .route("/channels/{id}/search", get(search))
        .route("/channels/{id}/typing", post(typing))
        .route("/channels/{id}/read", post(mark_read))
        .route("/channels/{id}/read-states", get(read_states))
        .route("/channels/{id}/scheduled", post(schedule_message))
        .route("/channels/{id}/polls", post(create_poll))
        .route("/polls/{id}/vote", post(vote_poll))
        .route("/polls/{id}/votes", get(poll_voters))
        .route("/polls/{id}/close", post(close_poll))
        .route("/polls/{id}/reopen", post(reopen_poll))
        .route("/me/scheduled", get(list_scheduled))
        .route("/me/scheduled/{id}", delete(delete_scheduled).patch(edit_scheduled))
        .route("/me/scheduled/{id}/send", post(send_scheduled_now))
        .route("/me/bookmarks", get(list_bookmarks))
        .route("/me/bookmarks/{mid}", put(add_bookmark).delete(remove_bookmark))
}

const PRIVATE_PERMS: i64 = perm::VIEW_CHANNELS
    | perm::SEND_MESSAGES
    | perm::ATTACH_FILES
    | perm::ADD_REACTIONS
    | perm::CREATE_THREADS
    | perm::PIN_MESSAGES
    | perm::CONNECT
    | perm::SPEAK
    | perm::VIDEO;

// ------------------------------------------------------------------ Contexte d'accès à un salon

pub struct ChannelCtx {
    pub id: i64,
    pub kind: String,
    pub server_id: Option<i64>,
    /// Salon racine (le parent pour un fil de discussion).
    pub root_id: i64,
    pub root_kind: String,
    pub perms: i64,
    pub e2ee: bool,
    pub locked_until: Option<DateTime<Utc>>,
    /// Salon de ticket : seul son auteur et la modération y ont accès.
    /// Auteur du ticket ; -1 si son compte a été supprimé (le salon reste un ticket privé).
    pub ticket_owner: Option<i64>,
    /// Salon (ou salon parent d'un fil) avec des accès réservés : seuls certains membres le voient.
    pub restricted: bool,
    /// Discussion fermée (durée sans message écoulée, ou fermée à la main) : lecture seule.
    pub closed: bool,
}

impl ChannelCtx {
    pub fn can(&self, p: i64) -> bool {
        self.perms & p == p
    }
    pub fn is_private(&self) -> bool {
        self.server_id.is_none()
    }
}

pub async fn channel_ctx(st: &AppState, user_id: i64, channel_id: i64) -> ApiResult<ChannelCtx> {
    let row: Option<(String, Option<i64>, Option<i64>, bool, Option<DateTime<Utc>>, Option<i64>, bool)> =
        sqlx::query_as("SELECT kind, server_id, parent_channel_id, e2ee, locked_until, CASE WHEN is_ticket THEN COALESCE(ticket_owner, -1) END, closed_at IS NOT NULL FROM channels WHERE id = $1")
            .bind(channel_id)
            .fetch_optional(&st.db)
            .await?;
    let (kind, server_id, parent, e2ee, mut locked, mut ticket_owner, closed) = row.ok_or_else(|| AppError::not_found("Salon introuvable"))?;
    if kind == "counter" {
        return Err(AppError::forbidden("Un compteur ne s'ouvre pas"));
    }
    let root_id = parent.unwrap_or(channel_id);
    let root_kind = if parent.is_some() {
        let (k, l, t): (String, Option<DateTime<Utc>>, Option<i64>) =
            sqlx::query_as("SELECT kind, locked_until, CASE WHEN is_ticket THEN COALESCE(ticket_owner, -1) END FROM channels WHERE id = $1").bind(root_id).fetch_one(&st.db).await?;
        locked = locked.max(l);
        ticket_owner = ticket_owner.or(t);
        k
    } else {
        kind.clone()
    };
    // Un fil hérite des permissions de son salon (dérogations comprises).
    let mut restricted = false;
    let perms = if let Some(sid) = server_id {
        let mut p = servers::member_perms(st, sid, user_id).await?.ok_or_else(|| AppError::forbidden("Accès refusé à ce salon"))?;
        if servers::has_overwrites(st, root_id).await? {
            restricted = true;
            p = servers::channel_perms(st, sid, root_id, user_id).await?;
        }
        if p & perm::VIEW_CHANNELS == 0 {
            return Err(AppError::forbidden("Accès refusé à ce salon"));
        }
        // Ticket : seulement son auteur, le créateur du serveur et les rôles choisis pour les tickets.
        if ticket_owner.is_some_and(|o| o != user_id) && !crate::bots::ticket_staff(st, sid, user_id).await? {
            return Err(AppError::forbidden("Accès refusé à ce salon"));
        }
        p
    } else {
        let (member,): (bool,) = sqlx::query_as("SELECT EXISTS(SELECT 1 FROM channel_members WHERE channel_id = $1 AND user_id = $2)")
            .bind(root_id)
            .bind(user_id)
            .fetch_one(&st.db)
            .await?;
        if !member {
            return Err(AppError::forbidden("Vous ne faites pas partie de cette conversation"));
        }
        PRIVATE_PERMS
    };
    Ok(ChannelCtx { id: channel_id, kind, server_id, root_id, root_kind, perms, e2ee, locked_until: locked, ticket_owner, restricted, closed })
}

/// Utilisateurs devant recevoir les événements d'un salon.
pub async fn recipients(st: &AppState, ctx: &ChannelCtx) -> ApiResult<Vec<i64>> {
    if let (Some(sid), Some(owner)) = (ctx.server_id, ctx.ticket_owner) {
        return crate::bots::ticket_audience(st, sid, owner).await;
    }
    Ok(match ctx.server_id {
        Some(sid) => servers::channel_audience(st, sid, ctx.restricted.then_some(ctx.root_id)).await?,
        None => sqlx::query_scalar("SELECT user_id FROM channel_members WHERE channel_id = $1").bind(ctx.root_id).fetch_all(&st.db).await?,
    })
}

pub async fn emit(st: &AppState, ctx: &ChannelCtx, ev: Value) {
    if let Ok(ids) = recipients(st, ctx).await {
        st.hub.send_users(&ids, &ev);
        if let Some(sid) = ctx.server_id {
            crate::features::botapi::forward_events(st, sid, Some(&ids), &ev);
        }
    }
}

// ------------------------------------------------------------------ Représentation JSON d'un message

/// Paramètre `$1` = identifiant du lecteur.
fn hydrate_sql() -> String {
    let items = checklists::items_sql();
    format!(
        "to_jsonb(m) || jsonb_build_object(
        'author', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = m.author_id),
        'reactions', (SELECT coalesce(jsonb_agg(jsonb_build_object('emoji', r.emoji, 'count', r.c, 'me', r.me) ORDER BY r.f), '[]'::jsonb)
                      FROM (SELECT emoji, count(*) AS c, bool_or(user_id = $1) AS me, min(created_at) AS f
                            FROM reactions WHERE message_id = m.id GROUP BY emoji) r),
        'reply_to', (SELECT jsonb_build_object('id', p.id, 'author_id', p.author_id, 'content', left(p.content, CASE WHEN p.encrypted THEN 200000 ELSE 300 END),
                       'encrypted', p.encrypted, 'kind', p.kind, 'author', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = p.author_id))
                     FROM messages p WHERE p.id = m.reply_to_id),
        'poll', (SELECT jsonb_build_object('id', p.id, 'question', p.question, 'options', p.options, 'multiple', p.multiple, 'ends_at', p.ends_at,
                    'author_id', p.author_id, 'anonymous', p.anonymous, 'hide_results', p.hide_results, 'closed_at', p.closed_at, 'closed_by', p.closed_by,
                    'counts', CASE WHEN p.hide_results AND p.closed_at IS NULL
                                        AND NOT EXISTS (SELECT 1 FROM poll_votes v WHERE v.poll_id = p.id AND v.user_id = $1) THEN NULL
                               ELSE (SELECT coalesce(jsonb_object_agg(x.option_index::text, x.c), '{{}}'::jsonb)
                               FROM (SELECT option_index, count(*) AS c FROM poll_votes WHERE poll_id = p.id GROUP BY option_index) x) END,
                    'total_voters', (SELECT count(DISTINCT user_id) FROM poll_votes WHERE poll_id = p.id),
                    'my_votes', (SELECT coalesce(jsonb_agg(option_index), '[]'::jsonb) FROM poll_votes WHERE poll_id = p.id AND user_id = $1),
                    'source', CASE WHEN m.kind = 'system' THEN
                        (SELECT jsonb_build_object('id', s.id, 'author_id', s.author_id, 'encrypted', s.encrypted, 'content', CASE WHEN s.encrypted THEN s.content END)
                         FROM messages s WHERE s.poll_id = p.id AND s.kind = 'poll' LIMIT 1) END)
                 FROM polls p WHERE p.id = m.poll_id),
        'checklist', (SELECT jsonb_build_object('id', c.id, 'title', c.title, 'author_id', c.author_id, 'open_add', c.open_add, 'items', {items}) FROM checklists c WHERE c.id = m.checklist_id),
        'view_once', CASE WHEN m.kind = 'view_once' THEN jsonb_build_object(
            'erased_at', (SELECT coalesce(f.erased_at, CASE WHEN f.expires_at <= now() THEN f.expires_at END) FROM view_once_files f WHERE f.message_id = m.id),
            'opened_at', (SELECT o.opened_at FROM view_once_opens o WHERE o.message_id = m.id AND o.user_id = $1),
            'total', (SELECT count(*) FROM view_once_opens o WHERE o.message_id = m.id),
            'views', CASE WHEN m.author_id = $1 THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('user_id', o.user_id, 'at', o.opened_at) ORDER BY o.opened_at), '[]'::jsonb)
                      FROM view_once_opens o WHERE o.message_id = m.id AND o.opened_at IS NOT NULL) END) END,
        'capsule', CASE WHEN m.kind = 'capsule' THEN (SELECT jsonb_build_object('open_at', k.open_at, 'opened_at', k.opened_at,
            'key', CASE WHEN k.opened_at IS NOT NULL THEN k.key_half END, 'files', jsonb_array_length(k.attachments)) FROM capsules k WHERE k.message_id = m.id) END,
        'sticker', (SELECT to_jsonb(e) FROM emojis e WHERE e.id = m.sticker_id),
        'thread', (SELECT {THREAD_CARD_SQL} FROM channels t WHERE t.id = m.thread_id),
        'bookmarked', EXISTS(SELECT 1 FROM bookmarks b WHERE b.message_id = m.id AND b.user_id = $1)
    )"
    )
}

static HYDRATE: Lazy<String> = Lazy::new(hydrate_sql);

pub async fn load_message(st: &AppState, viewer: i64, id: i64) -> ApiResult<Value> {
    let sql = format!("SELECT {} FROM messages m WHERE m.id = $2", *HYDRATE);
    Ok(sqlx::query_scalar(&sql).bind(viewer).bind(id).fetch_one(&st.db).await?)
}

// ------------------------------------------------------------------ Création de message

#[derive(Default)]
pub struct NewMessage {
    pub content: String,
    pub encrypted: bool,
    /// Vide : message ordinaire.
    pub kind: String,
    pub reply_to_id: Option<i64>,
    pub attachments: Vec<Value>,
    pub mentions: Vec<i64>,
    pub poll_id: Option<i64>,
    pub checklist_id: Option<i64>,
    /// Photo à vue unique déjà envoyée et réservée (`view_once::claim`).
    pub view_once: Option<Uuid>,
    pub sticker_id: Option<i64>,
    pub expires_in: Option<i64>,
    pub nonce: Option<String>,
    /// Boutons et menus (messages de bots uniquement).
    pub components: Option<Value>,
    /// Capsule temporelle : le contenu reste caché jusqu'à sa date.
    pub capsule: Option<capsules::Capsule>,
}

static MENTION_ID: Lazy<Regex> = Lazy::new(|| Regex::new(r"<@(\d{1,18})>").unwrap());
static MENTION_ROLE: Lazy<Regex> = Lazy::new(|| Regex::new(r"<@&(\d{1,18})>").unwrap());
static MENTION_NAME: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?:^|[\s(])@([A-Za-z0-9_.]{2,32})").unwrap());

/// Photo ou vidéo envoyée en clair.
fn is_visual(a: &Value) -> bool {
    a["mime"].as_str().is_some_and(|m| m.starts_with("image/") || m.starts_with("video/"))
}

fn validate_attachments(list: &[Value]) -> ApiResult<()> {
    if list.len() > 10 {
        return Err(AppError::bad_request("10 pièces jointes maximum"));
    }
    for a in list {
        let url = a["url"].as_str().unwrap_or("");
        let gif_host = url::Url::parse(url)
            .ok()
            .filter(|u| u.scheme() == "https")
            .and_then(|u| u.host_str().map(str::to_string))
            .is_some_and(|h| h == "media.tenor.com" || h == crate::media::KLIPY_HOST || h.ends_with(".giphy.com"));
        if !crate::media::is_own(url) && !gif_host {
            return Err(AppError::bad_request("Pièce jointe invalide"));
        }
        if a.to_string().len() > 4096 {
            return Err(AppError::bad_request("Métadonnées de pièce jointe trop volumineuses"));
        }
    }
    Ok(())
}

/// Règles communes à toute écriture d'un membre dans un serveur (message, édition, fil, réaction,
/// note, prise de parole) : pas d'exclusion temporaire en cours et règles du serveur acceptées.
pub async fn server_write_guard(st: &AppState, sid: i64, user_id: i64) -> ApiResult<()> {
    let row: Option<(bool, Option<DateTime<Utc>>)> = sqlx::query_as(
        "SELECT s.rules <> '' AND NOT m.accepted_rules AND s.owner_id <> $2, CASE WHEN m.timeout_until > now() AND s.owner_id <> $2 THEN m.timeout_until END
         FROM servers s JOIN server_members m ON m.server_id = s.id AND m.user_id = $2 WHERE s.id = $1",
    )
    .bind(sid)
    .bind(user_id)
    .fetch_optional(&st.db)
    .await?;
    let (must_accept, timeout_until) = row.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    if let Some(until) = timeout_until {
        return Err(AppError::forbidden(format!("Vous êtes exclu temporairement de ce serveur jusqu'au {}", until.format("%d/%m à %H:%M UTC"))));
    }
    if must_accept {
        return Err(AppError::forbidden("Acceptez d'abord les règles du serveur"));
    }
    Ok(())
}

/// Salon où l'auteur d'une action peut faire publier une annonce système : un salon de ce serveur
/// qu'il voit et où il peut écrire (dérogations, fils et tickets compris). `None` sinon.
pub async fn announce_channel(st: &AppState, sid: i64, cid: Option<i64>, user_id: i64) -> Option<i64> {
    let cid = cid?;
    let ctx = channel_ctx(st, user_id, cid).await.ok()?;
    (ctx.server_id == Some(sid) && ctx.can(perm::SEND_MESSAGES) && !matches!(ctx.kind.as_str(), "voice" | "stage" | "note" | "project" | "sheet" | "cards" | "counter")).then_some(cid)
}

/// Exclusion temporaire en cours sur ce serveur (le créateur du serveur n'est jamais exclu).
pub async fn timed_out(st: &AppState, sid: i64, user_id: i64) -> bool {
    sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM server_members m JOIN servers s ON s.id = m.server_id
         WHERE m.server_id = $1 AND m.user_id = $2 AND m.timeout_until > now() AND s.owner_id <> $2)",
    )
    .bind(sid)
    .bind(user_id)
    .fetch_one(&st.db)
    .await
    .unwrap_or(false)
}

/// Gel de flamme en cours (l'Owner en est exempté).
fn check_locked(ctx: &ChannelCtx, user: &AuthUser) -> ApiResult<()> {
    if ctx.closed {
        return Err(AppError::locked("Discussion fermée : rouvrez-la pour y écrire".to_string()));
    }
    if let Some(until) = ctx.locked_until {
        if until > Utc::now() && !user.is_owner() {
            return Err(AppError::locked(format!(
                "Conversation gelée suite à la perte d'une flamme — déblocage le {}",
                until.format("%d/%m à %H:%M UTC")
            )));
        }
    }
    Ok(())
}

/// Droit d'écrire dans un salon, hors envoi de message (ligne ajoutée à une liste, photo à vue unique).
pub(crate) async fn can_write(st: &AppState, user: &AuthUser, ctx: &ChannelCtx) -> ApiResult<()> {
    if !ctx.can(perm::SEND_MESSAGES) || (ctx.root_kind == "announcement" && !ctx.can(perm::MANAGE_MESSAGES)) {
        return Err(AppError::forbidden("Vous ne pouvez pas écrire dans ce salon"));
    }
    check_locked(ctx, user)?;
    if let Some(sid) = ctx.server_id {
        server_write_guard(st, sid, user.id).await?;
        crate::features::plus::check_verification(st, sid, user.id).await?;
    } else if ctx.root_kind == "dm" {
        let other: Option<i64> =
            sqlx::query_scalar("SELECT user_id FROM channel_members WHERE channel_id = $1 AND user_id <> $2").bind(ctx.root_id).bind(user.id).fetch_optional(&st.db).await?;
        if let Some(o) = other {
            if users::is_blocked(st, user.id, o).await? {
                return Err(AppError::forbidden("Impossible d'écrire à cet utilisateur"));
            }
        }
    }
    Ok(())
}

static TOKEN_FWD: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)^\[\[fwd:(\d{1,18}):(\d{1,18})\]\]\n?(.*)$").unwrap());
static TOKEN_ROLL: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\[\[roll:(\d{1,4}):\d{1,4}\]\]$").unwrap());
static TOKEN_FLIP: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\[\[flip:(?:heads|tails)\]\]$").unwrap());
static TOKEN_ACTION: Lazy<Regex> = Lazy::new(|| Regex::new(r#"^\[\[action:\w+:\d{1,18}:(?:https://[^\s\]"<>]*)?\]\]$"#).unwrap());
static TOKEN_ANY: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\[\[(?:[a-z-]+:|rolemenu\]\])").unwrap());

/// Texte sans les blancs du début, comme le lit un navigateur (U+FEFF compris).
fn skip_blank(text: &str) -> &str {
    text.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{FEFF}')
}

/// Jeton de carte (« [[mod:…]] », « [[roll:…]] »…) neutralisé ; tout autre texte est inchangé.
fn neutral_token(text: &str) -> String {
    if TOKEN_ANY.is_match(skip_blank(text)) {
        crate::webhooks::neutralize_tokens(text)
    } else {
        text.to_string()
    }
}

/// Un membre ne choisit pas le contenu des cartes : dés et pile ou face sont tirés ici, l'auteur d'un
/// transfert n'est gardé que si le message d'origine existe et lui est visible, le reste est neutralisé.
async fn checked_tokens(st: &AppState, user: &AuthUser, text: &str, has_files: bool) -> ApiResult<String> {
    use rand::Rng;
    let t = skip_blank(text).trim_end_matches(|c: char| c.is_whitespace() || c == '\u{FEFF}');
    if !t.starts_with("[[") {
        return Ok(text.to_string());
    }
    if let Some(c) = TOKEN_ROLL.captures(t) {
        let faces = c[1].parse::<u32>().unwrap_or(6).clamp(2, 1000);
        return Ok(format!("[[roll:{faces}:{}]]", rand::thread_rng().gen_range(1..=faces)));
    }
    if TOKEN_FLIP.is_match(t) {
        return Ok(format!("[[flip:{}]]", if rand::thread_rng().gen_bool(0.5) { "heads" } else { "tails" }));
    }
    if TOKEN_ACTION.is_match(t) {
        return Ok(t.to_string());
    }
    if let Some(c) = TOKEN_FWD.captures(t) {
        let (author, source): (i64, i64) = (c[1].parse().unwrap_or(0), c[2].parse().unwrap_or(0));
        let body = c[3].trim();
        let genuine = source > 0
            && (!body.is_empty() || has_files)
            && channel_ctx(st, user.id, source).await.is_ok()
            && sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE channel_id = $1 AND coalesce(author_id, 0) = $2 AND NOT encrypted AND kind <> 'system'
                    AND CASE WHEN $3 = '' THEN jsonb_array_length(attachments) > 0
                        ELSE btrim(content, E' \\n\\r\\t') = $3 OR (left(content, 6) = '[[fwd:' AND right(btrim(content, E' \\n\\r\\t'), length($3)) = $3) END)",
            )
            .bind(source)
            .bind(author)
            .bind(body)
            .fetch_one(&st.db)
            .await?;
        // Origine non vérifiable (conversation privée, texte modifié) : « Transféré », sans nom ni salon.
        let (head, rest) = if genuine { (format!("[[fwd:{author}:{source}]]"), body.to_string()) } else { ("[[fwd:0:0]]".into(), neutral_token(body)) };
        return Ok(if rest.is_empty() { head } else { format!("{head}\n{rest}") });
    }
    Ok(neutral_token(text))
}

/// Édition : le jeton déjà vérifié à l'envoi peut rester, un nouveau est neutralisé.
fn edited_tokens(old: &str, new: &str) -> String {
    if !TOKEN_ANY.is_match(skip_blank(new)) || new.trim() == old.trim() {
        return new.to_string();
    }
    if let (true, Some(end)) = (old.starts_with("[[fwd:"), old.find("]]")) {
        if let Some(rest) = new.trim_start().strip_prefix(&old[..end + 2]) {
            return format!("{}\n{}", &old[..end + 2], neutral_token(skip_blank(rest)));
        }
    }
    neutral_token(new)
}

pub async fn create_message(st: &AppState, user: &AuthUser, ctx: &ChannelCtx, mut m: NewMessage, check_spam: bool) -> ApiResult<Value> {
    if m.kind.is_empty() {
        m.kind = "default".into();
    }
    if !ctx.can(perm::SEND_MESSAGES) {
        return Err(AppError::forbidden("Vous ne pouvez pas écrire dans ce salon"));
    }
    if ctx.kind == "voice" || ctx.kind == "stage" {
        return Err(AppError::bad_request("Salon vocal : pas de messages texte"));
    }
    if ctx.kind == "note" {
        return Err(AppError::bad_request("Salon de notes : utilisez l'éditeur de la note"));
    }
    if ctx.kind == "sheet" || ctx.kind == "cards" {
        return Err(AppError::bad_request("Ce salon ne reçoit pas de messages"));
    }
    if ctx.kind == "project" {
        return Err(AppError::bad_request("Salon de projet : pas de messages, seulement des tâches"));
    }
    if ctx.root_kind == "announcement" && !ctx.can(perm::MANAGE_MESSAGES) {
        return Err(AppError::forbidden("Seule l'équipe peut publier dans ce salon d'annonces"));
    }
    // Galerie : une photo ou une vidéo par message (les réponses se font dans une discussion).
    if ctx.kind == "text" && ctx.server_id.is_some() && m.kind != "system" && !m.attachments.iter().any(is_visual) {
        let gallery: bool = sqlx::query_scalar("SELECT gallery FROM channels WHERE id = $1").bind(ctx.id).fetch_one(&st.db).await?;
        if gallery {
            return Err(AppError::bad_request("Salon galerie : ajoutez une photo ou une vidéo"));
        }
    }
    // Mode lent : délai minimal entre deux messages d'un même membre (l'équipe en est exemptée).
    let calm = servers::calm::write_guard(st, ctx).await?;
    if ctx.server_id.is_some() && !ctx.can(perm::MANAGE_MESSAGES) && !user.is_owner() {
        let wait: Option<i64> = sqlx::query_scalar(
            "SELECT (greatest(c.slowmode, $3) - EXTRACT(EPOCH FROM now() - m.created_at))::bigint
             FROM channels c
             JOIN LATERAL (SELECT created_at FROM messages WHERE channel_id = c.id AND author_id = $2 ORDER BY created_at DESC LIMIT 1) m ON TRUE
             WHERE c.id = $1 AND greatest(c.slowmode, $3) > 0",
        )
        .bind(ctx.id)
        .bind(user.id)
        .bind(calm)
        .fetch_optional(&st.db)
        .await?
        .flatten();
        if let Some(w) = wait.filter(|w| *w > 0) {
            return Err(AppError::too_many(format!("Mode lent : patientez encore {w} s")));
        }
    }
    // Blocage de flamme (immunité de l'Owner)
    check_locked(ctx, user)?;
    if let Some(sid) = ctx.server_id {
        server_write_guard(st, sid, user.id).await?;
    } else if ctx.root_kind == "dm" {
        let other: Option<i64> = sqlx::query_scalar("SELECT user_id FROM channel_members WHERE channel_id = $1 AND user_id <> $2")
            .bind(ctx.root_id)
            .bind(user.id)
            .fetch_optional(&st.db)
            .await?;
        if let Some(o) = other {
            if users::is_blocked(st, user.id, o).await? {
                return Err(AppError::forbidden("Impossible d'envoyer un message à cet utilisateur"));
            }
        }
    }
    if ctx.e2ee != m.encrypted && m.kind != "system" {
        return Err(AppError::bad_request(if ctx.e2ee {
            "Cette conversation est chiffrée de bout en bout : le message doit être chiffré par le client"
        } else {
            "Ce salon n'est pas chiffré"
        }));
    }
    let max_len = if m.encrypted { 400_000 } else { 4000 };
    if m.content.chars().count() > max_len {
        return Err(AppError::bad_request("Message trop long (4 000 caractères max)"));
    }
    // Cartes « joueurs » et « dates » : le jeton vient du serveur, l'API d'envoi refuse ces types.
    if !matches!(m.kind.as_str(), "system" | "players" | "dates" | "tournament" | "form") && !m.encrypted {
        m.content = checked_tokens(st, user, &m.content, !m.attachments.is_empty()).await?;
    }
    if m.content.trim().is_empty() && m.attachments.is_empty() && m.sticker_id.is_none() && m.poll_id.is_none() && m.checklist_id.is_none() && m.components.is_none() {
        return Err(AppError::bad_request("Message vide"));
    }
    if !m.attachments.is_empty() && !ctx.can(perm::ATTACH_FILES) {
        return Err(AppError::forbidden("Vous ne pouvez pas envoyer de fichiers ici"));
    }
    validate_attachments(&m.attachments)?;
    if m.kind != "system" && !m.encrypted {
        crate::features::automod::check(st, user, ctx, &m.content).await?;
        crate::moderation::images::check(st, user, ctx, &m.attachments).await?;
    }
    if let Some(sid) = ctx.server_id {
        crate::features::plus::check_verification(st, sid, user.id).await?;
    }
    if check_spam {
        let sig = if m.encrypted { format!("enc:{}", m.attachments.len()) } else { m.content.clone() };
        let is_bot = m.components.is_some()
            || sqlx::query_scalar::<_, bool>("SELECT is_bot FROM users WHERE id = $1").bind(user.id).fetch_one(&st.db).await.unwrap_or(false);
        if let Err(kind) = st.spam.check_with(user.id, if m.encrypted { "" } else { &sig }, is_bot) {
            security::log_event(&st.db, "spam_blocked", Some(user.id), "", json!({"kind": kind, "channel_id": ctx.id}));
            return Err(if kind == "flood" {
                AppError::too_many("Doucement ! Vous envoyez des messages trop rapidement.").retry(5, "messages")
            } else {
                AppError::too_many("Message répétitif bloqué par l'anti-spam.").retry(30, "messages:repeat")
            });
        }
    }

    // Capsule : le contenu, déjà vérifié, est mis de côté ; il n'apparaît nulle part avant sa date.
    let sealed = match m.capsule.take() {
        Some(c) => {
            capsules::check(st, user.id, ctx, &c).await?;
            let text = if m.encrypted { String::new() } else { std::mem::take(&mut m.content) };
            m.mentions.clear();
            Some((c, text, std::mem::take(&mut m.attachments)))
        }
        None => None,
    };

    // Mentions
    let mut mentions: Vec<i64> = Vec::new();
    let mut here = false;
    if m.encrypted {
        mentions = m.mentions.iter().copied().take(50).collect();
    } else {
        for c in MENTION_ID.captures_iter(&m.content) {
            if let Ok(id) = c[1].parse::<i64>() {
                mentions.push(id);
            }
        }
        let names: Vec<String> = MENTION_NAME.captures_iter(&m.content).map(|c| c[1].to_lowercase()).collect();
        here = names.iter().any(|n| n == "here") && ctx.can(perm::MENTION_EVERYONE);
        if names.iter().any(|n| n == "everyone") && ctx.can(perm::MENTION_EVERYONE) {
            mentions.push(-1);
        }
        if !names.is_empty() {
            let ids: Vec<i64> = sqlx::query_scalar("SELECT id FROM users WHERE lower(username) = ANY($1)").bind(&names).fetch_all(&st.db).await?;
            mentions.extend(ids);
        }
        // @rôle (<@&id>) : notifie les membres du rôle. Réservé à ceux qui peuvent mentionner @everyone.
        let role_ids: Vec<i64> = MENTION_ROLE.captures_iter(&m.content).filter_map(|c| c[1].parse().ok()).take(10).collect();
        if let (Some(sid), false) = (ctx.server_id, role_ids.is_empty()) {
            if ctx.can(perm::MENTION_EVERYONE) {
                let ids: Vec<i64> = sqlx::query_scalar(
                    "SELECT DISTINCT mr.user_id FROM member_roles mr JOIN roles r ON r.id = mr.role_id
                     WHERE r.server_id = $1 AND r.id = ANY($2) AND NOT r.is_default AND mr.user_id <> $3",
                )
                .bind(sid)
                .bind(&role_ids)
                .bind(user.id)
                .fetch_all(&st.db)
                .await?;
                mentions.extend(ids);
            }
        }
    }
    mentions.sort_unstable();
    mentions.dedup();
    let mut audience = recipients(st, ctx).await?;
    // Groupe privé : qui a bloqué l'auteur ne reçoit ni son message ni sa notification.
    if ctx.root_kind == "group" && m.kind != "system" {
        users::drop_blockers(st, user.id, &mut audience).await?;
    }
    // @here : seulement les membres connectés (et visibles) à cet instant.
    if !m.encrypted && here && !mentions.contains(&-1) {
        mentions.extend(audience.iter().copied().filter(|id| *id != user.id && st.hub.presence_of(*id) != "offline"));
        mentions.sort_unstable();
        mentions.dedup();
    }
    mentions.retain(|id| *id == -1 || audience.contains(id));

    let reply_author: Option<i64> = match m.reply_to_id {
        Some(rid) => sqlx::query_scalar::<_, Option<i64>>("SELECT author_id FROM messages WHERE id = $1 AND channel_id = $2")
            .bind(rid)
            .bind(ctx.id)
            .fetch_optional(&st.db)
            .await?
            .ok_or_else(|| AppError::bad_request("Message cité introuvable"))?,
        None => None,
    }
    // L'auteur cité n'est prévenu que s'il voit encore ce salon (sinon l'aperçu lui fuiterait).
    .filter(|a| audience.contains(a));

    let expires = m.expires_in.filter(|s| *s > 0).map(|s| Utc::now() + chrono::Duration::seconds(s.min(60 * 60 * 24 * 30)));
    // Bot Comptage : en dernier, le nombre est pris au moment de l'envoi.
    if let (Some(sid), true) = (ctx.server_id, m.kind != "system") {
        crate::bots::counting::before(st, sid, ctx.id, user.id, &m.content).await?;
    }
    let msg_image = m.attachments.iter().any(is_visual);
    let (id,): (i64,) = sqlx::query_as(
        "INSERT INTO messages (channel_id, author_id, content, encrypted, kind, reply_to_id, attachments, mentions, poll_id, sticker_id, expires_at, components, checklist_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id",
    )
    .bind(ctx.id)
    .bind(user.id)
    .bind(&m.content)
    .bind(m.encrypted)
    .bind(&m.kind)
    .bind(m.reply_to_id)
    .bind(Value::Array(m.attachments))
    .bind(&mentions)
    .bind(m.poll_id)
    .bind(m.sticker_id)
    .bind(expires)
    .bind(&m.components)
    .bind(m.checklist_id)
    .fetch_one(&st.db)
    .await?;
    if let Some((c, text, files)) = &sealed {
        capsules::attach(st, id, user.id, c, text, files).await?;
    }
    if let Some(fid) = m.view_once {
        view_once::attach(st, fid, id, user.id, &audience).await?;
    }

    st.messages_since_start.fetch_add(1, Ordering::Relaxed);
    let mut msg = load_message(st, user.id, id).await?;
    let mut out = msg.clone();
    // les champs propres au lecteur sont neutralisés pour la diffusion
    msg["bookmarked"] = json!(false);
    if let Some(rs) = msg["reactions"].as_array_mut() {
        rs.clear();
    }
    msg["nonce"] = json!(m.nonce);
    msg["server_id"] = json!(ctx.server_id);
    // Salons réservés et tickets exclus : leur contenu ne sort pas du serveur.
    if let (Some(sid), false) = (ctx.server_id, m.encrypted || m.kind == "system" || ctx.restricted || ctx.ticket_owner.is_some()) {
        crate::webhooks::dispatch(
            st,
            sid,
            "message_create",
            json!({"id": id, "channel_id": ctx.id, "content": m.content, "attachments": msg["attachments"], "author": msg["author"], "created_at": msg["created_at"]}),
        );
    }
    st.hub.send_users(&audience, &event("MESSAGE_CREATE", msg));
    out["nonce"] = json!(m.nonce);
    // Web Push pour les conversations privées. Le serveur ne peut pas lire le message : il joint
    // l'enveloppe chiffrée telle quelle, que seul l'appareil du destinataire saura déchiffrer
    // (service worker), et uniquement si l'utilisateur a activé « Aperçu du contenu ».
    if ctx.server_id.is_none() && m.kind != "system" {
        let others: Vec<i64> = audience.iter().copied().filter(|u| *u != user.id).collect();
        let (name, sender_jwk, avatar): (Option<String>, Option<String>, Option<String>) =
            sqlx::query_as("SELECT coalesce(display_name, username), e2ee_public_key, avatar_url FROM users WHERE id = $1")
                .bind(user.id)
                .fetch_optional(&st.db)
                .await
                .ok()
                .flatten()
                .unwrap_or((None, None, None));
        let mut payload = json!({
            "title": name.unwrap_or_else(|| user.username.clone()),
            "body": if ctx.root_kind == "group" { "Nouveau message dans un groupe" } else { "Nouveau message privé" },
            "kind": "message", "channel_id": ctx.id, "server_id": Value::Null, "tag": format!("velox-ch-{}", ctx.id),
        });
        if let Some(url) = avatar {
            payload["icon"] = json!(url);
        }
        if m.encrypted {
            if let (Ok(env), Some(jwk)) = (serde_json::from_str::<Value>(&m.content), sender_jwk) {
                payload["e2ee"] = json!({ "sender": env["sender"], "sender_jwk": jwk, "iv": env["iv"], "ct": env["ct"], "keys": env["keys"] });
            }
        } else if !m.content.is_empty() {
            payload["preview"] = json!(m.content.chars().take(200).collect::<String>());
        }
        crate::push::push_users(st, &others, payload);
    }
    sqlx::query(
        "INSERT INTO read_states (user_id, channel_id, last_read_id) VALUES ($1,$2,$3)
         ON CONFLICT (user_id, channel_id) DO UPDATE SET last_read_id = GREATEST(read_states.last_read_id, EXCLUDED.last_read_id)",
    )
    .bind(user.id)
    .bind(ctx.id)
    .bind(id)
    .execute(&st.db)
    .await?;

    // Notifications persistantes : mentions directes et réponses.
    let preview: Option<String> = (!m.encrypted).then(|| m.content.chars().take(120).collect());
    let mut notified = Vec::new();
    for target in mentions.iter().copied().chain(reply_author).filter(|t| *t > 0 && *t != user.id) {
        if notified.contains(&target) {
            continue;
        }
        notified.push(target);
        notify(
            &st,
            target,
            if Some(target) == reply_author && !mentions.contains(&target) { "reply" } else { "mention" },
            json!({"channel_id": ctx.id, "server_id": ctx.server_id, "message_id": id, "author_id": user.id,
                   "author": user.username, "preview": preview}),
        )
        .await;
    }
    if ctx.kind == "thread" {
        sqlx::query("UPDATE channels SET activity_at = now() WHERE id = $1").bind(ctx.id).execute(&st.db).await?;
    }
    bump_thread_count(&st, &ctx).await;
    if m.kind != "system" {
        let st2 = st.clone();
        let uid = user.id;
        let (sid, cid) = (ctx.server_id, ctx.id);
        // Texte lisible pour nommer un fil automatique (jamais pour un message chiffré).
        let text = if m.encrypted { String::new() } else { m.content.clone() };
        let in_thread = ctx.kind == "thread";
        let announced = servers::announce::concerns(ctx) && ctx.ticket_owner.is_none() && sealed.is_none();
        let happened = crate::bots::automations::Happened {
            kind: "message",
            user_id: uid,
            channel_id: Some(cid),
            root_id: Some(ctx.root_id),
            message_id: Some(id),
            text: text.clone(),
            image: msg_image,
        };
        tokio::spawn(async move {
            users::award_message_xp(&st2, uid).await;
            if let Some(sid) = sid {
                crate::bots::counting::after(&st2, sid, cid, uid, &text).await;
                crate::community::on_server_message(&st2, sid, uid).await;
                crate::bots::on_message(&st2, sid, cid, uid).await;
                servers::timed_roles::active_today(&st2, sid, uid).await;
                if announced {
                    servers::announce::forward(&st2, sid, cid, id).await;
                }
                crate::bots::automations::reply(&st2, sid, cid, happened.root_id.unwrap_or(cid), &text).await;
                crate::bots::automations::fire(&st2, sid, happened);
                if !in_thread {
                    crate::bots::auto_thread(&st2, sid, cid, uid, id, &text).await;
                }
            }
        });
    }
    Ok(out)
}

/// Message système (bienvenue, événements de flamme…), sans auteur.
pub async fn post_system_message(st: &AppState, channel_id: i64, text: &str, mentions: Vec<i64>) -> ApiResult<()> {
    post_system_message_id(st, channel_id, text, mentions).await.map(|_| ())
}

/// Comme `post_system_message`, en renvoyant l'identifiant du message créé.
pub async fn post_system_message_id(st: &AppState, channel_id: i64, text: &str, mentions: Vec<i64>) -> ApiResult<i64> {
    post_authorless(st, channel_id, text, mentions, "system", None, None).await
}

/// Retire un message système (carte d'un bot) et prévient ceux qui le voyaient.
pub async fn remove_system_message(st: &AppState, channel_id: i64, id: i64) {
    let r = sqlx::query("DELETE FROM messages WHERE id = $1 AND channel_id = $2 AND kind = 'system'").bind(id).bind(channel_id).execute(&st.db).await;
    if r.is_ok_and(|r| r.rows_affected() > 0) {
        if let Ok((_, ids)) = audience_of(st, channel_id).await {
            st.hub.send_users(&ids, &event("MESSAGE_DELETE", json!({"id": id, "channel_id": channel_id})));
        }
    }
}

/// Message publié par un webhook entrant ou un flux RSS : sans auteur, avec le nom et l'avatar
/// du webhook (`{id, name, avatar_url}`), sans mention ni notification.
pub async fn post_webhook_message(st: &AppState, channel_id: i64, text: &str, hook: Value) -> ApiResult<i64> {
    // Webhooks et flux RSS : jamais de jeton de carte, quel que soit l'appelant.
    post_authorless(st, channel_id, &crate::webhooks::neutralize_tokens(text), vec![], "webhook", Some(hook), None).await
}

/// Copie d'une annonce dans le salon d'un autre serveur : supprimée avec l'original (`copy_of`).
pub async fn post_copy(st: &AppState, channel_id: i64, original: i64, text: &str, files: Vec<Value>, hook: Value) -> ApiResult<()> {
    let id: i64 = sqlx::query_scalar("INSERT INTO messages (channel_id, author_id, content, kind, mentions, webhook, attachments, copy_of) VALUES ($1, NULL, $2, 'webhook', '{}', $3, $4, $5) RETURNING id")
        .bind(channel_id)
        .bind(crate::webhooks::neutralize_tokens(text))
        .bind(hook)
        .bind(json!(files))
        .bind(original)
        .fetch_one(&st.db)
        .await?;
    let mut msg = load_message(st, 0, id).await?;
    let (server_id, ids) = audience_of(st, channel_id).await?;
    msg["server_id"] = json!(server_id);
    st.hub.send_users(&ids, &event("MESSAGE_CREATE", msg));
    Ok(())
}

/// Copies de ces messages chez les autres serveurs : `(copie, salon)`. À lire avant une suppression.
pub async fn copies_of(st: &AppState, ids: &[i64]) -> Vec<(i64, i64)> {
    sqlx::query_as("SELECT id, channel_id FROM messages WHERE copy_of = ANY($1)").bind(ids).fetch_all(&st.db).await.unwrap_or_default()
}

/// Prévient les serveurs dont les copies ont disparu avec l'original.
pub async fn copies_gone(st: &AppState, copies: Vec<(i64, i64)>) {
    for (id, cid) in copies {
        if let Ok((_, ids)) = audience_of(st, cid).await {
            st.hub.send_users(&ids, &event("MESSAGE_DELETE", json!({"id": id, "channel_id": cid})));
        }
    }
}

/// Annonce modifiée : ses copies suivent.
async fn update_copies(st: &AppState, original: i64, content: &str) {
    let text = crate::webhooks::neutralize_tokens(&servers::announce::plain(content));
    let list: Vec<(i64, i64, DateTime<Utc>)> = sqlx::query_as("UPDATE messages SET content = $2, edited_at = now() WHERE copy_of = $1 RETURNING id, channel_id, edited_at")
        .bind(original)
        .bind(&text)
        .fetch_all(&st.db)
        .await
        .unwrap_or_default();
    for (id, cid, at) in list {
        if let Ok((_, ids)) = audience_of(st, cid).await {
            st.hub.send_users(&ids, &event("MESSAGE_UPDATE", json!({"id": id, "channel_id": cid, "content": text, "mentions": [], "edited_at": at, "encrypted": false})));
        }
    }
}

/// Serveur d'un salon et membres qui le voient, sans passer par un membre en particulier.
async fn audience_of(st: &AppState, channel_id: i64) -> ApiResult<(Option<i64>, Vec<i64>)> {
    let (server_id, parent, ticket): (Option<i64>, Option<i64>, Option<i64>) =
        sqlx::query_as(
            // Un fil de ticket garde les destinataires du ticket.
            "SELECT c.server_id, c.parent_channel_id, CASE WHEN r.is_ticket THEN COALESCE(r.ticket_owner, -1) END
             FROM channels c JOIN channels r ON r.id = COALESCE(c.parent_channel_id, c.id) WHERE c.id = $1",
        )
        .bind(channel_id).fetch_one(&st.db).await?;
    let ids: Vec<i64> = match server_id {
        Some(sid) if ticket.is_some() => crate::bots::ticket_audience(st, sid, ticket.unwrap_or(0)).await?,
        Some(sid) => servers::channel_audience(st, sid, Some(parent.unwrap_or(channel_id))).await?,
        None => sqlx::query_scalar("SELECT user_id FROM channel_members WHERE channel_id = $1").bind(parent.unwrap_or(channel_id)).fetch_all(&st.db).await?,
    };
    Ok((server_id, ids))
}

async fn post_authorless(st: &AppState, channel_id: i64, text: &str, mentions: Vec<i64>, kind: &str, hook: Option<Value>, poll_id: Option<i64>) -> ApiResult<i64> {
    let (id,): (i64,) = sqlx::query_as("INSERT INTO messages (channel_id, author_id, content, kind, mentions, webhook, poll_id) VALUES ($1, NULL, $2, $3, $4, $5, $6) RETURNING id")
        .bind(channel_id)
        .bind(text)
        .bind(kind)
        .bind(&mentions)
        .bind(hook)
        .bind(poll_id)
        .fetch_one(&st.db)
        .await?;
    st.messages_since_start.fetch_add(1, Ordering::Relaxed);
    let msg = load_message(st, 0, id).await?;
    let (server_id, ids) = audience_of(st, channel_id).await?;
    let mut msg = msg;
    msg["server_id"] = json!(server_id);
    st.hub.send_users(&ids, &event("MESSAGE_CREATE", msg));
    Ok(id)
}

pub async fn broadcast_typing(st: &AppState, user: &AuthUser, channel_id: i64) -> ApiResult<()> {
    let ctx = channel_ctx(st, user.id, channel_id).await?;
    let mut ids = recipients(st, &ctx).await?;
    ids.retain(|i| *i != user.id);
    if ctx.is_private() {
        users::drop_blockers(st, user.id, &mut ids).await?;
    }
    st.hub.send_users(&ids, &event("TYPING_START", json!({"channel_id": channel_id, "user_id": user.id, "username": user.username})));
    Ok(())
}

// ------------------------------------------------------------------ Conversations privées & groupes

fn private_channel_sql() -> String {
    format!(
        "jsonb_build_object('id', c.id, 'kind', c.kind, 'name', c.name, 'icon_url', c.icon_url, 'owner_id', c.owner_id,
        'e2ee', c.e2ee, 'locked_until', c.locked_until, 'created_at', c.created_at,
        'members', (SELECT coalesce(jsonb_agg({MINI_USER_SQL}), '[]'::jsonb) FROM channel_members cm JOIN users u ON u.id = cm.user_id WHERE cm.channel_id = c.id),
        'last_message_id', (SELECT max(id) FROM messages WHERE channel_id = c.id),
        'last_read_id', (SELECT last_read_id FROM read_states WHERE channel_id = c.id AND user_id = $1),
        'unread_count', (SELECT count(*) FROM (SELECT 1 FROM messages m WHERE m.channel_id = c.id AND m.author_id <> $1
                          AND m.id > coalesce((SELECT last_read_id FROM read_states WHERE channel_id = c.id AND user_id = $1), 0) LIMIT 100) x),
        'flame', (SELECT jsonb_build_object('id', f.id, 'status', f.status, 'count', f.count, 'best', f.best) FROM flames f WHERE f.channel_id = c.id))"
    )
}

static PRIVATE_CHANNEL: Lazy<String> = Lazy::new(private_channel_sql);

pub async fn private_channel(st: &AppState, viewer: i64, id: i64) -> ApiResult<Value> {
    let sql = format!("SELECT {} FROM channels c WHERE c.id = $2", *PRIVATE_CHANNEL);
    Ok(sqlx::query_scalar(&sql).bind(viewer).bind(id).fetch_one(&st.db).await?)
}

async fn list_private_channels(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let sql = format!(
        "SELECT coalesce(jsonb_agg(x.j ORDER BY x.last DESC NULLS LAST), '[]'::jsonb) FROM (
            SELECT {} AS j, (SELECT max(id) FROM messages WHERE channel_id = c.id) AS last
            FROM channels c JOIN channel_members me ON me.channel_id = c.id AND me.user_id = $1
            WHERE c.kind IN ('dm', 'group', 'self')) x",
        *PRIVATE_CHANNEL
    );
    Ok(Json(sqlx::query_scalar(&sql).bind(u.id).fetch_one(&st.db).await?))
}

#[derive(Deserialize)]
struct OpenDm {
    user_id: i64,
}

async fn open_dm(State(st): State<AppState>, u: AuthUser, Json(r): Json<OpenDm>) -> ApiResult<Json<Value>> {
    if r.user_id == u.id {
        return Err(AppError::bad_request("Vous ne pouvez pas vous écrire à vous-même"));
    }
    if users::is_blocked(&st, u.id, r.user_id).await? {
        return Err(AppError::forbidden("Impossible d'ouvrir une conversation avec cet utilisateur"));
    }
    let existing: Option<i64> = sqlx::query_scalar(
        "SELECT c.id FROM channels c
         JOIN channel_members a ON a.channel_id = c.id AND a.user_id = $1
         JOIN channel_members b ON b.channel_id = c.id AND b.user_id = $2
         WHERE c.kind = 'dm' LIMIT 1",
    )
    .bind(u.id)
    .bind(r.user_id)
    .fetch_optional(&st.db)
    .await?;
    let id = match existing {
        Some(id) => id,
        None => {
            st.actions.check(&st.db, u.id, "dm_open")?;
            let (exists,): (bool,) = sqlx::query_as("SELECT EXISTS(SELECT 1 FROM users WHERE id = $1)").bind(r.user_id).fetch_one(&st.db).await?;
            if !exists {
                return Err(AppError::not_found("Utilisateur introuvable"));
            }
            // Conversation avec un bot : pas de chiffrement de bout en bout (un bot n'a pas de clés),
            // et un bot n'écrit en privé qu'aux membres d'un serveur qu'il partage avec eux.
            let (me_bot, other_bot): (bool, bool) = sqlx::query_as("SELECT (SELECT is_bot FROM users WHERE id = $1), (SELECT is_bot FROM users WHERE id = $2)")
                .bind(u.id)
                .bind(r.user_id)
                .fetch_one(&st.db)
                .await?;
            if me_bot {
                let shared: bool = sqlx::query_scalar(
                    "SELECT EXISTS(SELECT 1 FROM server_members a JOIN server_members b ON b.server_id = a.server_id WHERE a.user_id = $1 AND b.user_id = $2)",
                )
                .bind(u.id)
                .bind(r.user_id)
                .fetch_one(&st.db)
                .await?;
                if !shared {
                    return Err(AppError::forbidden("Un bot n'écrit en privé qu'aux membres d'un serveur où il se trouve"));
                }
            }
            let mut tx = st.db.begin().await?;
            let (id,): (i64,) = sqlx::query_as("INSERT INTO channels (kind, e2ee) VALUES ('dm', $1) RETURNING id").bind(!(me_bot || other_bot)).fetch_one(&mut *tx).await?;
            sqlx::query("INSERT INTO channel_members (channel_id, user_id) VALUES ($1,$2), ($1,$3)")
                .bind(id)
                .bind(u.id)
                .bind(r.user_id)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            for uid in [u.id, r.user_id] {
                if let Ok(c) = private_channel(&st, uid, id).await {
                    st.hub.send_user(uid, &event("CHANNEL_CREATE", c));
                }
            }
            id
        }
    };
    Ok(Json(private_channel(&st, u.id, id).await?))
}

#[derive(Deserialize)]
struct CreateGroup {
    #[serde(default)]
    name: String,
    member_ids: Vec<i64>,
}

/// Personnes dans un groupe privé, au maximum (créateur compris).
const MAX_GROUP: i64 = 10;

/// Les bots n'ouvrent pas de groupe privé : sinon ils contacteraient n'importe qui sans serveur commun.
async fn refuse_bot_group(st: &AppState, user_id: i64) -> ApiResult<()> {
    let is_bot: bool = sqlx::query_scalar("SELECT is_bot FROM users WHERE id = $1").bind(user_id).fetch_one(&st.db).await?;
    if is_bot {
        return Err(AppError::forbidden("Les bots ne peuvent pas créer de groupe ni y ajouter des membres"));
    }
    Ok(())
}

async fn create_group(State(st): State<AppState>, u: AuthUser, Json(r): Json<CreateGroup>) -> ApiResult<Json<Value>> {
    refuse_bot_group(&st, u.id).await?;
    let mut ids: Vec<i64> = r.member_ids.into_iter().filter(|i| *i != u.id).collect();
    ids.sort_unstable();
    ids.dedup();
    if ids.is_empty() {
        return Err(AppError::bad_request("Ajoutez au moins un membre"));
    }
    if ids.len() as i64 >= MAX_GROUP {
        return Err(AppError::bad_request("Un groupe compte 10 personnes au maximum"));
    }
    st.actions.check(&st.db, u.id, "dm_open")?;
    for id in &ids {
        if !users::can_invite(&st, u.id, *id).await? {
            return Err(AppError::forbidden("Un des membres ne peut pas être ajouté : il faut être amis ou partager un serveur"));
        }
    }
    let mut tx = st.db.begin().await?;
    let (cid,): (i64,) = sqlx::query_as("INSERT INTO channels (kind, name, owner_id, e2ee) VALUES ('group', $1, $2, TRUE) RETURNING id")
        .bind(r.name.trim().chars().take(64).collect::<String>())
        .bind(u.id)
        .fetch_one(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO channel_members (channel_id, user_id) SELECT $1, unnest($2::bigint[]) ON CONFLICT DO NOTHING")
        .bind(cid)
        .bind(ids.iter().copied().chain([u.id]).collect::<Vec<_>>())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    for uid in ids.iter().copied().chain([u.id]) {
        if let Ok(c) = private_channel(&st, uid, cid).await {
            st.hub.send_user(uid, &event("CHANNEL_CREATE", c));
        }
    }
    Ok(Json(private_channel(&st, u.id, cid).await?))
}

async fn get_channel(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    if ctx.is_private() && ctx.kind != "thread" {
        return Ok(Json(private_channel(&st, u.id, id).await?));
    }
    let mut v: Value = sqlx::query_scalar("SELECT to_jsonb(c) FROM channels c WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    v["permissions"] = json!(ctx.perms);
    Ok(Json(v))
}

#[derive(Deserialize)]
struct UpdateGroup {
    name: Option<String>,
    icon_url: Option<String>,
}

async fn update_group(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<UpdateGroup>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    if ctx.kind != "group" {
        return Err(AppError::bad_request("Seuls les groupes peuvent être renommés"));
    }
    crate::media::check_own(&r.icon_url, None)?;
    st.actions.check(&st.db, u.id, "group_edit")?;
    sqlx::query("UPDATE channels SET name = COALESCE($2, name), icon_url = COALESCE($3, icon_url) WHERE id = $1")
        .bind(id)
        .bind(r.name.map(|n| n.chars().take(64).collect::<String>()))
        .bind(r.icon_url)
        .execute(&st.db)
        .await?;
    let _ = post_system_message(&st, id, &format!("<@{}> a modifié le groupe.", u.id), vec![]).await;
    emit(&st, &ctx, event("CHANNEL_UPDATE", json!({"channel_id": id}))).await;
    Ok(Json(private_channel(&st, u.id, id).await?))
}

#[derive(Deserialize)]
struct AddMember {
    user_id: i64,
}

async fn add_group_member(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<AddMember>) -> ApiResult<Json<Value>> {
    refuse_bot_group(&st, u.id).await?;
    let ctx = channel_ctx(&st, u.id, id).await?;
    if ctx.kind != "group" {
        return Err(AppError::bad_request("Ce n'est pas un groupe"));
    }
    if !users::can_invite(&st, u.id, r.user_id).await? {
        return Err(AppError::forbidden("Impossible d'ajouter cet utilisateur : il faut être amis ou partager un serveur"));
    }
    st.actions.check(&st.db, u.id, "dm_open")?;
    // Groupe verrouillé le temps de compter : deux ajouts simultanés ne dépassent pas la limite.
    let mut tx = st.db.begin().await?;
    sqlx::query("SELECT 1 FROM channels WHERE id = $1 FOR UPDATE").bind(id).execute(&mut *tx).await?;
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM channel_members WHERE channel_id = $1").bind(id).fetch_one(&mut *tx).await?;
    if n >= MAX_GROUP {
        return Err(AppError::bad_request("Un groupe compte 10 personnes au maximum"));
    }
    let added = sqlx::query("INSERT INTO channel_members (channel_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING").bind(id).bind(r.user_id).execute(&mut *tx).await?;
    tx.commit().await?;
    if added.rows_affected() == 0 {
        return Err(AppError::conflict("Cette personne est déjà dans le groupe"));
    }
    // un nouveau membre doit aussi rejoindre une flamme active ? Non : il ne participe qu'aux prochaines.
    let _ = post_system_message(&st, id, &format!("<@{}> a ajouté <@{}> au groupe.", u.id, r.user_id), vec![r.user_id]).await;
    if let Ok(c) = private_channel(&st, r.user_id, id).await {
        st.hub.send_user(r.user_id, &event("CHANNEL_CREATE", c));
    }
    emit(&st, &ctx, event("CHANNEL_UPDATE", json!({"channel_id": id}))).await;
    Ok(Json(private_channel(&st, u.id, id).await?))
}

async fn remove_group_member(State(st): State<AppState>, u: AuthUser, Path((id, uid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    if ctx.kind != "group" {
        return Err(AppError::bad_request("Ce n'est pas un groupe"));
    }
    let owner: Option<i64> = sqlx::query_scalar("SELECT owner_id FROM channels WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    if uid != u.id && owner != Some(u.id) {
        return Err(AppError::forbidden("Seul le créateur du groupe peut retirer un membre"));
    }
    sqlx::query("DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2").bind(id).bind(uid).execute(&st.db).await?;
    if owner == Some(uid) {
        sqlx::query("UPDATE channels SET owner_id = (SELECT user_id FROM channel_members WHERE channel_id = $1 ORDER BY joined_at LIMIT 1) WHERE id = $1")
            .bind(id)
            .execute(&st.db)
            .await?;
    }
    let text = if uid == u.id { format!("<@{uid}> a quitté le groupe.") } else { format!("<@{}> a retiré <@{uid}> du groupe.", u.id) };
    let _ = post_system_message(&st, id, &text, vec![]).await;
    st.hub.send_user(uid, &event("CHANNEL_DELETE", json!({"channel_id": id})));
    emit(&st, &ctx, event("CHANNEL_UPDATE", json!({"channel_id": id}))).await;
    // Retiré du groupe : il quitte aussi l'appel en cours.
    crate::voice::revalidate(&st, None).await;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Messages

#[derive(Deserialize)]
struct ListQ {
    before: Option<i64>,
    after: Option<i64>,
    around: Option<i64>,
    limit: Option<i64>,
}

async fn list_messages(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Query(q): Query<ListQ>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    let limit = q.limit.unwrap_or(50).clamp(1, 100);
    let h = &*HYDRATE;
    // Groupe privé : les messages des personnes bloquées ne sont pas envoyés.
    let group = ctx.root_kind == "group";
    let nb = "AND ($5 IS FALSE OR NOT EXISTS (SELECT 1 FROM relationships r WHERE r.user_id = $1 AND r.other_id = m.author_id AND r.status = 'blocked'))";
    let v: Value = if let Some(around) = q.around {
        let sql = format!(
            "SELECT coalesce(jsonb_agg(x.j ORDER BY x.id), '[]'::jsonb) FROM (
                (SELECT m.id, {h} AS j FROM messages m WHERE m.channel_id = $2 AND m.id <= $3 {nb} ORDER BY m.id DESC LIMIT $4)
                UNION ALL
                (SELECT m.id, {h} AS j FROM messages m WHERE m.channel_id = $2 AND m.id > $3 {nb} ORDER BY m.id ASC LIMIT $4)) x"
        );
        sqlx::query_scalar(&sql).bind(u.id).bind(id).bind(around).bind(limit / 2).bind(group).fetch_one(&st.db).await?
    } else if let Some(after) = q.after {
        let sql = format!(
            "SELECT coalesce(jsonb_agg(x.j ORDER BY x.id), '[]'::jsonb) FROM
                (SELECT m.id, {h} AS j FROM messages m WHERE m.channel_id = $2 AND m.id > $3 {nb} ORDER BY m.id ASC LIMIT $4) x"
        );
        sqlx::query_scalar(&sql).bind(u.id).bind(id).bind(after).bind(limit).bind(group).fetch_one(&st.db).await?
    } else {
        let sql = format!(
            "SELECT coalesce(jsonb_agg(x.j ORDER BY x.id), '[]'::jsonb) FROM
                (SELECT m.id, {h} AS j FROM messages m WHERE m.channel_id = $2 AND m.id < $3 {nb} ORDER BY m.id DESC LIMIT $4) x"
        );
        sqlx::query_scalar(&sql).bind(u.id).bind(id).bind(q.before.unwrap_or(i64::MAX)).bind(limit).bind(group).fetch_one(&st.db).await?
    };
    Ok(Json(v))
}

#[derive(Deserialize)]
struct GalleryQ {
    before: Option<i64>,
    author: Option<i64>,
}

/// Mosaïque d'un salon galerie : messages avec une photo ou une vidéo, du plus récent au plus ancien.
async fn gallery(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Query(q): Query<GalleryQ>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    if ctx.server_id.is_none() {
        return Err(AppError::bad_request("Ce salon n'est pas une galerie"));
    }
    let visual = "m.channel_id = $2 AND EXISTS (SELECT 1 FROM jsonb_array_elements(m.attachments) x WHERE x->>'deleted' IS NULL AND (x->>'mime' LIKE 'image/%' OR x->>'mime' LIKE 'video/%'))";
    let sql = format!(
        "SELECT coalesce(jsonb_agg(x.j ORDER BY x.id DESC), '[]'::jsonb) FROM
            (SELECT m.id, {} AS j FROM messages m WHERE {visual} AND m.id < $3 AND ($4::bigint IS NULL OR m.author_id = $4) ORDER BY m.id DESC LIMIT 40) x",
        *HYDRATE
    );
    let list: Value = sqlx::query_scalar(&sql).bind(u.id).bind(id).bind(q.before.unwrap_or(i64::MAX)).bind(q.author).fetch_one(&st.db).await?;
    // Personnes à proposer dans le filtre, à la première page seulement.
    let authors: Value = if q.before.is_some() {
        Value::Null
    } else {
        let sql = format!(
            "SELECT coalesce(jsonb_agg({MINI_USER_SQL} ORDER BY lower(u.username)), '[]') FROM users u
              WHERE $1::bigint IS NOT NULL AND u.id IN (SELECT m.author_id FROM messages m WHERE {visual} LIMIT 2000)"
        );
        sqlx::query_scalar(&sql).bind(u.id).bind(id).fetch_one(&st.db).await?
    };
    Ok(Json(json!({"photos": list, "authors": authors})))
}

#[derive(Deserialize)]
struct SendReq {
    #[serde(default)]
    content: String,
    #[serde(default)]
    encrypted: bool,
    #[serde(default)]
    kind: Option<String>,
    reply_to_id: Option<i64>,
    #[serde(default)]
    attachments: Vec<Value>,
    #[serde(default)]
    mentions: Vec<i64>,
    sticker_id: Option<i64>,
    /// Suppression programmée : durée de vie en secondes.
    expires_in: Option<i64>,
    nonce: Option<String>,
    #[serde(default)]
    components: Option<Value>,
    /// Photo à vue unique : identifiant rendu par `POST /channels/{id}/view-once`.
    view_once: Option<Uuid>,
    /// Capsule temporelle (`kind` = "capsule").
    capsule: Option<capsules::Capsule>,
}

async fn send_message(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<SendReq>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    let kind = r.kind.unwrap_or_else(|| "default".into());
    if !matches!(kind.as_str(), "default" | "voice" | "sticker" | "view_once" | "capsule") || (kind == "view_once") != r.view_once.is_some() || (kind == "capsule") != r.capsule.is_some() {
        return Err(AppError::bad_request("Type de message invalide"));
    }
    if kind == "view_once" && (!r.attachments.is_empty() || r.sticker_id.is_some() || r.components.is_some()) {
        return Err(AppError::bad_request("Une photo à vue unique est envoyée seule"));
    }
    if kind == "capsule" && (r.sticker_id.is_some() || r.components.is_some() || r.expires_in.is_some()) {
        return Err(AppError::bad_request("Une capsule contient un texte ou des fichiers"));
    }
    if kind == "voice" && r.attachments.len() != 1 {
        return Err(AppError::bad_request("Un message vocal contient exactement un fichier audio"));
    }
    if let Some(sid) = r.sticker_id {
        let ok: Option<i64> = sqlx::query_scalar(
            "SELECT e.id FROM emojis e JOIN server_members m ON m.server_id = e.server_id AND m.user_id = $2 JOIN servers s ON s.id = e.server_id
             WHERE e.id = $1 AND e.kind = 'sticker' AND NOT (s.name = 'Zouplin Boutique' AND s.owner_id = 1)",
        )
        .bind(sid)
        .bind(u.id)
        .fetch_optional(&st.db)
        .await?;
        if ok.is_none() && !crate::features::shop::can_use_pack_sticker(&st, u.id, sid).await && !crate::social::hare::can_use_sticker(&st, u.id, sid).await {
            return Err(AppError::forbidden("Autocollant indisponible"));
        }
    }
    // Boutons et menus : réservés aux bots créés par les développeurs.
    let components = match r.components {
        Some(c) if !c.is_null() => Some(crate::features::botapi::validate_components(&st, u.id, &c).await?),
        _ => None,
    };
    let msg = NewMessage {
        content: r.content,
        encrypted: r.encrypted,
        kind,
        reply_to_id: r.reply_to_id,
        attachments: r.attachments,
        mentions: r.mentions,
        poll_id: None,
        checklist_id: None,
        view_once: r.view_once,
        sticker_id: r.sticker_id,
        expires_in: r.expires_in,
        nonce: r.nonce,
        components,
        capsule: r.capsule,
    };
    if let Some(fid) = msg.view_once {
        view_once::claim(&st, u.id, &ctx, fid).await?;
    }
    Ok(Json(create_message(&st, &u, &ctx, msg, true).await?))
}

#[derive(Deserialize)]
pub(crate) struct EditReq {
    pub content: String,
    #[serde(default)]
    pub mentions: Vec<i64>,
    #[serde(default)]
    pub components: Option<Value>,
}

async fn edit_message(State(st): State<AppState>, u: AuthUser, Path((id, mid)): Path<(i64, i64)>, Json(r): Json<EditReq>) -> ApiResult<Json<Value>> {
    Ok(Json(edit_own_message(&st, &u, id, mid, r).await?))
}

/// Modifie un message de son auteur (utilisé aussi par les bots pour mettre à jour un message après un clic).
pub(crate) async fn edit_own_message(st: &AppState, user: &AuthUser, id: i64, mid: i64, mut r: EditReq) -> ApiResult<Value> {
    let user_id = user.id;
    let ctx = channel_ctx(st, user_id, id).await?;
    // Mêmes règles qu'à l'envoi : sinon modifier un ancien message contournerait la permission
    // d'écrire, l'exclusion temporaire, les règles, la vérification, le gel et l'AutoMod.
    if !ctx.can(perm::SEND_MESSAGES) {
        return Err(AppError::forbidden("Vous ne pouvez pas écrire dans ce salon"));
    }
    check_locked(&ctx, user)?;
    servers::calm::write_guard(st, &ctx).await?;
    if let Some(sid) = ctx.server_id {
        server_write_guard(st, sid, user_id).await?;
        crate::features::plus::check_verification(st, sid, user_id).await?;
    } else if ctx.root_kind == "dm" {
        let other: Option<i64> = sqlx::query_scalar("SELECT user_id FROM channel_members WHERE channel_id = $1 AND user_id <> $2")
            .bind(ctx.root_id)
            .bind(user_id)
            .fetch_optional(&st.db)
            .await?;
        if let Some(o) = other {
            if users::is_blocked(st, user_id, o).await? {
                return Err(AppError::forbidden("Impossible de modifier un message envoyé à cet utilisateur"));
            }
        }
    }
    let (author, encrypted, kind, old): (Option<i64>, bool, String, String) =
        sqlx::query_as("SELECT author_id, encrypted, kind, content FROM messages WHERE id = $1 AND channel_id = $2").bind(mid).bind(id).fetch_one(&st.db).await?;
    if author != Some(user_id) || matches!(kind.as_str(), "flame_photo" | "poll" | "checklist" | "view_once" | "players" | "dates" | "tournament" | "form" | "capsule") {
        return Err(AppError::forbidden("Vous ne pouvez modifier que vos propres messages"));
    }
    let max = if encrypted { 400_000 } else { 4000 };
    if (r.content.trim().is_empty() && r.components.is_none()) || r.content.chars().count() > max {
        return Err(AppError::bad_request("Contenu invalide"));
    }
    if !encrypted {
        r.content = edited_tokens(&old, &r.content);
        crate::features::automod::check(st, user, &ctx, &r.content).await?;
    }
    let mentions: Vec<i64> = if encrypted {
        r.mentions.into_iter().take(50).collect()
    } else {
        MENTION_ID.captures_iter(&r.content).filter_map(|c| c[1].parse().ok()).collect()
    };
    let components = match &r.components {
        Some(c) if !c.is_null() => Some(crate::features::botapi::validate_components(st, user_id, c).await?),
        Some(_) => Some(Value::Null),
        None => None,
    };
    let (edited_at,): (DateTime<Utc>,) = sqlx::query_as(
        "UPDATE messages SET content = $2, mentions = $3, edited_at = now(), components = CASE WHEN $4 THEN $5 ELSE components END WHERE id = $1 RETURNING edited_at",
    )
    .bind(mid)
    .bind(&r.content)
    .bind(&mentions)
    .bind(components.is_some())
    .bind(components.clone().filter(|c| !c.is_null()))
    .fetch_one(&st.db)
    .await?;
    let mut patch = json!({"id": mid, "channel_id": id, "content": r.content, "mentions": mentions, "edited_at": edited_at, "encrypted": encrypted});
    if let Some(c) = components {
        patch["components"] = c;
    }
    let ev = event("MESSAGE_UPDATE", patch.clone());
    if ctx.root_kind == "group" {
        // Comme à l'envoi : le texte modifié ne va pas à ceux qui ont bloqué l'auteur.
        let mut ids = recipients(st, &ctx).await?;
        users::drop_blockers(st, user_id, &mut ids).await?;
        st.hub.send_users(&ids, &ev);
    } else {
        emit(st, &ctx, ev).await;
    }
    if servers::announce::concerns(&ctx) {
        update_copies(st, mid, &r.content).await;
    }
    Ok(patch)
}

pub async fn delete_message(State(st): State<AppState>, u: AuthUser, Path((id, mid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    let (author,): (Option<i64>,) = sqlx::query_as("SELECT author_id FROM messages WHERE id = $1 AND channel_id = $2").bind(mid).bind(id).fetch_one(&st.db).await?;
    let own = author == Some(u.id);
    if !own && !(ctx.server_id.is_some() && ctx.can(perm::MANAGE_MESSAGES)) {
        return Err(AppError::forbidden("Vous ne pouvez pas supprimer ce message"));
    }
    view_once::drop_message(&st, mid).await;
    let copies = copies_of(&st, &[mid]).await;
    if let (Some(sid), false) = (ctx.server_id, own) {
        let pictures = crate::moderation::images::before_delete(&st, sid, u.id, &[mid]).await;
        crate::moderation::images::remember(&st, sid, u.id, pictures, String::new());
    }
    sqlx::query("DELETE FROM messages WHERE id = $1").bind(mid).execute(&st.db).await?;
    copies_gone(&st, copies).await;
    if let (Some(sid), false) = (ctx.server_id, own) {
        servers::audit(&st, sid, u.id, "message_delete", "message", Some(mid), json!({"channel_id": id, "author_id": author})).await;
    }
    emit(&st, &ctx, event("MESSAGE_DELETE", json!({"id": mid, "channel_id": id}))).await;
    bump_thread_count(&st, &ctx).await;
    Ok(Json(json!({ "ok": true })))
}

/// Met à jour le compteur « N message(s) » affiché sous le message d'origine d'un fil.
async fn bump_thread_count(st: &AppState, ctx: &ChannelCtx) {
    if ctx.kind != "thread" {
        return;
    }
    if let Ok(ids) = recipients(st, ctx).await {
        emit_thread(st, ctx.id, &ids).await;
    }
}

/// Résumé d'un fil (alias `t`), affiché sous son message d'origine.
const THREAD_CARD_SQL: &str = "jsonb_build_object('id', t.id, 'name', t.name, 'owner_id', t.owner_id, 'auto_close_hours', t.auto_close_hours,
    'closed_at', t.closed_at, 'message_count', (SELECT count(*) FROM messages WHERE channel_id = t.id))";

/// Envoie l'état d'un fil : carte sous le message d'origine, et panneau du fil s'il est ouvert.
async fn emit_thread(st: &AppState, tid: i64, ids: &[i64]) {
    let row: Option<(Option<i64>, Option<i64>, Value)> =
        sqlx::query_as(&format!("SELECT t.parent_channel_id, t.parent_message_id, {THREAD_CARD_SQL} FROM channels t WHERE t.id = $1"))
            .bind(tid)
            .fetch_optional(&st.db)
            .await
            .ok()
            .flatten();
    let Some((Some(parent), mid, card)) = row else { return };
    if let Some(mid) = mid {
        st.hub.send_users(ids, &event("MESSAGE_UPDATE", json!({"id": mid, "channel_id": parent, "thread": card.clone()})));
    }
    let mut d = card;
    d["parent_channel_id"] = json!(parent);
    st.hub.send_users(ids, &event("THREAD_UPDATE", d));
}

/// Durées sans message proposées avant la fermeture d'une discussion (en heures).
fn check_auto_close(h: Option<i32>) -> ApiResult<()> {
    match h {
        None | Some(1 | 24 | 72 | 168) => Ok(()),
        _ => Err(AppError::bad_request("Durée invalide")),
    }
}

#[derive(Deserialize)]
struct ThreadPatch {
    /// Heures sans message avant fermeture ; 0 = jamais ; absent = inchangé.
    auto_close_hours: Option<i32>,
    closed: Option<bool>,
}

/// Change la durée d'une discussion, la ferme ou la rouvre (son auteur ou la modération).
async fn update_thread(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<ThreadPatch>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    if ctx.kind != "thread" {
        return Err(AppError::bad_request("Ce salon n'est pas une discussion"));
    }
    st.actions.check(&st.db, u.id, "thread_edit")?;
    if let Some(sid) = ctx.server_id {
        server_write_guard(&st, sid, u.id).await?;
    }
    let owner: Option<i64> = sqlx::query_scalar("SELECT owner_id FROM channels WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    // En message privé, chaque participant peut gérer la discussion.
    if owner != Some(u.id) && !ctx.is_private() && !ctx.can(perm::MANAGE_MESSAGES) {
        return Err(AppError::forbidden("Seul l'auteur de la discussion ou l'équipe peut la modifier"));
    }
    let hours = r.auto_close_hours.filter(|h| *h != 0);
    check_auto_close(hours)?;
    // Rouvrir ou changer la durée relance le décompte.
    let card: Value = sqlx::query_scalar(&format!(
        "UPDATE channels t SET auto_close_hours = CASE WHEN $2 THEN $3 ELSE auto_close_hours END,
            closed_at = CASE WHEN $4::bool IS NULL THEN closed_at WHEN $4 THEN coalesce(closed_at, now()) ELSE NULL END,
            activity_at = CASE WHEN $2 OR $4 = FALSE THEN now() ELSE activity_at END
         WHERE t.id = $1 RETURNING {THREAD_CARD_SQL}"
    ))
    .bind(id)
    .bind(r.auto_close_hours.is_some())
    .bind(hours)
    .bind(r.closed)
    .fetch_one(&st.db)
    .await?;
    emit_thread(&st, id, &recipients(&st, &ctx).await?).await;
    Ok(Json(card))
}

/// Tâche de fond : ferme les discussions restées sans message pendant la durée choisie.
pub async fn close_idle_threads(st: &AppState) {
    let ids: Vec<i64> = sqlx::query_scalar(
        "UPDATE channels SET closed_at = now() WHERE kind = 'thread' AND closed_at IS NULL AND auto_close_hours IS NOT NULL
            AND activity_at <= now() - make_interval(hours => auto_close_hours) RETURNING id",
    )
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    for id in ids {
        if let Ok((_, users)) = audience_of(st, id).await {
            emit_thread(st, id, &users).await;
        }
    }
}

// ------------------------------------------------------------------ Réactions

/// Réaction : un emoji personnalisé `<:nom:id>` ou un emoji. Du texte libre permettrait d'écrire
/// malgré l'interdiction de parler, le mode lent ou l'AutoMod.
pub(crate) fn valid_reaction(e: &str) -> bool {
    if let Some((name, id)) = e.strip_prefix("<:").and_then(|x| x.strip_suffix('>')).and_then(|x| x.split_once(':')) {
        return (2..=32).contains(&name.len())
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            && (1..=18).contains(&id.len())
            && id.chars().all(|c| c.is_ascii_digit());
    }
    // Lettres refusées, sauf celles qui sont des emojis (ℹ, Ⓜ, 🅰…). Chiffres : seulement les touches (1️⃣).
    let letter = |c: char| c.is_alphabetic() && !matches!(c, '\u{2139}' | '\u{24C2}') && (c as u32) < 0x1F000;
    let n = e.chars().count();
    let keycap = !e.is_ascii() && e.ends_with('\u{20E3}') && n <= 3;
    (1..=16).contains(&n) && !e.chars().any(|c| letter(c) || c.is_whitespace() || c.is_control()) && (keycap || !e.chars().any(|c| c.is_ascii()))
}

pub async fn add_reaction(State(st): State<AppState>, u: AuthUser, Path((id, mid, emoji)): Path<(i64, i64, String)>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "reaction")?;
    let ctx = channel_ctx(&st, u.id, id).await?;
    if !ctx.can(perm::ADD_REACTIONS) {
        return Err(AppError::forbidden("Réactions non autorisées"));
    }
    if let Some(sid) = ctx.server_id {
        server_write_guard(&st, sid, u.id).await?;
    }
    // Pas de réaction sur le message de quelqu'un avec qui un blocage existe.
    let target: Option<i64> = sqlx::query_scalar("SELECT author_id FROM messages WHERE id = $1 AND channel_id = $2")
        .bind(mid)
        .bind(id)
        .fetch_optional(&st.db)
        .await?
        .flatten();
    if let Some(a) = target.filter(|a| *a != u.id) {
        if users::is_blocked(&st, u.id, a).await? {
            return Err(AppError::forbidden("Impossible de réagir au message de cet utilisateur"));
        }
    }
    if !valid_reaction(&emoji) {
        return Err(AppError::bad_request("Réaction invalide"));
    }
    let (n,): (i64,) = sqlx::query_as("SELECT count(DISTINCT emoji) FROM reactions WHERE message_id = $1").bind(mid).fetch_one(&st.db).await?;
    if n >= 20 {
        return Err(AppError::bad_request("20 réactions différentes maximum"));
    }
    let r = sqlx::query("INSERT INTO reactions (message_id, user_id, emoji) SELECT $1, $2, $3 FROM messages WHERE id = $1 AND channel_id = $4 ON CONFLICT DO NOTHING")
        .bind(mid)
        .bind(u.id)
        .bind(&emoji)
        .bind(id)
        .execute(&st.db)
        .await?;
    if r.rows_affected() > 0 {
        emit(&st, &ctx, event("REACTION_ADD", json!({"channel_id": id, "message_id": mid, "emoji": emoji, "user_id": u.id}))).await;
        crate::features::botapi::on_reaction(&st, ctx.server_id, id, mid, u.id, &emoji, true);
        crate::users::unlock_achievement(&st, u.id, "first_reaction").await;
        if let Some(sid) = ctx.server_id {
            crate::bots::on_reaction(&st, sid, mid, u.id, &emoji, true).await;
            let h = crate::bots::automations::Happened { kind: "reaction", user_id: u.id, channel_id: Some(id), root_id: Some(ctx.root_id), message_id: Some(mid), text: emoji.clone(), image: false };
            crate::bots::automations::fire(&st, sid, h);
        }
    }
    Ok(Json(json!({ "ok": true })))
}

async fn remove_reaction(State(st): State<AppState>, u: AuthUser, Path((id, mid, emoji)): Path<(i64, i64, String)>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    let r = sqlx::query("DELETE FROM reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3").bind(mid).bind(u.id).bind(&emoji).execute(&st.db).await?;
    if r.rows_affected() > 0 {
        emit(&st, &ctx, event("REACTION_REMOVE", json!({"channel_id": id, "message_id": mid, "emoji": emoji, "user_id": u.id}))).await;
        crate::features::botapi::on_reaction(&st, ctx.server_id, id, mid, u.id, &emoji, false);
        if let Some(sid) = ctx.server_id {
            crate::bots::on_reaction(&st, sid, mid, u.id, &emoji, false).await;
        }
    }
    Ok(Json(json!({ "ok": true })))
}

/// Qui a réagi avec quoi : [{emoji, users:[mini-utilisateur]}], dans l'ordre d'apparition.
async fn list_reactions(State(st): State<AppState>, u: AuthUser, Path((id, mid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    channel_ctx(&st, u.id, id).await?;
    let sql = format!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('emoji', x.emoji, 'users', x.users) ORDER BY x.f), '[]'::jsonb) FROM (
           SELECT r.emoji, min(r.created_at) AS f,
                  jsonb_agg((SELECT {MINI_USER_SQL} FROM users u WHERE u.id = r.user_id) ORDER BY r.created_at) AS users
           FROM reactions r JOIN messages m ON m.id = r.message_id
           WHERE r.message_id = $1 AND m.channel_id = $2 GROUP BY r.emoji) x"
    );
    Ok(Json(sqlx::query_scalar(&sql).bind(mid).bind(id).fetch_one(&st.db).await?))
}

/// Retire la réaction d'un autre membre (modération : « Gérer les messages » sur un serveur).
async fn remove_user_reaction(State(st): State<AppState>, u: AuthUser, Path((id, mid, emoji, uid)): Path<(i64, i64, String, i64)>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    if uid != u.id && !(ctx.server_id.is_some() && ctx.can(perm::MANAGE_MESSAGES)) {
        return Err(AppError::forbidden("Permission « Gérer les messages » requise"));
    }
    let r = sqlx::query("DELETE FROM reactions r USING messages m WHERE r.message_id = $1 AND r.user_id = $2 AND r.emoji = $3 AND m.id = r.message_id AND m.channel_id = $4")
        .bind(mid)
        .bind(uid)
        .bind(&emoji)
        .bind(id)
        .execute(&st.db)
        .await?;
    if r.rows_affected() > 0 {
        if let (Some(sid), true) = (ctx.server_id, uid != u.id) {
            servers::audit(&st, sid, u.id, "reaction_remove", "message", Some(mid), json!({"channel_id": id, "user_id": uid, "emoji": emoji})).await;
        }
        emit(&st, &ctx, event("REACTION_REMOVE", json!({"channel_id": id, "message_id": mid, "emoji": emoji, "user_id": uid}))).await;
        if let Some(sid) = ctx.server_id {
            crate::bots::on_reaction(&st, sid, mid, uid, &emoji, false).await;
        }
    }
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Épingles

async fn list_pins(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    channel_ctx(&st, u.id, id).await?;
    let sql = format!("SELECT coalesce(jsonb_agg(x.j ORDER BY x.id DESC), '[]'::jsonb) FROM (SELECT m.id, {} AS j FROM messages m WHERE m.channel_id = $2 AND m.pinned) x", *HYDRATE);
    Ok(Json(sqlx::query_scalar(&sql).bind(u.id).bind(id).fetch_one(&st.db).await?))
}

async fn set_pin(st: &AppState, u: &AuthUser, id: i64, mid: i64, pinned: bool) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(st, u.id, id).await?;
    if !ctx.can(perm::PIN_MESSAGES) {
        return Err(AppError::forbidden("Permission d'épingler requise"));
    }
    if let Some(sid) = ctx.server_id {
        server_write_guard(st, sid, u.id).await?;
    }
    if pinned {
        let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM messages WHERE channel_id = $1 AND pinned").bind(id).fetch_one(&st.db).await?;
        if n >= 50 {
            return Err(AppError::bad_request("50 messages épinglés maximum"));
        }
    }
    sqlx::query("UPDATE messages SET pinned = $3 WHERE id = $1 AND channel_id = $2").bind(mid).bind(id).bind(pinned).execute(&st.db).await?;
    if let Some(sid) = ctx.server_id {
        servers::audit(st, sid, u.id, if pinned { "message_pin" } else { "message_unpin" }, "message", Some(mid), json!({"channel_id": id})).await;
    }
    emit(st, &ctx, event("MESSAGE_UPDATE", json!({"id": mid, "channel_id": id, "pinned": pinned}))).await;
    Ok(Json(json!({ "pinned": pinned })))
}

pub async fn pin(State(st): State<AppState>, u: AuthUser, Path((id, mid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    set_pin(&st, &u, id, mid, true).await
}
async fn unpin(State(st): State<AppState>, u: AuthUser, Path((id, mid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    set_pin(&st, &u, id, mid, false).await
}

// ------------------------------------------------------------------ Recherche (salons non chiffrés)

#[derive(Deserialize)]
struct SearchQ {
    q: String,
    author_id: Option<i64>,
}

async fn search(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Query(q): Query<SearchQ>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    if ctx.e2ee {
        return Err(AppError::bad_request("Conversation chiffrée : la recherche s'effectue sur votre appareil"));
    }
    let term = q.q.trim();
    if term.chars().count() < 2 {
        return Ok(Json(json!([])));
    }
    let sql = format!(
        "SELECT coalesce(jsonb_agg(x.j ORDER BY x.id DESC), '[]'::jsonb) FROM (SELECT m.id, {} AS j FROM messages m
         WHERE m.channel_id = $2 AND m.content ILIKE '%' || $3 || '%' AND ($4::bigint IS NULL OR m.author_id = $4) ORDER BY m.id DESC LIMIT 50) x",
        *HYDRATE
    );
    let escaped = term.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
    Ok(Json(sqlx::query_scalar(&sql).bind(u.id).bind(id).bind(escaped).bind(q.author_id).fetch_one(&st.db).await?))
}

// ------------------------------------------------------------------ Fils de discussion

#[derive(Deserialize)]
struct ThreadReq {
    name: String,
    /// Heures sans message avant fermeture ; absent = la discussion ne se ferme pas.
    auto_close_hours: Option<i32>,
}

async fn create_thread(State(st): State<AppState>, u: AuthUser, Path((id, mid)): Path<(i64, i64)>, Json(r): Json<ThreadReq>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    if ctx.kind == "thread" {
        return Err(AppError::bad_request("Impossible de créer un fil dans un fil"));
    }
    if !ctx.can(perm::CREATE_THREADS) {
        return Err(AppError::forbidden("Permission requise pour créer un fil"));
    }
    check_auto_close(r.auto_close_hours)?;
    check_locked(&ctx, &u)?;
    servers::calm::write_guard(&st, &ctx).await?;
    if let Some(sid) = ctx.server_id {
        server_write_guard(&st, sid, u.id).await?;
    }
    let name: String = r.name.trim().chars().take(100).collect();
    if name.is_empty() {
        return Err(AppError::bad_request("Nom du fil requis"));
    }
    if !ctx.e2ee {
        crate::features::automod::check(&st, &u, &ctx, &name).await?;
    }
    let existing: Option<Option<i64>> = sqlx::query_scalar("SELECT thread_id FROM messages WHERE id = $1 AND channel_id = $2").bind(mid).bind(id).fetch_optional(&st.db).await?;
    match existing {
        None => return Err(AppError::not_found("Message introuvable")),
        Some(Some(_)) => return Err(AppError::conflict("Un fil existe déjà pour ce message")),
        _ => {}
    }
    Ok(Json(make_thread(&st, &ctx, mid, u.id, &name, r.auto_close_hours).await?))
}

/// Crée le fil d'un message (sans vérification de permission : à faire avant l'appel).
pub async fn make_thread(st: &AppState, ctx: &ChannelCtx, mid: i64, owner: i64, name: &str, auto_close_hours: Option<i32>) -> ApiResult<Value> {
    let id = ctx.id;
    let thread: Value = sqlx::query_scalar(
        "INSERT INTO channels (server_id, kind, name, parent_channel_id, parent_message_id, owner_id, e2ee, auto_close_hours)
         VALUES ($1, 'thread', $2, $3, $4, $5, $6, $7) RETURNING to_jsonb(channels)",
    )
    .bind(ctx.server_id)
    .bind(name)
    .bind(id)
    .bind(mid)
    .bind(owner)
    .bind(ctx.e2ee)
    .bind(auto_close_hours)
    .fetch_one(&st.db)
    .await?;
    let tid = thread["id"].as_i64().unwrap_or_default();
    sqlx::query("UPDATE messages SET thread_id = $2 WHERE id = $1").bind(mid).bind(tid).execute(&st.db).await?;
    emit(st, ctx, event("THREAD_CREATE", thread.clone())).await;
    emit_thread(st, tid, &recipients(st, ctx).await?).await;
    Ok(thread)
}

async fn list_threads(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    channel_ctx(&st, u.id, id).await?;
    let v: Value = sqlx::query_scalar(
        &format!("SELECT coalesce(jsonb_agg(to_jsonb(c) || jsonb_build_object('message_count', (SELECT count(*) FROM messages WHERE channel_id = c.id),
            'last_message_at', (SELECT max(created_at) FROM messages WHERE channel_id = c.id),
            'starter', (SELECT jsonb_build_object('content', CASE WHEN p.encrypted THEN '' ELSE left(p.content, 240) END, 'attachments', p.attachments,
                          'author', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = p.author_id)) FROM messages p WHERE p.id = c.parent_message_id))
            ORDER BY c.id DESC), '[]'::jsonb)
         FROM channels c WHERE parent_channel_id = $1 AND kind = 'thread'"),
    )
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

// ------------------------------------------------------------------ Écriture & lecture

async fn typing(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    broadcast_typing(&st, &u, id).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct ReadReq {
    message_id: i64,
}

async fn mark_read(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<ReadReq>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    sqlx::query(
        "INSERT INTO read_states (user_id, channel_id, last_read_id) VALUES ($1,$2,$3)
         ON CONFLICT (user_id, channel_id) DO UPDATE SET last_read_id = GREATEST(read_states.last_read_id, EXCLUDED.last_read_id)",
    )
    .bind(u.id)
    .bind(id)
    .bind(r.message_id)
    .execute(&st.db)
    .await?;
    // Les mentions et réponses lues dans le salon le sont aussi dans la boîte de réception.
    sqlx::query(
        "UPDATE notifications SET read = TRUE WHERE user_id = $1 AND NOT read AND kind IN ('mention', 'reply')
            AND (data->>'channel_id')::bigint = $2 AND (data->>'message_id')::bigint <= $3",
    )
    .bind(u.id)
    .bind(id)
    .bind(r.message_id)
    .execute(&st.db)
    .await?;
    if ctx.is_private() {
        emit(&st, &ctx, event("READ_RECEIPT", json!({"channel_id": id, "user_id": u.id, "message_id": r.message_id}))).await;
    } else {
        st.hub.send_user(u.id, &event("READ_RECEIPT", json!({"channel_id": id, "user_id": u.id, "message_id": r.message_id})));
    }
    Ok(Json(json!({ "ok": true })))
}

async fn read_states(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    if !ctx.is_private() {
        return Ok(Json(json!({})));
    }
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_object_agg(rs.user_id::text, rs.last_read_id), '{}'::jsonb) FROM read_states rs
         JOIN channel_members cm ON cm.user_id = rs.user_id AND cm.channel_id = $2 WHERE rs.channel_id = $1",
    )
    .bind(id)
    .bind(ctx.root_id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

// ------------------------------------------------------------------ Messages programmés

#[derive(Deserialize)]
struct ScheduleReq {
    content: String,
    #[serde(default)]
    encrypted: bool,
    #[serde(default)]
    attachments: Vec<Value>,
    #[serde(default)]
    mentions: Vec<i64>,
    send_at: DateTime<Utc>,
}

async fn schedule_message(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<ScheduleReq>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    if !ctx.can(perm::SEND_MESSAGES) || ctx.e2ee != r.encrypted {
        return Err(AppError::forbidden("Envoi impossible dans ce salon"));
    }
    check_send_at(r.send_at)?;
    validate_attachments(&r.attachments)?;
    let (count,): (i64,) = sqlx::query_as("SELECT count(*) FROM scheduled_messages WHERE author_id = $1").bind(u.id).fetch_one(&st.db).await?;
    // Gratuit : 10 messages programmés en attente ; Zouplin+ : illimité (garde-fou à 1 000).
    let plus = crate::features::is_plus(&st, u.id).await;
    if !plus && count >= crate::features::reminders::FREE_PENDING {
        return Err(AppError::forbidden(format!(
            "{} messages programmés en attente au maximum (illimité avec Zouplin+)",
            crate::features::reminders::FREE_PENDING
        )));
    }
    if count >= 1000 {
        return Err(AppError::bad_request("1 000 messages programmés maximum"));
    }
    let v: Value = sqlx::query_scalar(
        "INSERT INTO scheduled_messages (channel_id, author_id, content, encrypted, attachments, mentions, send_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING to_jsonb(scheduled_messages)",
    )
    .bind(id)
    .bind(u.id)
    .bind(&r.content)
    .bind(r.encrypted)
    .bind(Value::Array(r.attachments))
    .bind(&r.mentions)
    .bind(r.send_at)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

async fn list_scheduled(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let v: Option<Value> = sqlx::query_scalar("SELECT jsonb_agg(s ORDER BY s.send_at) FROM scheduled_messages s WHERE author_id = $1").bind(u.id).fetch_one(&st.db).await?;
    Ok(Json(v.unwrap_or(json!([]))))
}

async fn delete_scheduled(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    sqlx::query("DELETE FROM scheduled_messages WHERE id = $1 AND author_id = $2").bind(id).bind(u.id).execute(&st.db).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct ScheduleEdit {
    content: Option<String>,
    #[serde(default)]
    encrypted: bool,
    #[serde(default)]
    mentions: Vec<i64>,
    send_at: Option<DateTime<Utc>>,
}

fn check_send_at(at: DateTime<Utc>) -> ApiResult<()> {
    if at < Utc::now() + chrono::Duration::seconds(30) || at > Utc::now() + chrono::Duration::days(365) {
        return Err(AppError::bad_request("La date d'envoi doit être comprise entre 30 secondes et 1 an"));
    }
    Ok(())
}

/// Modifie le texte ou la date d'un message programmé, tant qu'il n'est pas parti.
async fn edit_scheduled(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<ScheduleEdit>) -> ApiResult<Json<Value>> {
    let gone = || AppError::not_found("Ce message est déjà parti ou a été supprimé");
    let channel: Option<i64> =
        sqlx::query_scalar("SELECT channel_id FROM scheduled_messages WHERE id = $1 AND author_id = $2").bind(id).bind(u.id).fetch_optional(&st.db).await?;
    let ctx = channel_ctx(&st, u.id, channel.ok_or_else(gone)?).await?;
    if !ctx.can(perm::SEND_MESSAGES) || (r.content.is_some() && ctx.e2ee != r.encrypted) {
        return Err(AppError::forbidden("Envoi impossible dans ce salon"));
    }
    if let Some(at) = r.send_at {
        check_send_at(at)?;
    }
    let v: Option<Value> = sqlx::query_scalar(
        "UPDATE scheduled_messages SET content = coalesce($3, content), mentions = CASE WHEN $3::text IS NULL THEN mentions ELSE $4 END,
            send_at = coalesce($5, send_at) WHERE id = $1 AND author_id = $2 RETURNING to_jsonb(scheduled_messages)",
    )
    .bind(id)
    .bind(u.id)
    .bind(&r.content)
    .bind(&r.mentions)
    .bind(r.send_at)
    .fetch_optional(&st.db)
    .await?;
    Ok(Json(v.ok_or_else(gone)?))
}

/// Envoie tout de suite un message programmé ; en cas de refus, il reste programmé.
async fn send_scheduled_now(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    type Row = (i64, String, bool, Value, Vec<i64>, DateTime<Utc>);
    // Retiré de la file avant l'envoi : il ne peut pas partir deux fois.
    let row: Option<Row> = sqlx::query_as(
        "DELETE FROM scheduled_messages WHERE id = $1 AND author_id = $2 RETURNING channel_id, content, encrypted, attachments, mentions, send_at",
    )
    .bind(id)
    .bind(u.id)
    .fetch_optional(&st.db)
    .await?;
    let (channel_id, content, encrypted, attachments, mentions, send_at) =
        row.ok_or_else(|| AppError::not_found("Ce message est déjà parti ou a été supprimé"))?;
    match post_scheduled(&st, &u, channel_id, content.clone(), encrypted, &attachments, mentions.clone(), true).await {
        Ok(v) => Ok(Json(v)),
        Err(e) => {
            sqlx::query(
                "INSERT INTO scheduled_messages (id, channel_id, author_id, content, encrypted, attachments, mentions, send_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
            )
            .bind(id)
            .bind(channel_id)
            .bind(u.id)
            .bind(&content)
            .bind(encrypted)
            .bind(&attachments)
            .bind(&mentions)
            .bind(send_at)
            .execute(&st.db)
            .await?;
            Err(e)
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn post_scheduled(st: &AppState, user: &AuthUser, channel_id: i64, content: String, encrypted: bool, attachments: &Value, mentions: Vec<i64>, check_spam: bool) -> ApiResult<Value> {
    let ctx = channel_ctx(st, user.id, channel_id).await?;
    let m = NewMessage {
        content,
        encrypted,
        kind: "default".into(),
        reply_to_id: None,
        attachments: attachments.as_array().cloned().unwrap_or_default(),
        mentions,
        poll_id: None,
        checklist_id: None,
        view_once: None,
        sticker_id: None,
        expires_in: None,
        nonce: None,
        components: None,
        capsule: None,
    };
    create_message(st, user, &ctx, m, check_spam).await
}

/// Tâche de fond : envoi des messages programmés arrivés à échéance.
pub async fn dispatch_scheduled(st: &AppState) {
    type Row = (i64, i64, String, String, bool, Value, Vec<i64>, bool);
    let due: Vec<Row> = sqlx::query_as(
        "DELETE FROM scheduled_messages s USING users u WHERE s.send_at <= now() AND u.id = s.author_id
         RETURNING s.channel_id, s.author_id, u.username, s.content, s.encrypted, s.attachments, s.mentions,
            coalesce(GREATEST(u.banned_until, u.paused_until, (SELECT GREATEST(o.banned_until, o.paused_until) FROM bot_apps b JOIN users o ON o.id = b.owner_id WHERE b.bot_id = u.id)) > now(), false)",
    )
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    capsules::open_due(st).await;
    repeats::dispatch(st).await;
    for (channel_id, author_id, username, content, encrypted, attachments, mentions, suspended) in due {
        // Compte suspendu : ses envois programmés sont abandonnés.
        if suspended {
            continue;
        }
        let user = AuthUser { id: author_id, username, session_id: Uuid::nil() };
        if let Err(e) = post_scheduled(st, &user, channel_id, content, encrypted, &attachments, mentions, false).await {
            notify(&st, author_id, "scheduled_failed", json!({"channel_id": channel_id, "reason": e.message})).await;
        }
    }
}

/// Tâche de fond : suppression des messages éphémères expirés.
pub async fn purge_expired(st: &AppState) {
    let rows: Vec<(i64, i64)> = sqlx::query_as("DELETE FROM messages WHERE expires_at IS NOT NULL AND expires_at <= now() RETURNING id, channel_id")
        .fetch_all(&st.db)
        .await
        .unwrap_or_default();
    for (id, channel_id) in rows {
        type Row = (Option<i64>, Option<i64>, Option<i64>);
        let (server_id, parent, ticket): Row = match sqlx::query_as(
            "SELECT c.server_id, c.parent_channel_id, CASE WHEN r.is_ticket THEN coalesce(r.ticket_owner, -1) END
             FROM channels c JOIN channels r ON r.id = coalesce(c.parent_channel_id, c.id) WHERE c.id = $1",
        )
            .bind(channel_id)
            .fetch_one(&st.db)
            .await
        {
            Ok(r) => r,
            Err(_) => continue,
        };
        // Seulement les membres qui voient ce salon (ticket compris).
        let ids: Vec<i64> = match (server_id, ticket) {
            (Some(sid), Some(owner)) => crate::bots::ticket_audience(st, sid, owner).await.unwrap_or_default(),
            (Some(sid), None) => servers::channel_audience(st, sid, Some(parent.unwrap_or(channel_id))).await.unwrap_or_default(),
            _ => sqlx::query_scalar("SELECT user_id FROM channel_members WHERE channel_id = $1")
                .bind(parent.unwrap_or(channel_id))
                .fetch_all(&st.db)
                .await
                .unwrap_or_default(),
        };
        st.hub.send_users(&ids, &event("MESSAGE_DELETE", json!({"id": id, "channel_id": channel_id, "expired": true})));
    }
}

// ------------------------------------------------------------------ Sondages

#[derive(Deserialize)]
struct PollReq {
    #[serde(default)]
    question: String,
    #[serde(default)]
    options: Vec<String>,
    #[serde(default)]
    multiple: bool,
    duration_hours: Option<i64>,
    /// Date de fermeture précise (prioritaire sur `duration_hours`).
    ends_at: Option<DateTime<Utc>>,
    /// Absent (anciennes applications) : anonyme, comme avant.
    anonymous: Option<bool>,
    #[serde(default)]
    hide_results: bool,
    /// Conversation chiffrée : la question et les réponses sont dans l'enveloppe, le serveur ne
    /// connaît que le nombre de réponses.
    encrypted_content: Option<String>,
    option_count: Option<usize>,
}

async fn create_poll(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<PollReq>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    if !ctx.can(perm::SEND_MESSAGES) {
        return Err(AppError::forbidden("Vous ne pouvez pas écrire dans ce salon"));
    }
    let invalid = || AppError::bad_request("Un sondage nécessite une question et 2 à 10 options");
    let (question, options, content) = if ctx.e2ee {
        let content = r
            .encrypted_content
            .filter(|c| !c.trim().is_empty())
            .ok_or_else(|| AppError::bad_request("Cette conversation est chiffrée : mettez Zouplin à jour pour y créer un sondage"))?;
        let n = r.option_count.filter(|n| (2..=10).contains(n)).ok_or_else(invalid)?;
        (String::new(), vec![String::new(); n], content)
    } else {
        let question: String = r.question.trim().chars().take(300).collect();
        let options: Vec<String> = r.options.iter().map(|o| o.trim().chars().take(100).collect::<String>()).filter(|o| !o.is_empty()).collect();
        if question.is_empty() || options.len() < 2 || options.len() > 10 {
            return Err(invalid());
        }
        // La question et les options passent par l'AutoMod comme un message ordinaire.
        crate::features::automod::check(&st, &u, &ctx, &format!("{question}\n{}", options.join("\n"))).await?;
        (question, options, String::new())
    };
    let now = Utc::now();
    let ends = match r.ends_at {
        Some(e) if e < now + chrono::Duration::seconds(30) || e > now + chrono::Duration::days(366) => {
            return Err(AppError::bad_request("Choisissez une date de fermeture entre maintenant et dans un an"));
        }
        Some(e) => Some(e),
        None => r.duration_hours.filter(|h| *h > 0).map(|h| now + chrono::Duration::hours(h.min(24 * 30))),
    };
    let (pid,): (i64,) = sqlx::query_as(
        "INSERT INTO polls (channel_id, question, options, multiple, ends_at, author_id, anonymous, hide_results) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
    )
    .bind(id)
    .bind(&question)
    .bind(json!(options))
    .bind(r.multiple)
    .bind(ends)
    .bind(u.id)
    .bind(r.anonymous.unwrap_or(true))
    .bind(r.hide_results)
    .fetch_one(&st.db)
    .await?;
    let m = NewMessage {
        content,
        encrypted: ctx.e2ee,
        kind: "poll".into(),
        reply_to_id: None,
        attachments: vec![],
        mentions: vec![],
        poll_id: Some(pid),
        checklist_id: None,
        view_once: None,
        sticker_id: None,
        expires_in: None,
        nonce: None,
        components: None,
        capsule: None,
    };
    match create_message(&st, &u, &ctx, m, true).await {
        Ok(v) => Ok(Json(v)),
        Err(e) => {
            // Message refusé (mode lent, anti-spam…) : le sondage ne reste pas en base.
            let _ = sqlx::query("DELETE FROM polls WHERE id = $1").bind(pid).execute(&st.db).await;
            Err(e)
        }
    }
}

#[derive(sqlx::FromRow)]
struct Poll {
    channel_id: i64,
    question: String,
    options: Value,
    multiple: bool,
    ends_at: Option<DateTime<Utc>>,
    author_id: Option<i64>,
    anonymous: bool,
    hide_results: bool,
    closed_at: Option<DateTime<Utc>>,
    result_message_id: Option<i64>,
}

impl Poll {
    fn closed(&self) -> bool {
        self.closed_at.is_some() || self.ends_at.is_some_and(|e| e <= Utc::now())
    }
}

/// Sondage et salon, si le lecteur voit ce salon.
async fn load_poll(st: &AppState, user_id: i64, pid: i64) -> ApiResult<(Poll, ChannelCtx)> {
    let p: Poll = sqlx::query_as(
        "SELECT channel_id, question, options, multiple, ends_at, author_id, anonymous, hide_results, closed_at, result_message_id FROM polls WHERE id = $1",
    )
    .bind(pid)
    .fetch_optional(&st.db)
    .await?
    .ok_or_else(|| AppError::not_found("Sondage introuvable"))?;
    let ctx = channel_ctx(st, user_id, p.channel_id).await?;
    Ok((p, ctx))
}

async fn poll_counts(st: &AppState, pid: i64) -> ApiResult<(Value, i64)> {
    Ok(sqlx::query_as(
        "SELECT (SELECT coalesce(jsonb_object_agg(x.option_index::text, x.c), '{}'::jsonb) FROM
                   (SELECT option_index, count(*) AS c FROM poll_votes WHERE poll_id = $1 GROUP BY option_index) x),
                (SELECT count(DISTINCT user_id) FROM poll_votes WHERE poll_id = $1)",
    )
    .bind(pid)
    .fetch_one(&st.db)
    .await?)
}

/// Diffuse l'état d'un sondage. Résultats cachés : seuls ceux qui ont voté reçoivent les totaux.
async fn emit_poll(st: &AppState, pid: i64, ids: &[i64]) -> ApiResult<()> {
    let (channel_id, hidden, ends_at, closed_at, closed_by): (i64, bool, Option<DateTime<Utc>>, Option<DateTime<Utc>>, Option<i64>) =
        sqlx::query_as("SELECT channel_id, hide_results AND closed_at IS NULL, ends_at, closed_at, closed_by FROM polls WHERE id = $1").bind(pid).fetch_one(&st.db).await?;
    let mid: Option<i64> = sqlx::query_scalar("SELECT id FROM messages WHERE poll_id = $1 AND kind = 'poll'").bind(pid).fetch_optional(&st.db).await?;
    let (counts, total) = poll_counts(st, pid).await?;
    let mut d = json!({"poll_id": pid, "channel_id": channel_id, "message_id": mid, "counts": counts, "total_voters": total,
                       "ends_at": ends_at, "closed_at": closed_at, "closed_by": closed_by});
    if !hidden {
        st.hub.send_users(ids, &event("POLL_UPDATE", d));
        return Ok(());
    }
    let voters: Vec<i64> = sqlx::query_scalar("SELECT DISTINCT user_id FROM poll_votes WHERE poll_id = $1").bind(pid).fetch_all(&st.db).await?;
    let (yes, no): (Vec<i64>, Vec<i64>) = ids.iter().copied().partition(|i| voters.contains(i));
    st.hub.send_users(&yes, &event("POLL_UPDATE", d.clone()));
    d["counts"] = Value::Null;
    st.hub.send_users(&no, &event("POLL_UPDATE", d));
    Ok(())
}

#[derive(Deserialize)]
struct VoteReq {
    options: Vec<i32>,
}

async fn vote_poll(State(st): State<AppState>, u: AuthUser, Path(pid): Path<i64>, Json(r): Json<VoteReq>) -> ApiResult<Json<Value>> {
    let (p, ctx) = load_poll(&st, u.id, pid).await?;
    let over = || AppError::bad_request("Ce sondage est terminé");
    if p.closed() {
        return Err(over());
    }
    if let Some(sid) = ctx.server_id {
        server_write_guard(&st, sid, u.id).await?;
    }
    let n = p.options.as_array().map(|a| a.len()).unwrap_or(0) as i32;
    let mut choice = r.options.clone();
    choice.sort_unstable();
    choice.dedup();
    if choice.iter().any(|i| *i < 0 || *i >= n) || (!p.multiple && choice.len() > 1) {
        return Err(AppError::bad_request("Choix invalide"));
    }
    let mut tx = st.db.begin().await?;
    // Verrou partagé : la fermeture attend les votes en cours, un vote ne peut pas arriver après le résultat.
    let open: bool = sqlx::query_scalar("SELECT closed_at IS NULL FROM polls WHERE id = $1 FOR SHARE").bind(pid).fetch_one(&mut *tx).await?;
    if !open {
        return Err(over());
    }
    sqlx::query("DELETE FROM poll_votes WHERE poll_id = $1 AND user_id = $2").bind(pid).bind(u.id).execute(&mut *tx).await?;
    for i in &choice {
        sqlx::query("INSERT INTO poll_votes (poll_id, user_id, option_index) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING").bind(pid).bind(u.id).bind(i).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    if !choice.is_empty() {
        crate::social::quests::hit(&st, u.id, "poll", &pid.to_string()).await;
    }
    emit_poll(&st, pid, &recipients(&st, &ctx).await?).await?;
    let (counts, total) = poll_counts(&st, pid).await?;
    let counts = if p.hide_results && choice.is_empty() { Value::Null } else { counts };
    Ok(Json(json!({ "my_votes": choice, "counts": counts, "total_voters": total })))
}

/// Qui a voté quoi, seulement pour un vote public (et après avoir voté si les résultats sont cachés).
async fn poll_voters(State(st): State<AppState>, u: AuthUser, Path(pid): Path<i64>) -> ApiResult<Json<Value>> {
    let (p, _) = load_poll(&st, u.id, pid).await?;
    if p.anonymous {
        return Err(AppError::forbidden("Ce vote est anonyme"));
    }
    if p.hide_results && p.closed_at.is_none() {
        let voted: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM poll_votes WHERE poll_id = $1 AND user_id = $2)").bind(pid).bind(u.id).fetch_one(&st.db).await?;
        if !voted {
            return Err(AppError::forbidden("Votez pour voir les résultats"));
        }
    }
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_object_agg(x.option_index::text, x.l), '{{}}'::jsonb) FROM (
            SELECT v.option_index, jsonb_agg({MINI_USER_SQL} ORDER BY lower(u.username)) AS l
            FROM poll_votes v JOIN users u ON u.id = v.user_id WHERE v.poll_id = $1 GROUP BY v.option_index) x"
    ))
    .bind(pid)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

/// Fermer ou rouvrir : l'auteur du sondage, ou la modération du salon sur un serveur.
fn can_close(p: &Poll, ctx: &ChannelCtx, user_id: i64) -> ApiResult<()> {
    if p.author_id == Some(user_id) || (ctx.server_id.is_some() && ctx.can(perm::MANAGE_MESSAGES)) {
        Ok(())
    } else {
        Err(AppError::forbidden("Seul l'auteur du sondage peut faire cela"))
    }
}

async fn close_poll(State(st): State<AppState>, u: AuthUser, Path(pid): Path<i64>) -> ApiResult<Json<Value>> {
    let (p, ctx) = load_poll(&st, u.id, pid).await?;
    can_close(&p, &ctx, u.id)?;
    if let Some(sid) = ctx.server_id {
        server_write_guard(&st, sid, u.id).await?;
    }
    st.actions.check(&st.db, u.id, "poll_close")?;
    finish_poll(&st, pid, Some(u.id)).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn reopen_poll(State(st): State<AppState>, u: AuthUser, Path(pid): Path<i64>) -> ApiResult<Json<Value>> {
    let (p, ctx) = load_poll(&st, u.id, pid).await?;
    can_close(&p, &ctx, u.id)?;
    if let Some(sid) = ctx.server_id {
        server_write_guard(&st, sid, u.id).await?;
    }
    st.actions.check(&st.db, u.id, "poll_close")?;
    // Date déjà passée : le sondage rouvert n'a plus de limite, sinon il se refermerait aussitôt.
    sqlx::query(
        "UPDATE polls SET closed_at = NULL, closed_by = NULL, result_message_id = NULL, ends_at = CASE WHEN ends_at > now() THEN ends_at END WHERE id = $1",
    )
    .bind(pid)
    .execute(&st.db)
    .await?;
    let ids = recipients(&st, &ctx).await?;
    // L'annonce du résultat n'est plus vraie : elle est retirée.
    if let Some(mid) = p.result_message_id {
        sqlx::query("DELETE FROM messages WHERE id = $1 AND channel_id = $2 AND kind = 'system'").bind(mid).bind(p.channel_id).execute(&st.db).await?;
        st.hub.send_users(&ids, &event("MESSAGE_DELETE", json!({"id": mid, "channel_id": p.channel_id})));
    }
    emit_poll(&st, pid, &ids).await?;
    Ok(Json(json!({ "ok": true })))
}

/// Texte du résultat (`counts` : votes par réponse). Les applications récentes affichent une carte à la place.
fn poll_result_text(question: &str, options: &[String], counts: &[i64]) -> String {
    let best = counts.iter().copied().max().unwrap_or(0);
    let votes = |n: i64| format!("{n} vote{}", if n > 1 { "s" } else { "" });
    let win: Vec<&str> = options.iter().zip(counts).filter(|(_, c)| **c == best).map(|(o, _)| o.as_str()).collect();
    let end = match win.as_slice() {
        _ if best == 0 => "aucun vote".to_string(),
        [one] => format!("{one} l'emporte avec {}", votes(best)),
        [rest @ .., last] => format!("égalité entre {} et {last} ({})", rest.join(", "), votes(best)),
        [] => "aucun vote".to_string(),
    };
    format!("Sondage terminé : « {question} » — {end}")
}

/// Ferme un sondage encore ouvert et publie son résultat dans le salon.
async fn finish_poll(st: &AppState, pid: i64, by: Option<i64>) -> ApiResult<()> {
    let row: Option<(i64, String, Value)> = sqlx::query_as(
        "UPDATE polls SET closed_at = least(now(), coalesce(ends_at, now())), closed_by = $2 WHERE id = $1 AND closed_at IS NULL RETURNING channel_id, question, options",
    )
    .bind(pid)
    .bind(by)
    .fetch_optional(&st.db)
    .await?;
    let Some((channel_id, question, options)) = row else { return Ok(()) };
    let source: Option<bool> = sqlx::query_scalar("SELECT encrypted FROM messages WHERE poll_id = $1 AND kind = 'poll'").bind(pid).fetch_optional(&st.db).await?;
    // Message du sondage supprimé : rien à annoncer.
    let Some(encrypted) = source else {
        sqlx::query("DELETE FROM polls WHERE id = $1").bind(pid).execute(&st.db).await?;
        return Ok(());
    };
    let text = if encrypted {
        "Sondage terminé".to_string()
    } else {
        let (counts, _) = poll_counts(st, pid).await?;
        let options: Vec<String> = options.as_array().into_iter().flatten().map(|o| o.as_str().unwrap_or("").to_string()).collect();
        let counts: Vec<i64> = (0..options.len()).map(|i| counts[i.to_string()].as_i64().unwrap_or(0)).collect();
        poll_result_text(&question, &options, &counts)
    };
    let (_, ids) = audience_of(st, channel_id).await?;
    emit_poll(st, pid, &ids).await?;
    let mid = post_authorless(st, channel_id, &text, vec![], "system", None, Some(pid)).await?;
    sqlx::query("UPDATE polls SET result_message_id = $2 WHERE id = $1").bind(pid).bind(mid).execute(&st.db).await?;
    Ok(())
}

/// Sondages arrivés à leur date de fermeture (toutes les 5 s).
pub async fn close_due_polls(st: &AppState) {
    let due: Vec<i64> = sqlx::query_scalar("SELECT id FROM polls WHERE closed_at IS NULL AND ends_at <= now() ORDER BY ends_at LIMIT 50")
        .fetch_all(&st.db)
        .await
        .unwrap_or_default();
    for pid in due {
        if let Err(e) = finish_poll(st, pid, None).await {
            tracing::warn!("fermeture du sondage {pid} impossible : {e:?}");
        }
    }
}

#[cfg(test)]
mod poll_tests {
    use super::poll_result_text;

    #[test]
    fn texte_du_resultat() {
        let o: Vec<String> = ["A", "B", "C"].iter().map(|s| s.to_string()).collect();
        assert!(poll_result_text("Q", &o, &[0, 0, 0]).ends_with("aucun vote"));
        assert!(poll_result_text("Q", &o, &[0, 1, 0]).ends_with("B l'emporte avec 1 vote"));
        assert!(poll_result_text("Q", &o, &[2, 2, 1]).ends_with("égalité entre A et B (2 votes)"));
        assert!(poll_result_text("Q", &o, &[2, 2, 2]).ends_with("égalité entre A, B et C (2 votes)"));
    }
}

// ------------------------------------------------------------------ Signets

async fn list_bookmarks(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let sql = format!(
        "SELECT coalesce(jsonb_agg(x.j ORDER BY x.created_at DESC), '[]'::jsonb) FROM (
            SELECT b.created_at, {} || jsonb_build_object('bookmark_note', b.note, 'bookmarked_at', b.created_at,
                'channel', (SELECT jsonb_build_object('id', c.id, 'name', c.name, 'kind', c.kind, 'server_id', c.server_id) FROM channels c WHERE c.id = m.channel_id)) AS j
            FROM bookmarks b JOIN messages m ON m.id = b.message_id WHERE b.user_id = $1) x",
        *HYDRATE
    );
    let all: Value = sqlx::query_scalar(&sql).bind(u.id).fetch_one(&st.db).await?;
    // Un favori n'est pas une autorisation : on ne renvoie que les messages des salons encore accessibles.
    let mut access: std::collections::HashMap<i64, bool> = std::collections::HashMap::new();
    let mut out = Vec::new();
    for item in all.as_array().cloned().unwrap_or_default() {
        let Some(cid) = item["channel"]["id"].as_i64() else { continue };
        let ok = match access.get(&cid) {
            Some(v) => *v,
            None => {
                let v = channel_ctx(&st, u.id, cid).await.is_ok();
                access.insert(cid, v);
                v
            }
        };
        if ok {
            out.push(item);
        }
    }
    Ok(Json(Value::Array(out)))
}

#[derive(Deserialize, Default)]
struct BookmarkReq {
    #[serde(default)]
    note: String,
}

async fn add_bookmark(State(st): State<AppState>, u: AuthUser, Path(mid): Path<i64>, body: Option<Json<BookmarkReq>>) -> ApiResult<Json<Value>> {
    let (channel_id,): (i64,) = sqlx::query_as("SELECT channel_id FROM messages WHERE id = $1").bind(mid).fetch_one(&st.db).await?;
    channel_ctx(&st, u.id, channel_id).await?;
    let note = body.map(|b| b.0.note).unwrap_or_default();
    sqlx::query("INSERT INTO bookmarks (user_id, message_id, note) VALUES ($1,$2,$3) ON CONFLICT (user_id, message_id) DO UPDATE SET note = EXCLUDED.note")
        .bind(u.id)
        .bind(mid)
        .bind(note.chars().take(500).collect::<String>())
        .execute(&st.db)
        .await?;
    Ok(Json(json!({ "bookmarked": true })))
}

async fn remove_bookmark(State(st): State<AppState>, u: AuthUser, Path(mid): Path<i64>) -> ApiResult<Json<Value>> {
    sqlx::query("DELETE FROM bookmarks WHERE user_id = $1 AND message_id = $2").bind(u.id).bind(mid).execute(&st.db).await?;
    Ok(Json(json!({ "bookmarked": false })))
}

#[cfg(test)]
mod token_tests {
    use super::*;

    #[test]
    fn reactions_emoji_seulement() {
        for ok in ["👍", "❤️", "1️⃣", "ℹ️", "🅰️", "🇫🇷", "👨‍👩‍👧‍👦", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "✅", "👋🏽", "<:cool_1:42>"] {
            assert!(super::valid_reaction(ok), "{ok}");
        }
        for bad in ["", "bonjour", "gros mot", "é", "123", "<b>", "<:x y:1>", "<:ok:abc>", "👍 lol", "привет", "\u{200B}a"] {
            assert!(!super::valid_reaction(bad), "{bad}");
        }
    }

    #[test]
    fn jetons_neutralises() {
        for t in ["[[mod:ban:1:2:0]]", "[[rolemenu]]\nx", " [[giveaway:3]]", "\u{FEFF}[[roll:6:6]]"] {
            assert!(!skip_blank(&neutral_token(t)).starts_with("[["));
        }
        assert_eq!(neutral_token("[[Ma note]] à lire"), "[[Ma note]] à lire");
    }

    #[test]
    fn edition_garde_le_transfert() {
        assert_eq!(edited_tokens("[[fwd:1:2]]\nsalut", "[[fwd:1:2]]\ncoucou"), "[[fwd:1:2]]\ncoucou");
        assert!(!edited_tokens("salut", "[[roll:6:6]]").starts_with("[["));
        assert!(!edited_tokens("[[fwd:1:2]]\nsalut", "[[fwd:9:2]]\nfaux").starts_with("[["));
        assert_eq!(edited_tokens("a", "b"), "b");
    }
}
