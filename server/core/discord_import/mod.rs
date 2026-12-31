//! Import d'un serveur Discord vers Zouplin (structure seulement : rôles, catégories, salons,
//! permissions par salon). Aucun message ni membre n'est copié.
//!
//! Le bot Discord « Zouplin » (jeton dans `server/.env.local`, jamais envoyé aux clients) lit la
//! structure par l'API REST de Discord : pas de passerelle, pas d'intention privilégiée.
//! Preuve de propriété, au choix de la personne :
//!  - « Se connecter avec Discord » (OAuth2, si `DISCORD_IMPORT_CLIENT_SECRET` est configuré) : un seul
//!    clic ajoute le bot et Discord confirme qu'elle est propriétaire ou a « Gérer le serveur » ;
//!  - ou un rôle Discord nommé avec le code de vérification donné (il faut « Gérer les rôles »).
//! Le code et le jeton `state` dépendent du compte Zouplin et du serveur Discord : impossible de copier
//! le serveur de quelqu'un d'autre.
//!
//! Autre entrée : un lien de modèle Discord (`discord.new/…`). Discord le donne à toute personne qui a le
//! lien : ni bot ni preuve de propriété, mais seulement les rôles, les catégories et les salons.
//!
//! Correspondances :
//!  - rôles : ordre, nom, couleur, affichage séparé, permissions (Discord → 22 permissions Zouplin) ;
//!    rôles gérés (bots, booster) ignorés ;
//!  - salons texte, annonces, vocaux ; scène → vocal ; forum et média → salon texte avec le bot
//!    « fils automatiques » branché dessus ; sujet, mode lent ;
//!  - dérogations par salon pour @everyone et les rôles (celles des membres sont ignorées) ;
//!  - emojis et stickers (images téléchargées depuis le CDN de Discord et enregistrées dans les médias
//!    Zouplin ; stickers animés Lottie ignorés), sans doublon de nom et dans la limite de 200 par type.

pub mod link;

use std::time::{Duration, Instant};

use axum::{
    extract::{Path, Query, State},
    response::Html,
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    notifications::event,
    servers::{self, perm},
    state::AppState,
};

/// Permission demandée à l'invitation du bot : Administrateur.
/// Depuis le 16 novembre 2026, Discord ne renvoie plus à un bot les salons qu'il ne peut pas voir,
/// et seule la permission Administrateur passe outre les restrictions de chaque salon : sans elle,
/// les salons masqués ne seraient pas importés. Le bot reste en lecture seule côté Zouplin : il ne fait
/// que des requêtes GET (`discord_get`), aucune requête ne crée, modifie ou supprime quoi que ce soit
/// sur Discord (le test `bot_en_lecture_seule` le vérifie).
const BOT_PERMISSIONS: u64 = ADMINISTRATOR;
const ADMINISTRATOR: u64 = 1 << 3;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/discord-import", get(info))
        .route("/discord-import/check", post(check))
        .route("/discord-import/oauth", get(oauth_start))
        .route("/discord-import/oauth/callback", get(oauth_callback))
        .route("/discord-import/oauth/status", get(oauth_status))
        .route("/discord-import/oauth/confirm", post(oauth_confirm))
        .route("/discord-import/create", post(create))
        .route("/servers/{id}/discord-import", post(import_into))
}

// ------------------------------------------------------------------ Permissions

/// Permissions Discord (bit) → permissions Zouplin.
const PERM_MAP: [(u32, i64); 24] = [
    (0, perm::CREATE_INVITES),   // CREATE_INSTANT_INVITE
    (1, perm::KICK_MEMBERS),     // KICK_MEMBERS
    (2, perm::BAN_MEMBERS),      // BAN_MEMBERS
    (3, perm::ADMINISTRATOR),    // ADMINISTRATOR
    (4, perm::MANAGE_CHANNELS),  // MANAGE_CHANNELS
    (5, perm::MANAGE_SERVER),    // MANAGE_GUILD
    (6, perm::ADD_REACTIONS),    // ADD_REACTIONS
    (7, perm::VIEW_AUDIT_LOG),   // VIEW_AUDIT_LOG
    (9, perm::VIDEO),            // STREAM
    (10, perm::VIEW_CHANNELS),   // VIEW_CHANNEL
    (11, perm::SEND_MESSAGES),   // SEND_MESSAGES
    (13, perm::MANAGE_MESSAGES | perm::PIN_MESSAGES), // MANAGE_MESSAGES (épinglait aussi avant 2025)
    (15, perm::ATTACH_FILES),    // ATTACH_FILES
    (17, perm::MENTION_EVERYONE), // MENTION_EVERYONE
    (20, perm::CONNECT),         // CONNECT
    (21, perm::SPEAK),           // SPEAK
    (27, perm::MANAGE_NICKNAMES), // MANAGE_NICKNAMES
    (28, perm::MANAGE_ROLES),    // MANAGE_ROLES
    (30, perm::MANAGE_EMOJIS),   // MANAGE_GUILD_EXPRESSIONS
    (33, perm::MANAGE_EVENTS),   // MANAGE_EVENTS
    (35, perm::CREATE_THREADS),  // CREATE_PUBLIC_THREADS
    (43, perm::MANAGE_EMOJIS),   // CREATE_GUILD_EXPRESSIONS
    (44, perm::MANAGE_EVENTS),   // CREATE_EVENTS
    (51, perm::PIN_MESSAGES),    // PIN_MESSAGES
];

/// Convertit un champ de permissions Discord (entier en texte) en permissions Zouplin.
pub fn map_perms(discord: &str) -> i64 {
    let bits: u64 = discord.trim().parse().unwrap_or(0);
    PERM_MAP.iter().filter(|(b, _)| bits & (1u64 << b) != 0).fold(0, |acc, (_, p)| acc | p) & perm::ALL
}

// ------------------------------------------------------------------ Données Discord

#[derive(Deserialize, Clone, Debug)]
pub struct DRole {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub color: u32,
    #[serde(default)]
    pub hoist: bool,
    #[serde(default)]
    pub position: i32,
    #[serde(default)]
    pub permissions: String,
    #[serde(default)]
    pub managed: bool,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub unicode_emoji: Option<String>,
    #[serde(default)]
    pub tags: Option<DRoleTags>,
}

#[derive(Deserialize, Clone, Debug, Default)]
pub struct DRoleTags {
    #[serde(default)]
    pub bot_id: Option<String>,
}

/// Le rôle du bot Zouplin sur ce serveur Discord a-t-il la permission Administrateur ?
/// Sans elle, les salons masqués n'apparaissent pas dans la liste renvoyée par Discord.
pub fn bot_is_admin(guild: &DGuild, client_id: &str) -> bool {
    guild.roles.iter().any(|r| {
        r.tags.as_ref().and_then(|t| t.bot_id.as_deref()) == Some(client_id)
            && r.permissions.parse::<u64>().unwrap_or(0) & ADMINISTRATOR != 0
    })
}

#[derive(Deserialize, Clone, Debug)]
pub struct DOverwrite {
    pub id: String,
    /// 0 = rôle, 1 = membre.
    #[serde(rename = "type")]
    pub kind: u8,
    #[serde(default)]
    pub allow: String,
    #[serde(default)]
    pub deny: String,
}

#[derive(Deserialize, Clone, Debug)]
pub struct DChannel {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: u8,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub position: i32,
    #[serde(default)]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub topic: Option<String>,
    #[serde(default)]
    pub rate_limit_per_user: Option<i32>,
    #[serde(default)]
    pub permission_overwrites: Vec<DOverwrite>,
}

#[derive(Deserialize, Clone, Debug)]
pub struct DGuild {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub system_channel_id: Option<String>,
    /// Salons communautaires (règles, mises à jour de la modération, alertes) : souvent invisibles pour le bot.
    #[serde(default)]
    pub rules_channel_id: Option<String>,
    #[serde(default)]
    pub public_updates_channel_id: Option<String>,
    #[serde(default)]
    pub safety_alerts_channel_id: Option<String>,
    #[serde(default)]
    pub roles: Vec<DRole>,
    #[serde(default)]
    pub emojis: Vec<DEmoji>,
    #[serde(default)]
    pub stickers: Vec<DSticker>,
    /// Hachage de l'icône et de la bannière (« a_… » si animées).
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub banner: Option<String>,
    /// Sons de la soundboard (requête à part, remplie par `fetch`).
    #[serde(default)]
    pub sounds: Vec<DSound>,
}

#[derive(Deserialize, Clone, Debug)]
pub struct DSound {
    pub sound_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub volume: Option<f32>,
    /// Emoji Unicode associé (les emojis personnalisés ne sont pas repris).
    #[serde(default)]
    pub emoji_name: Option<String>,
    #[serde(default)]
    pub emoji_id: Option<String>,
}

#[derive(Deserialize)]
struct DSoundList {
    #[serde(default)]
    items: Vec<DSound>,
}

#[derive(Deserialize, Clone, Debug)]
pub struct DEmoji {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub animated: bool,
}

#[derive(Deserialize, Clone, Debug)]
pub struct DSticker {
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// 1 PNG, 2 APNG, 3 Lottie, 4 GIF.
    #[serde(default)]
    pub format_type: u8,
}

/// Fichier à copier : nom Zouplin, adresse sur le CDN, type (emoji | sticker | icon | banner | sound).
#[derive(Debug, Clone)]
pub struct PAsset {
    pub name: String,
    /// Chemin sur le CDN de Discord, par ex. « /emojis/123.png ».
    pub path: String,
    /// png | gif, ou « audio » (MP3 ou OGG, reconnu au téléchargement).
    pub ext: &'static str,
    pub kind: &'static str,
    /// Sons : emoji Unicode et volume.
    pub emoji: Option<String>,
    pub volume: f32,
}

impl PAsset {
    fn image(name: String, path: String, ext: &'static str, kind: &'static str) -> Self {
        PAsset { name, path, ext, kind, emoji: None, volume: 1.0 }
    }
}

// ------------------------------------------------------------------ Plan d'import

#[derive(Clone, Debug, PartialEq)]
pub enum Target {
    Everyone,
    /// Indice dans `Plan::roles`.
    Role(usize),
}

#[derive(Debug)]
pub struct PRole {
    pub name: String,
    pub color: Option<String>,
    pub hoist: bool,
    pub permissions: i64,
}

#[derive(Debug)]
pub struct PChannel {
    pub name: String,
    /// text | voice | announcement
    pub kind: &'static str,
    pub topic: String,
    pub slowmode: i32,
    /// Indice dans `Plan::categories`.
    pub category: Option<usize>,
    pub overwrites: Vec<(Target, i64, i64)>,
    /// Forum ou média Discord : salon texte + fils automatiques.
    pub forum: bool,
    /// Type d'origine si converti (« scène », « forum », « média »).
    pub converted: Option<&'static str>,
}

#[derive(Debug, Default)]
pub struct Plan {
    pub everyone_perms: i64,
    /// Du plus bas au plus haut.
    pub roles: Vec<PRole>,
    pub categories: Vec<String>,
    /// Dans l'ordre d'affichage (sans catégorie d'abord, puis catégorie par catégorie).
    pub channels: Vec<PChannel>,
    pub welcome: Option<usize>,
    pub notes: Vec<String>,
    pub member_overwrites: usize,
    pub assets: Vec<PAsset>,
}

/// Nom d'emoji Zouplin : lettres, chiffres et _ (2 à 32 caractères).
fn asset_name(name: &str) -> Option<String> {
    let n: String = name.trim().chars().map(|c| if c.is_whitespace() || c == '-' { '_' } else { c }).filter(|c| c.is_alphanumeric() || *c == '_').take(32).collect();
    (n.chars().count() >= 2).then_some(n)
}

fn text_kind(k: u8) -> bool {
    matches!(k, 0 | 5 | 15 | 16)
}

fn voice_kind(k: u8) -> bool {
    matches!(k, 2 | 13)
}

fn snowflake(s: &str) -> u64 {
    s.parse().unwrap_or(0)
}

fn clean_name(name: &str, voice: bool) -> String {
    let n = name.trim();
    let n: String = if voice { n.to_string() } else { n.to_lowercase().replace(' ', "-") };
    let n: String = n.chars().take(64).collect();
    if n.is_empty() {
        if voice { "Vocal".into() } else { "salon".into() }
    } else {
        n
    }
}

/// Construit le plan d'import (fonction pure, testée).
pub fn build_plan(guild: &DGuild, channels: &[DChannel], code: &str) -> Plan {
    let mut plan = Plan::default();
    // Rôles : du plus bas au plus haut, @everyone à part.
    let mut roles: Vec<&DRole> = guild.roles.iter().collect();
    roles.sort_by_key(|r| (r.position, snowflake(&r.id)));
    let mut role_index = std::collections::HashMap::new();
    let mut managed = Vec::new();
    for r in roles {
        if r.id == guild.id {
            plan.everyone_perms = map_perms(&r.permissions);
            continue;
        }
        if r.name.eq_ignore_ascii_case(code) {
            continue;
        }
        if r.managed {
            managed.push(r.name.clone());
            continue;
        }
        role_index.insert(r.id.clone(), plan.roles.len());
        plan.roles.push(PRole {
            name: r.name.chars().take(32).collect(),
            color: (r.color != 0).then(|| format!("#{:06x}", r.color & 0xff_ffff)),
            hoist: r.hoist,
            permissions: map_perms(&r.permissions),
        });
    }
    if !managed.is_empty() {
        plan.notes.push(format!("Rôles gérés par Discord ou par un bot ignorés : {}", managed.join(", ")));
    }
    let icons = guild.roles.iter().filter(|r| r.icon.is_some() || r.unicode_emoji.is_some()).count();
    if icons > 0 {
        plan.notes.push(format!("Icônes de rôles non copiées ({icons})"));
    }

    // Catégories dans l'ordre.
    let mut cats: Vec<&DChannel> = channels.iter().filter(|c| c.kind == 4).collect();
    cats.sort_by_key(|c| (c.position, snowflake(&c.id)));
    let mut cat_index = std::collections::HashMap::new();
    for c in &cats {
        cat_index.insert(c.id.clone(), plan.categories.len());
        plan.categories.push(c.name.trim().chars().take(64).collect());
    }

    // Salons : sans catégorie d'abord, puis par catégorie ; dans chaque groupe, texte avant vocal (comme Discord).
    let mut groups: Vec<Option<&str>> = vec![None];
    groups.extend(cats.iter().map(|c| Some(c.id.as_str())));
    let mut ignored = Vec::new();
    for group in groups {
        let mut list: Vec<&DChannel> = channels
            .iter()
            .filter(|c| c.kind != 4 && c.parent_id.as_deref().filter(|p| cat_index.contains_key(*p)) == group)
            .collect();
        list.sort_by_key(|c| (voice_kind(c.kind), c.position, snowflake(&c.id)));
        for c in list {
            if !text_kind(c.kind) && !voice_kind(c.kind) {
                ignored.push(c.name.clone());
                continue;
            }
            let (kind, converted) = match c.kind {
                0 => ("text", None),
                5 => ("announcement", None),
                15 => ("text", Some("forum")),
                16 => ("text", Some("média")),
                13 => ("stage", None),
                _ => ("voice", None),
            };
            let mut overwrites = Vec::new();
            for o in &c.permission_overwrites {
                let target = if o.kind == 1 {
                    plan.member_overwrites += 1;
                    continue;
                } else if o.id == guild.id {
                    Target::Everyone
                } else if let Some(i) = role_index.get(&o.id) {
                    Target::Role(*i)
                } else {
                    continue; // rôle géré ou rôle de vérification
                };
                let allow = map_perms(&o.allow) & !perm::ADMINISTRATOR;
                let deny = map_perms(&o.deny) & !perm::ADMINISTRATOR & !allow;
                if allow != 0 || deny != 0 {
                    overwrites.push((target, allow, deny));
                }
            }
            if guild.system_channel_id.as_deref() == Some(c.id.as_str()) && kind != "voice" && kind != "stage" {
                plan.welcome = Some(plan.channels.len());
            }
            plan.channels.push(PChannel {
                name: clean_name(&c.name, kind == "voice" || kind == "stage"),
                kind,
                topic: c.topic.clone().unwrap_or_default().chars().take(1024).collect(),
                slowmode: c.rate_limit_per_user.unwrap_or(0).clamp(0, 21600),
                category: c.parent_id.as_ref().and_then(|p| cat_index.get(p).copied()),
                overwrites,
                forum: matches!(c.kind, 15 | 16),
                converted,
            });
        }
    }
    if !ignored.is_empty() {
        plan.notes.push(format!("Salons d'un type non pris en charge ignorés : {}", ignored.join(", ")));
    }
    // Discord ne liste pas au bot les salons qu'il ne peut pas voir : on ne détecte que les salons communautaires.
    let hidden = [&guild.rules_channel_id, &guild.public_updates_channel_id, &guild.safety_alerts_channel_id]
        .into_iter()
        .flatten()
        .filter(|id| !channels.iter().any(|c| &c.id == *id))
        .collect::<std::collections::HashSet<_>>()
        .len();
    if hidden > 0 {
        plan.notes.push(format!(
            "Salons invisibles pour le bot non copiés (au moins {hidden}, par exemple le salon réservé à la modération) : ajoutez à nouveau le bot avec la permission Administrateur, puis relancez"
        ));
    }
    if plan.member_overwrites > 0 {
        plan.notes.push(format!(
            "Permissions propres à un membre ignorées ({}) : les membres Discord ne sont pas des comptes Zouplin",
            plan.member_overwrites
        ));
    }
    for e in &guild.emojis {
        let (Some(id), Some(name)) = (&e.id, e.name.as_deref().and_then(asset_name)) else { continue };
        let ext = if e.animated { "gif" } else { "png" };
        plan.assets.push(PAsset::image(name, format!("/emojis/{id}.{ext}?size=128"), ext, "emoji"));
    }
    let mut lottie = 0;
    for s in &guild.stickers {
        let ext = match s.format_type {
            1 | 2 => "png",
            4 => "gif",
            _ => {
                lottie += 1;
                continue;
            }
        };
        let Some(name) = asset_name(&s.name) else { continue };
        plan.assets.push(PAsset::image(name, format!("/stickers/{}.{ext}?size=320", s.id), ext, "sticker"));
    }
    if lottie > 0 {
        plan.notes.push(format!("Stickers animés au format Lottie non copiés ({lottie})"));
    }
    // Icône et bannière du serveur (GIF si animées).
    let image = |dir: &str, hash: &str, size: u32| {
        let ext = if hash.starts_with("a_") { "gif" } else { "png" };
        (format!("/{dir}/{}/{hash}.{ext}?size={size}", guild.id), ext)
    };
    if let Some(h) = guild.icon.as_deref().filter(|h| !h.is_empty()) {
        let (path, ext) = image("icons", h, 512);
        plan.assets.push(PAsset::image("icon".into(), path, ext, "icon"));
    }
    if let Some(h) = guild.banner.as_deref().filter(|h| !h.is_empty()) {
        let (path, ext) = image("banners", h, 1024);
        plan.assets.push(PAsset::image("banner".into(), path, ext, "banner"));
    }
    // Soundboard : nom (32 caractères), emoji Unicode éventuel et volume.
    for snd in &guild.sounds {
        let name: String = snd.name.trim().chars().take(32).collect();
        if name.is_empty() {
            continue;
        }
        let emoji = snd.emoji_name.clone().filter(|_| snd.emoji_id.is_none()).map(|e| e.chars().take(8).collect());
        plan.assets.push(PAsset { name, path: format!("/soundboard-sounds/{}", snd.sound_id), ext: "audio", kind: "sound", emoji, volume: snd.volume.unwrap_or(1.0).clamp(0.1, 1.0) });
    }
    plan.notes.push("Messages, membres, webhooks et invitations ne sont pas copiés".into());
    plan
}

/// Résumé lisible du plan (aperçu affiché avant l'import).
fn plan_summary(plan: &Plan) -> Value {
    let channel = |c: &PChannel| json!({ "name": c.name, "kind": c.kind, "forum": c.forum, "converted": c.converted, "private": c.overwrites.iter().any(|(t, _, d)| *t == Target::Everyone && d & perm::VIEW_CHANNELS != 0) });
    let mut tree = vec![json!({ "category": null, "channels": plan.channels.iter().filter(|c| c.category.is_none()).map(channel).collect::<Vec<_>>() })];
    for (i, name) in plan.categories.iter().enumerate() {
        tree.push(json!({ "category": name, "channels": plan.channels.iter().filter(|c| c.category == Some(i)).map(channel).collect::<Vec<_>>() }));
    }
    json!({
        "roles": plan.roles.iter().rev().map(|r| json!({ "name": r.name, "color": r.color, "admin": r.permissions & perm::ADMINISTRATOR != 0 })).collect::<Vec<_>>(),
        "tree": tree,
        "counts": {
            "roles": plan.roles.len(),
            "categories": plan.categories.len(),
            "channels": plan.channels.len(),
            "forums": plan.channels.iter().filter(|c| c.forum).count(),
            "overwrites": plan.channels.iter().map(|c| c.overwrites.len()).sum::<usize>(),
            "emojis": plan.assets.iter().filter(|a| a.kind == "emoji").count(),
            "stickers": plan.assets.iter().filter(|a| a.kind == "sticker").count(),
            "sounds": plan.assets.iter().filter(|a| a.kind == "sound").count(),
            "icon": plan.assets.iter().any(|a| a.kind == "icon"),
            "banner": plan.assets.iter().any(|a| a.kind == "banner"),
        },
        "notes": plan.notes,
    })
}

// ------------------------------------------------------------------ Discord (API du bot)

fn token(st: &AppState) -> ApiResult<&str> {
    st.cfg
        .discord_bot_token
        .as_deref()
        .ok_or_else(|| AppError::unavailable("L'import depuis Discord n'est pas configuré sur ce serveur Zouplin"))
}

fn invite_url(st: &AppState, guild_id: Option<&str>) -> String {
    let mut u = format!(
        "https://discord.com/oauth2/authorize?client_id={}&scope=bot&permissions={BOT_PERMISSIONS}",
        st.cfg.discord_client_id
    );
    if let Some(g) = guild_id {
        u.push_str(&format!("&guild_id={g}&disable_guild_select=true"));
    }
    u
}

fn check_guild_id(id: &str) -> ApiResult<String> {
    let id = id.trim();
    if !(15..=21).contains(&id.len()) || !id.chars().all(|c| c.is_ascii_digit()) {
        return Err(AppError::bad_request("ID de serveur Discord invalide (17 à 20 chiffres : clic droit sur le serveur → Copier l'identifiant)"));
    }
    Ok(id.to_string())
}

/// `None` : le bot n'est pas sur ce serveur Discord.
async fn discord_get<T: serde::de::DeserializeOwned>(st: &AppState, path: &str) -> ApiResult<Option<T>> {
    let res = st
        .http
        .get(format!("{}{path}", st.cfg.discord_api))
        .header("Authorization", format!("Bot {}", token(st)?))
        .header("User-Agent", "DiscordBot (https://chat.velox-panel.org, 1.0) Zouplin-import")
        .send()
        .await
        .map_err(|e| {
            tracing::warn!("import Discord : {e}");
            AppError::unavailable("Discord ne répond pas, réessayez dans un instant")
        })?;
    match res.status().as_u16() {
        200 => Ok(Some(res.json().await.map_err(|e| {
            tracing::warn!("import Discord, réponse illisible : {e}");
            AppError::unavailable("Réponse de Discord illisible")
        })?)),
        403 | 404 => Ok(None),
        401 => {
            tracing::error!("import Discord : jeton du bot refusé (DISCORD_IMPORT_BOT_TOKEN)");
            Err(AppError::unavailable("Le bot d'import Discord est mal configuré sur ce serveur Zouplin"))
        }
        429 => Err(AppError::too_many("Discord limite les requêtes : réessayez dans quelques secondes")),
        s => {
            tracing::warn!("import Discord : statut {s}");
            Err(AppError::unavailable("Discord a renvoyé une erreur, réessayez plus tard"))
        }
    }
}

/// Structure du serveur Discord, ou `None` si le bot n'y est pas.
async fn fetch(st: &AppState, guild_id: &str) -> ApiResult<Option<(DGuild, Vec<DChannel>)>> {
    let Some(guild) = discord_get::<DGuild>(st, &format!("/guilds/{guild_id}")).await? else { return Ok(None) };
    let Some(channels) = discord_get::<Vec<DChannel>>(st, &format!("/guilds/{guild_id}/channels")).await? else { return Ok(None) };
    let mut guild = guild;
    // Soundboard : facultative, une erreur ici n'empêche pas l'import.
    if let Ok(Some(list)) = discord_get::<DSoundList>(st, &format!("/guilds/{guild_id}/soundboard-sounds")).await {
        guild.sounds = list.items;
    }
    Ok(Some((guild, channels)))
}

// ------------------------------------------------------------------ Modèles de serveur Discord

/// Code d'un modèle : « discord.new/abc », « discord.com/template/abc » ou le code seul.
fn template_code(link: &str) -> ApiResult<String> {
    let s = link.trim();
    let s = s.strip_prefix("https://").or_else(|| s.strip_prefix("http://")).unwrap_or(s);
    let s = s.strip_prefix("www.").unwrap_or(s);
    let code = ["discord.new/", "discord.com/template/", "discordapp.com/template/"].iter().find_map(|p| s.strip_prefix(p)).unwrap_or(s);
    let code = code.split(['?', '#']).next().unwrap_or("").trim_end_matches('/');
    if !(2..=32).contains(&code.len()) || !code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(AppError::bad_request("Lien de modèle Discord invalide : il ressemble à https://discord.new/…"));
    }
    Ok(code.to_string())
}

/// Un modèle numérote ses rôles et ses salons avec de petits entiers (0 = @everyone) : ramené à la
/// forme d'un serveur Discord pour passer par le même plan d'import.
fn template_guild(t: &Value) -> Option<(DGuild, Vec<DChannel>)> {
    fn ids(v: &mut Value, keys: &[&str]) {
        for k in keys {
            if let Some(n) = v[*k].as_i64() {
                v[*k] = json!(n.to_string());
            }
        }
    }
    let mut g = t["serialized_source_guild"].clone();
    let mut channels = g["channels"].as_array()?.clone();
    for c in &mut channels {
        ids(c, &["id", "parent_id"]);
        for o in c.get_mut("permission_overwrites").and_then(Value::as_array_mut).into_iter().flatten() {
            ids(o, &["id"]);
        }
    }
    for r in g["roles"].as_array_mut()? {
        ids(r, &["id"]);
    }
    ids(&mut g, &["system_channel_id"]);
    g["id"] = json!("0");
    // L'image du serveur n'appartient pas au modèle.
    g["icon"] = Value::Null;
    g["banner"] = Value::Null;
    Some((serde_json::from_value(g).ok()?, serde_json::from_value(Value::Array(channels)).ok()?))
}

/// Lit un modèle public, sans le jeton du bot.
async fn fetch_template(st: &AppState, link: &str) -> ApiResult<(DGuild, Vec<DChannel>)> {
    let code = template_code(link)?;
    let fail = |e: reqwest::Error| {
        tracing::warn!("modèle Discord : {e}");
        AppError::unavailable("Discord ne répond pas, réessayez dans un instant")
    };
    let res = st
        .http
        .get(format!("{}/guilds/templates/{code}", st.cfg.discord_api))
        .header("User-Agent", "DiscordBot (https://chat.velox-panel.org, 1.0) Zouplin-import")
        .send()
        .await
        .map_err(fail)?;
    match res.status().as_u16() {
        200 => {
            let v: Value = res.json().await.map_err(fail)?;
            template_guild(&v).ok_or_else(|| AppError::unavailable("Réponse de Discord illisible"))
        }
        404 => Err(AppError::not_found("Ce modèle Discord n'existe pas ou a été supprimé")),
        429 => Err(AppError::too_many("Discord limite les requêtes : réessayez dans quelques secondes")),
        _ => Err(AppError::unavailable("Discord a renvoyé une erreur, réessayez plus tard")),
    }
}

/// Source de l'import : un modèle public, ou un serveur dont la propriété est prouvée.
async fn load(st: &AppState, user_id: i64, guild_id: &str, template: Option<&str>) -> ApiResult<(DGuild, Vec<DChannel>, Plan)> {
    if let Some(link) = template {
        let (guild, channels) = fetch_template(st, link).await?;
        let plan = template_plan(&guild, &channels);
        return Ok((guild, channels, plan));
    }
    let gid = check_guild_id(guild_id)?;
    let (guild, channels, code) = load_verified(st, user_id, &gid).await?;
    let plan = build_plan(&guild, &channels, &code);
    Ok((guild, channels, plan))
}

fn template_plan(guild: &DGuild, channels: &[DChannel]) -> Plan {
    let mut plan = build_plan(guild, channels, "");
    plan.notes.push("Un modèle Discord ne contient ni emojis, ni stickers, ni sons, ni icône, ni bannière".into());
    plan
}

/// Code à donner comme nom de rôle sur Discord : propre au compte Zouplin et au serveur Discord.
fn verify_code(st: &AppState, user_id: i64, guild_id: &str) -> String {
    use hmac::{Hmac, Mac};
    let mut mac = <Hmac<sha2::Sha256> as Mac>::new_from_slice(&st.cfg.secret_key).expect("clé HMAC");
    mac.update(format!("discord-import|{user_id}|{guild_id}").as_bytes());
    format!("velox-{}", &hex::encode(mac.finalize().into_bytes())[..8])
}

/// Durée de validité d'une vérification par connexion Discord.
const OAUTH_VALID: Duration = Duration::from_secs(3600);

/// Propriété prouvée : connexion Discord récente. Le rôle portant le code, preuve plus faible (n'importe
/// quel membre pouvant créer un rôle suffit), n'est accepté que si la connexion Discord n'est pas configurée.
fn verified(st: &AppState, user_id: i64, guild: &DGuild, code: &str) -> bool {
    (st.cfg.discord_client_secret.is_none() && guild.roles.iter().any(|r| r.name.trim().eq_ignore_ascii_case(code)))
        || st.discord_verified.get(&(user_id, guild.id.clone())).is_some_and(|t| t.elapsed() < OAUTH_VALID)
}

// ------------------------------------------------------------------ Connexion Discord (OAuth2)

fn sign(st: &AppState, data: &str) -> String {
    use hmac::{Hmac, Mac};
    let mut mac = <Hmac<sha2::Sha256> as Mac>::new_from_slice(&st.cfg.secret_key).expect("clé HMAC");
    mac.update(format!("discord-oauth|{data}").as_bytes());
    hex::encode(mac.finalize().into_bytes())[..32].to_string()
}

/// `state` OAuth2 : compte Zouplin, serveur Discord et expiration (15 min), signés.
fn make_state(st: &AppState, user_id: i64, guild_id: &str) -> String {
    let data = format!("{user_id}.{guild_id}.{}", chrono::Utc::now().timestamp() + 900);
    format!("{data}.{}", sign(st, &data))
}

/// Autorisations reçues de Discord, en attente du code affiché dans le navigateur qui a autorisé :
/// (compte Zouplin, serveur Discord) → (code, date, essais).
static PENDING: once_cell::sync::Lazy<dashmap::DashMap<(i64, String), (String, Instant, u32)>> = once_cell::sync::Lazy::new(dashmap::DashMap::new);
/// `state` déjà utilisés : chacun ne sert qu'une fois.
static USED_STATES: once_cell::sync::Lazy<dashmap::DashMap<String, Instant>> = once_cell::sync::Lazy::new(dashmap::DashMap::new);
const CONFIRM_VALID: Duration = Duration::from_secs(600);

/// Vrai la première fois qu'un `state` est présenté.
fn use_state_once(state: &str) -> bool {
    USED_STATES.retain(|_, t| t.elapsed() < Duration::from_secs(1800));
    USED_STATES.insert(state.to_string(), Instant::now()).is_none()
}

fn read_state(st: &AppState, state: &str) -> Option<(i64, String)> {
    let (data, sig) = state.rsplit_once('.')?;
    if sign(st, data) != sig {
        return None;
    }
    let mut it = data.split('.');
    let (user, guild, exp) = (it.next()?.parse().ok()?, it.next()?.to_string(), it.next()?.parse::<i64>().ok()?);
    (exp > chrono::Utc::now().timestamp()).then_some((user, guild))
}

fn enc(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

#[derive(Deserialize)]
struct StartQ {
    guild_id: String,
}

/// Adresse de la page Discord : ajoute le bot (s'il n'y est pas) et prouve la propriété en un clic.
async fn oauth_start(State(st): State<AppState>, u: AuthUser, Query(q): Query<StartQ>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "discord_check")?;
    if st.cfg.discord_client_secret.is_none() {
        return Err(AppError::unavailable("La connexion avec Discord n'est pas configurée : utilisez le rôle de vérification"));
    }
    let gid = check_guild_id(&q.guild_id)?;
    let url = format!(
        "https://discord.com/oauth2/authorize?client_id={}&response_type=code&redirect_uri={}&scope={}&permissions={BOT_PERMISSIONS}&guild_id={gid}&disable_guild_select=true&state={}",
        st.cfg.discord_client_id,
        enc(&st.cfg.discord_redirect_uri),
        enc("identify guilds bot"),
        make_state(&st, u.id, &gid),
    );
    Ok(Json(json!({ "url": url })))
}

/// Attente côté client : la connexion Discord a-t-elle abouti ? (sans appeler Discord, donc sans limite)
async fn oauth_status(State(st): State<AppState>, u: AuthUser, Query(q): Query<StartQ>) -> Json<Value> {
    let ok = st.discord_verified.get(&(u.id, q.guild_id.trim().to_string())).is_some_and(|t| t.elapsed() < OAUTH_VALID);
    let key = (u.id, q.guild_id.trim().to_string());
    let pending = PENDING.get(&key).is_some_and(|p| p.1.elapsed() < CONFIRM_VALID);
    Json(json!({ "verified": ok, "pending": pending }))
}

#[derive(Deserialize)]
struct ConfirmReq {
    guild_id: String,
    code: String,
}

/// Dernière étape : le code affiché après l'autorisation Discord est recopié dans Zouplin. Un lien
/// d'autorisation envoyé à quelqu'un d'autre ne suffit donc pas à valider son serveur.
async fn oauth_confirm(State(st): State<AppState>, u: AuthUser, Json(r): Json<ConfirmReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "discord_check")?;
    let key = (u.id, check_guild_id(&r.guild_id)?);
    let typed: String = r.code.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_uppercase();
    let good = match PENDING.get_mut(&key) {
        Some(mut p) if p.1.elapsed() < CONFIRM_VALID && p.2 < 5 => {
            p.2 += 1;
            p.0 == typed
        }
        _ => return Err(AppError::bad_request("Code expiré : relancez la connexion avec Discord")),
    };
    if !good {
        return Err(AppError::bad_request("Code incorrect"));
    }
    PENDING.remove(&key);
    st.discord_verified.retain(|_, t| t.elapsed() < OAUTH_VALID);
    st.discord_verified.insert(key, Instant::now());
    Ok(Json(json!({ "verified": true })))
}

#[derive(Deserialize)]
struct CallbackQ {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}

/// Retour de Discord (navigateur de la personne) : vérifie ses droits sur le serveur Discord.
async fn oauth_callback(State(st): State<AppState>, Query(q): Query<CallbackQ>) -> Html<String> {
    let (ok, msg) = match oauth_finish(&st, q).await {
        Ok((name, code)) => (true, format!(
            "Pour finir la vérification du serveur Discord « {} », recopiez ce code dans Zouplin :<br><b style=\"display:block;margin:16px 0;font-size:28px;letter-spacing:.15em;color:#ededed\">{code}</b>Ne donnez ce code à personne : il permet de copier la structure de votre serveur Discord. Si vous n'avez pas lancé d'import vous-même, fermez cette page.",
            html_escape(&name)
        )),
        Err(m) => (false, m),
    };
    Html(format!(
        r#"<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Zouplin · Import Discord</title>
<body style="margin:0;font-family:Inter,Segoe UI,Arial,sans-serif;background:#000;color:#ededed;display:grid;place-items:center;min-height:100vh">
<div style="max-width:440px;padding:28px;background:#0a0a0a;border:1px solid #262626;border-radius:12px;text-align:center">
<div style="font-weight:800;letter-spacing:.2em;margin-bottom:16px">Zouplin</div><p style="font-weight:600">{title}</p><p style="color:#a3a3a3">{msg}</p></div></body></html>"#,
        title = if ok { "Encore une étape" } else { "Vérification impossible" },
    ))
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

async fn oauth_finish(st: &AppState, q: CallbackQ) -> Result<(String, String), String> {
    if q.error.is_some() {
        return Err("Autorisation annulée sur Discord. Revenez dans Zouplin pour réessayer.".into());
    }
    let state = q.state.unwrap_or_default();
    let (user_id, guild_id) = read_state(st, &state).ok_or("Lien expiré ou invalide : relancez la vérification depuis Zouplin.")?;
    // Une demande de liaison de compte (`link`) ne sert pas ici.
    if !guild_id.bytes().all(|b| b.is_ascii_digit()) {
        return Err("Lien invalide : relancez la vérification depuis Zouplin.".into());
    }
    let code = q.code.ok_or("Réponse de Discord incomplète.")?;
    // Un lien ne sert qu'une fois, et les échanges avec Discord sont limités par compte.
    if !use_state_once(&state) {
        return Err("Ce lien a déjà servi : relancez la vérification depuis Zouplin.".into());
    }
    st.actions.check(&st.db, user_id, "discord_check").map_err(|e| e.message)?;
    let secret = st.cfg.discord_client_secret.as_deref().ok_or("Connexion avec Discord non configurée.")?;
    let fail = |e: reqwest::Error| {
        tracing::warn!("import Discord, OAuth2 : {e}");
        "Discord ne répond pas, réessayez dans un instant.".to_string()
    };
    let res = st
        .http
        .post(format!("{}/oauth2/token", st.cfg.discord_api))
        .basic_auth(&st.cfg.discord_client_id, Some(secret))
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(format!("grant_type=authorization_code&code={}&redirect_uri={}", enc(&code), enc(&st.cfg.discord_redirect_uri)))
        .send()
        .await
        .map_err(fail)?;
    if !res.status().is_success() {
        tracing::warn!("import Discord, OAuth2 : échange du code refusé ({})", res.status());
        return Err("Discord a refusé la connexion : relancez la vérification depuis Zouplin.".into());
    }
    let tok: Value = res.json().await.map_err(fail)?;
    let access = tok["access_token"].as_str().ok_or("Réponse de Discord illisible.")?.to_string();
    // Serveurs de la personne (200 par page), jusqu'à trouver le bon.
    let mut after = String::from("0");
    for _ in 0..10 {
        let page: Vec<Value> = st
            .http
            .get(format!("{}/users/@me/guilds?limit=200&after={after}", st.cfg.discord_api))
            .bearer_auth(&access)
            .send()
            .await
            .map_err(fail)?
            .json()
            .await
            .map_err(fail)?;
        if let Some(g) = page.iter().find(|g| g["id"].as_str() == Some(guild_id.as_str())) {
            let perms: u64 = g["permissions"].as_str().and_then(|p| p.parse().ok()).unwrap_or(0);
            // Administrateur ou propriétaire : la copie lit aussi les salons masqués.
            if !(g["owner"].as_bool() == Some(true) || perms & ADMINISTRATOR != 0) {
                return Err("Il faut être propriétaire du serveur Discord ou y avoir la permission « Administrateur ».".into());
            }
            let confirm = uuid::Uuid::new_v4().simple().to_string()[..8].to_uppercase();
            PENDING.retain(|_, p| p.1.elapsed() < CONFIRM_VALID);
            PENDING.insert((user_id, guild_id), (confirm.clone(), Instant::now(), 0));
            return Ok((g["name"].as_str().unwrap_or("Discord").to_string(), confirm));
        }
        match page.last().and_then(|g| g["id"].as_str()) {
            Some(id) if page.len() == 200 => after = id.to_string(),
            _ => break,
        }
    }
    Err("Ce compte Discord n'est pas membre de ce serveur Discord.".into())
}

/// Lit et vérifie le serveur Discord ; erreur claire si le bot est absent ou la preuve manquante.
async fn load_verified(st: &AppState, user_id: i64, guild_id: &str) -> ApiResult<(DGuild, Vec<DChannel>, String)> {
    let code = verify_code(st, user_id, guild_id);
    let (guild, channels) = fetch(st, guild_id)
        .await?
        .ok_or_else(|| AppError::forbidden("Le bot Zouplin n'est pas sur ce serveur Discord : ajoutez-le d'abord"))?;
    if !verified(st, user_id, &guild, &code) {
        return Err(AppError::forbidden(format!("Vérification manquante : {}", if st.cfg.discord_client_secret.is_some() {
            "connectez-vous avec Discord".to_string()
        } else {
            format!("créez sur Discord un rôle nommé « {code} »")
        })));
    }
    Ok((guild, channels, code))
}

// ------------------------------------------------------------------ Emojis et stickers

/// Images téléchargées : (nom, adresse /media/…, type), et nombre d'échecs.
struct Downloaded {
    /// (nom, /media/…, type, emoji, volume)
    files: Vec<(String, String, &'static str, Option<String>, f32)>,
    failed: usize,
    /// Emplacements de la soundboard du serveur Zouplin de destination.
    sound_slots: i64,
}

/// Télécharge les emojis et stickers depuis le CDN de Discord (8 à la fois) et les enregistre dans les médias.
/// Format d'un son d'après ses premiers octets : MP3 (balise ID3 ou trame) ou OGG.
fn audio_ext(data: &[u8]) -> Option<&'static str> {
    if data.starts_with(b"OggS") {
        Some("ogg")
    } else if data.starts_with(b"ID3") || (data.len() > 1 && data[0] == 0xFF && data[1] & 0xE0 == 0xE0) {
        Some("mp3")
    } else {
        None
    }
}

async fn download_assets(st: &AppState, plan: &Plan) -> Downloaded {
    use futures::StreamExt;
    let results: Vec<Option<(String, String, &'static str, Option<String>, f32)>> = futures::stream::iter(plan.assets.iter().cloned())
        .map(|a| async move {
            let res = st.http.get(format!("{}{}", st.cfg.discord_cdn, a.path)).send().await.ok()?;
            if !res.status().is_success() {
                return None;
            }
            let data = res.bytes().await.ok()?;
            let ext = match a.ext {
                "gif" => (data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a")).then_some("gif"),
                "audio" => audio_ext(&data),
                _ => data.starts_with(b"\x89PNG\r\n\x1a\n").then_some("png"),
            }?;
            // Sons : 1 Mo comme sur Zouplin ; icône et bannière animées : 8 Mo ; emojis et stickers : 2 Mo.
            let max = match a.kind {
                "sound" => 1024 * 1024,
                "icon" | "banner" => 8 * 1024 * 1024,
                _ => 2 * 1024 * 1024,
            };
            if data.len() > max {
                return None;
            }
            let file = format!("{}.{ext}", uuid::Uuid::new_v4().simple());
            tokio::fs::create_dir_all(&st.cfg.media_dir).await.ok()?;
            tokio::fs::write(st.cfg.media_dir.join(&file), &data).await.ok()?;
            Some((a.name, format!("/media/{file}"), a.kind, a.emoji, a.volume))
        })
        .buffer_unordered(8)
        .collect()
        .await;
    let failed = results.iter().filter(|r| r.is_none()).count();
    Downloaded { files: results.into_iter().flatten().collect(), failed, sound_slots: 0 }
}

// ------------------------------------------------------------------ Routes

async fn info(State(st): State<AppState>, _u: AuthUser) -> Json<Value> {
    Json(json!({ "enabled": st.cfg.discord_bot_token.is_some(), "oauth": st.cfg.discord_client_secret.is_some(), "invite_url": invite_url(&st, None) }))
}

#[derive(Deserialize)]
struct CheckReq {
    #[serde(default)]
    guild_id: String,
    /// Lien de modèle Discord, à la place de l'identifiant du serveur.
    template: Option<String>,
}

/// Aperçu : bot présent ? vérification faite ? et ce qui sera recopié.
async fn check(State(st): State<AppState>, u: AuthUser, Json(r): Json<CheckReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "discord_check")?;
    if let Some(link) = &r.template {
        let (guild, channels) = fetch_template(&st, link).await?;
        return Ok(Json(json!({ "bot_present": true, "verified": true, "guild": { "id": guild.id, "name": guild.name }, "plan": plan_summary(&template_plan(&guild, &channels)) })));
    }
    let gid = check_guild_id(&r.guild_id)?;
    let code = verify_code(&st, u.id, &gid);
    let invite = invite_url(&st, Some(&gid));
    let Some((guild, channels)) = fetch(&st, &gid).await? else {
        return Ok(Json(json!({ "bot_present": false, "invite_url": invite, "code": code })));
    };
    let ok = verified(&st, u.id, &guild, &code);
    // Tant que la propriété n'est pas prouvée, seul le nom du serveur est montré.
    let admin = bot_is_admin(&guild, &st.cfg.discord_client_id);
    let mut out = json!({ "bot_present": true, "bot_admin": admin, "invite_url": invite, "code": code, "verified": ok, "guild": { "id": guild.id, "name": guild.name } });
    if ok {
        out["plan"] = plan_summary(&build_plan(&guild, &channels, &code));
    }
    Ok(Json(out))
}

#[derive(Deserialize)]
struct CreateReq {
    #[serde(default)]
    guild_id: String,
    template: Option<String>,
    name: Option<String>,
    #[serde(default)]
    is_public: bool,
}

/// Crée un nouveau serveur Zouplin, copie du serveur Discord.
async fn create(State(st): State<AppState>, u: AuthUser, Json(r): Json<CreateReq>) -> ApiResult<Json<Value>> {
    // Limites appliquées avant tout appel à Discord : les échecs comptent aussi.
    st.actions.check(&st.db, u.id, "server_create")?;
    st.actions.check(&st.db, u.id, "discord_import")?;
    let (guild, _, plan) = load(&st, u.id, &r.guild_id, r.template.as_deref()).await?;
    let (owned,): (i64,) = sqlx::query_as("SELECT count(*) FROM servers WHERE owner_id = $1").bind(u.id).fetch_one(&st.db).await?;
    if owned >= 100 && !u.is_owner() {
        return Err(AppError::bad_request("Limite de 100 serveurs créés atteinte"));
    }
    let name: String = r.name.as_deref().map(str::trim).filter(|n| !n.is_empty()).unwrap_or(&guild.name).chars().take(64).collect();
    let mut assets = download_assets(&st, &plan).await;
    assets.sound_slots = 48;
    let mut tx = st.db.begin().await?;
    let (sid,): (i64,) = sqlx::query_as("INSERT INTO servers (name, description, owner_id, is_public) VALUES ($1,$2,$3,$4) RETURNING id")
        .bind(&name)
        .bind(guild.description.clone().unwrap_or_default().chars().take(500).collect::<String>())
        .bind(u.id)
        .bind(r.is_public)
        .fetch_one(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO roles (server_id, name, permissions, is_default) VALUES ($1,'@everyone',$2,TRUE)")
        .bind(sid)
        .bind(perm::DEFAULT)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO server_members (server_id, user_id, accepted_rules) VALUES ($1,$2,TRUE)").bind(sid).bind(u.id).execute(&mut *tx).await?;
    let report = apply(&mut tx, sid, &plan, Mode::Fresh, &assets, u.id).await?;
    tx.commit().await?;
    servers::audit(&st, sid, u.id, "server_create", "server", Some(sid), json!({"name": name})).await;
    servers::audit(&st, sid, u.id, "discord_import", "server", Some(sid), json!({"guild_id": r.guild_id, "template": r.template, "counts": report["counts"]})).await;
    crate::users::unlock_achievement(&st, u.id, "first_server").await;
    let payload = servers::server_payload(&st, sid, u.id).await?;
    st.hub.send_user(u.id, &event("SERVER_CREATE", payload.clone()));
    Ok(Json(json!({ "server": payload, "report": report })))
}

#[derive(Deserialize)]
struct ImportReq {
    #[serde(default)]
    guild_id: String,
    template: Option<String>,
    /// Supprime d'abord salons, catégories et rôles existants (propriétaire seulement).
    #[serde(default)]
    replace: bool,
}

/// Importe la structure Discord dans un serveur Zouplin existant (propriétaire ou administrateur).
async fn import_into(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<ImportReq>) -> ApiResult<Json<Value>> {
    let perms = servers::member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    if perms != perm::ALL {
        return Err(AppError::forbidden("Il faut être propriétaire ou administrateur du serveur Zouplin"));
    }
    let (owner, official): (i64, bool) = sqlx::query_as("SELECT owner_id, is_official FROM servers WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    if official {
        return Err(AppError::forbidden("Import impossible sur le serveur officiel"));
    }
    if r.replace && owner != u.id {
        return Err(AppError::forbidden("Seul le propriétaire peut remplacer toute la structure du serveur"));
    }
    st.actions.check(&st.db, u.id, "discord_import")?;
    let (_, _, plan) = load(&st, u.id, &r.guild_id, r.template.as_deref()).await?;
    let mut assets = download_assets(&st, &plan).await;
    assets.sound_slots = crate::features::soundboard::slots(&st, id, "sound").await?;
    let top = servers::top_role_position(&st, id, u.id).await?;
    let mut tx = st.db.begin().await?;
    let report = apply(&mut tx, id, &plan, if r.replace { Mode::Replace } else { Mode::Add { top } }, &assets, u.id).await?;
    tx.commit().await?;
    servers::audit(&st, id, u.id, "discord_import", "server", Some(id), json!({"guild_id": r.guild_id, "template": r.template, "replace": r.replace, "counts": report["counts"]})).await;
    servers::broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(json!({ "server_id": id, "report": report })))
}

// ------------------------------------------------------------------ Application en base

enum Mode {
    /// Serveur neuf (seulement @everyone).
    Fresh,
    /// Tout remplacer : salons, catégories et rôles existants supprimés.
    Replace,
    /// Ajouter à l'existant ; les rôles importés passent juste sous le rôle le plus haut de la personne.
    Add { top: i32 },
}

async fn apply(tx: &mut sqlx::PgConnection, sid: i64, plan: &Plan, mode: Mode, assets: &Downloaded, creator: i64) -> ApiResult<Value> {
    let fresh = matches!(mode, Mode::Fresh | Mode::Replace);
    if matches!(mode, Mode::Replace) {
        sqlx::query("UPDATE servers SET welcome_channel_id = NULL WHERE id = $1").bind(sid).execute(&mut *tx).await?;
        sqlx::query("DELETE FROM channels WHERE server_id = $1").bind(sid).execute(&mut *tx).await?;
        sqlx::query("DELETE FROM categories WHERE server_id = $1").bind(sid).execute(&mut *tx).await?;
        sqlx::query("DELETE FROM roles WHERE server_id = $1 AND NOT is_default").bind(sid).execute(&mut *tx).await?;
    }
    // @everyone : permissions de Discord (en ajout, on ne touche pas au rôle par défaut existant).
    let (everyone,): (i64,) = sqlx::query_as("SELECT id FROM roles WHERE server_id = $1 AND is_default").bind(sid).fetch_one(&mut *tx).await?;
    if fresh {
        sqlx::query("UPDATE roles SET permissions = $2 WHERE id = $1").bind(everyone).bind(plan.everyone_perms & !perm::ADMINISTRATOR).execute(&mut *tx).await?;
    }

    // Rôles, du plus bas au plus haut.
    let n = plan.roles.len() as i32;
    let floor = match mode {
        Mode::Add { top } => {
            let (maxpos,): (Option<i32>,) = sqlx::query_as("SELECT max(position) FROM roles WHERE server_id = $1").bind(sid).fetch_one(&mut *tx).await?;
            // Propriétaire : au-dessus de tout ; administrateur : sous son rôle le plus haut (qui remonte d'autant).
            let floor = if top == i32::MAX { maxpos.unwrap_or(0) + 1 } else { top.max(1) };
            sqlx::query("UPDATE roles SET position = position + $2 WHERE server_id = $1 AND NOT is_default AND position >= $3")
                .bind(sid).bind(n).bind(floor).execute(&mut *tx).await?;
            floor
        }
        _ => 1,
    };
    let mut role_ids = Vec::with_capacity(plan.roles.len());
    for (i, r) in plan.roles.iter().enumerate() {
        let (rid,): (i64,) = sqlx::query_as("INSERT INTO roles (server_id, name, color, permissions, position, hoist) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id")
            .bind(sid).bind(&r.name).bind(&r.color).bind(r.permissions).bind(floor + i as i32).bind(r.hoist)
            .fetch_one(&mut *tx).await?;
        role_ids.push(rid);
    }

    // Catégories puis salons, après l'existant.
    let (cat_base,): (i32,) = sqlx::query_as("SELECT coalesce(max(position) + 1, 0) FROM categories WHERE server_id = $1").bind(sid).fetch_one(&mut *tx).await?;
    let mut cat_ids = Vec::with_capacity(plan.categories.len());
    for (i, name) in plan.categories.iter().enumerate() {
        let name = if name.is_empty() { "Catégorie" } else { name.as_str() };
        let (cid,): (i64,) = sqlx::query_as("INSERT INTO categories (server_id, name, position) VALUES ($1,$2,$3) RETURNING id")
            .bind(sid).bind(name).bind(cat_base + i as i32).fetch_one(&mut *tx).await?;
        cat_ids.push(cid);
    }
    let (chan_base,): (i32,) = sqlx::query_as("SELECT coalesce(max(position) + 1, 0) FROM channels WHERE server_id = $1 AND kind <> 'thread'")
        .bind(sid).fetch_one(&mut *tx).await?;
    let mut forums = Vec::new();
    let mut overwrites = 0;
    let mut welcome = None;
    let mut converted = Vec::new();
    for (i, c) in plan.channels.iter().enumerate() {
        let (cid,): (i64,) = sqlx::query_as(
            "INSERT INTO channels (server_id, category_id, kind, name, topic, position, slowmode) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
        )
        .bind(sid).bind(c.category.map(|x| cat_ids[x])).bind(c.kind).bind(&c.name).bind(&c.topic).bind(chan_base + i as i32).bind(c.slowmode)
        .fetch_one(&mut *tx).await?;
        for (t, allow, deny) in &c.overwrites {
            let target = match t {
                Target::Everyone => everyone,
                Target::Role(x) => role_ids[*x],
            };
            sqlx::query("INSERT INTO channel_overwrites (channel_id, kind, target_id, allow, deny) VALUES ($1,'role',$2,$3,$4)
                         ON CONFLICT (channel_id, kind, target_id) DO UPDATE SET allow = channel_overwrites.allow | EXCLUDED.allow, deny = channel_overwrites.deny | EXCLUDED.deny")
                .bind(cid).bind(target).bind(allow).bind(deny).execute(&mut *tx).await?;
            overwrites += 1;
        }
        if c.forum {
            forums.push(cid);
        }
        if let Some(what) = c.converted {
            converted.push(format!("#{} ({what})", c.name));
        }
        if plan.welcome == Some(i) {
            welcome = Some(cid);
        }
    }
    if let Some(w) = welcome {
        sqlx::query("UPDATE servers SET welcome_channel_id = $2 WHERE id = $1 AND (welcome_channel_id IS NULL OR $3)")
            .bind(sid).bind(w).bind(fresh).execute(&mut *tx).await?;
    }
    // Forums : bot « fils automatiques » activé sur ces salons.
    if !forums.is_empty() {
        let cfg: Option<Value> = sqlx::query_scalar("SELECT config FROM server_bots WHERE server_id = $1 AND bot = 'autothread'").bind(sid).fetch_optional(&mut *tx).await?;
        let mut list: Vec<i64> = if fresh { Vec::new() } else { cfg.as_ref().and_then(|c| c["channels"].as_array()).map(|a| a.iter().filter_map(Value::as_i64).collect()).unwrap_or_default() };
        list.extend(&forums);
        let mut cfg = cfg.filter(|c| c.is_object()).unwrap_or(json!({}));
        cfg["channels"] = json!(list);
        sqlx::query("INSERT INTO server_bots (server_id, bot, enabled, config) VALUES ($1,'autothread',TRUE,$2)
                     ON CONFLICT (server_id, bot) DO UPDATE SET enabled = TRUE, config = EXCLUDED.config")
            .bind(sid).bind(cfg).execute(&mut *tx).await?;
    }
    // Icône et bannière : remplacées sur un serveur neuf ou remplacé, sinon seulement si absentes.
    let mut images = Vec::new();
    for (_, url, kind, _, _) in assets.files.iter().filter(|f| matches!(f.2, "icon" | "banner")) {
        let col = if *kind == "icon" { "icon_url" } else { "banner_url" };
        let sql = if fresh { format!("UPDATE servers SET {col} = $2 WHERE id = $1") } else { format!("UPDATE servers SET {col} = coalesce({col}, $2) WHERE id = $1") };
        sqlx::query(&sql).bind(sid).bind(url).execute(&mut *tx).await?;
        images.push(*kind);
    }
    // Soundboard : dans la limite des emplacements du serveur, sans doublon de nom.
    let mut sounds = 0usize;
    let mut sounds_over = 0usize;
    for (name, url, _, emoji, volume) in assets.files.iter().filter(|f| f.2 == "sound") {
        let (count, exists): (i64, bool) = sqlx::query_as("SELECT count(*), coalesce(bool_or(name = $2), FALSE) FROM server_sounds WHERE server_id = $1")
            .bind(sid).bind(name).fetch_one(&mut *tx).await?;
        if exists {
            continue;
        }
        if count >= assets.sound_slots {
            sounds_over += 1;
            continue;
        }
        sqlx::query("INSERT INTO server_sounds (server_id, name, emoji, url, volume, creator_id) VALUES ($1,$2,$3,$4,$5,$6)")
            .bind(sid).bind(name).bind(emoji).bind(url).bind(volume).bind(creator).execute(&mut *tx).await?;
        sounds += 1;
    }
    // Emojis et stickers : 200 par type au plus, sans doublon de nom avec l'existant.
    let mut added = [0usize; 2];
    let mut over = 0;
    for (name, url, kind, _, _) in assets.files.iter().filter(|f| matches!(f.2, "emoji" | "sticker")) {
        let (count, exists): (i64, bool) = sqlx::query_as(
            "SELECT count(*), coalesce(bool_or(name = $3), FALSE) FROM emojis WHERE server_id = $1 AND kind = $2",
        )
        .bind(sid).bind(kind).bind(name).fetch_one(&mut *tx).await?;
        if exists {
            continue;
        }
        if count >= 200 {
            over += 1;
            continue;
        }
        sqlx::query("INSERT INTO emojis (server_id, name, url, kind, creator_id) VALUES ($1,$2,$3,$4,$5)")
            .bind(sid).bind(name).bind(url).bind(kind).bind(creator).execute(&mut *tx).await?;
        added[usize::from(*kind == "sticker")] += 1;
    }
    let mut notes = plan.notes.clone();
    if assets.failed > 0 {
        notes.push(format!("Fichiers impossibles à télécharger depuis Discord ({}) : emojis, stickers, sons, icône ou bannière", assets.failed));
    }
    if sounds_over > 0 {
        notes.push(format!("Sons au-delà des {} emplacements de la soundboard non copiés ({sounds_over}) : boostez le serveur pour en avoir plus", assets.sound_slots));
    }
    if over > 0 {
        notes.push(format!("Emojis ou stickers au-delà de la limite de 200 par serveur non copiés ({over})"));
    }
    if !converted.is_empty() {
        notes.insert(0, format!("Salons convertis : {} (forums et médias : fils automatiques activés)", converted.join(", ")));
    }
    Ok(json!({
        "counts": {
            "roles": role_ids.len(),
            "categories": cat_ids.len(),
            "channels": plan.channels.len(),
            "forums": forums.len(),
            "overwrites": overwrites,
            "emojis": added[0],
            "stickers": added[1],
            "sounds": sounds,
            "icon": images.contains(&"icon"),
            "banner": images.contains(&"banner"),
        },
        "notes": notes,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn role(id: &str, name: &str, pos: i32, perms: u64) -> DRole {
        DRole { id: id.into(), name: name.into(), color: 0, hoist: false, position: pos, permissions: perms.to_string(), managed: false, icon: None, unicode_emoji: None, tags: None }
    }

    fn chan(id: &str, kind: u8, name: &str, pos: i32, parent: Option<&str>, ow: Vec<DOverwrite>) -> DChannel {
        DChannel { id: id.into(), kind, name: name.into(), position: pos, parent_id: parent.map(Into::into), topic: None, rate_limit_per_user: None, permission_overwrites: ow }
    }

    #[test]
    fn state_roundtrip() {
        // Signature seule (pas de base) : même calcul que make_state / read_state.
        let key = [7u8; 32];
        let sign = |d: &str| {
            use hmac::{Hmac, Mac};
            let mut m = <Hmac<sha2::Sha256> as Mac>::new_from_slice(&key).unwrap();
            m.update(format!("discord-oauth|{d}").as_bytes());
            hex::encode(m.finalize().into_bytes())[..32].to_string()
        };
        let data = "42.111111111111111111.9999999999";
        assert_eq!(sign(data), sign(data));
        assert_ne!(sign(data), sign("43.111111111111111111.9999999999"));
        assert_eq!(enc("identify guilds bot"), "identify+guilds+bot");
    }

    #[test]
    fn permissions() {
        // VIEW_CHANNEL | SEND_MESSAGES | CONNECT
        assert_eq!(map_perms(&((1u64 << 10) | (1 << 11) | (1 << 20)).to_string()), perm::VIEW_CHANNELS | perm::SEND_MESSAGES | perm::CONNECT);
        assert_eq!(map_perms("8"), perm::ADMINISTRATOR);
        assert_eq!(map_perms(&(1u64 << 13).to_string()), perm::MANAGE_MESSAGES | perm::PIN_MESSAGES);
        // Permissions sans équivalent (TTS, liens intégrés, historique) ignorées ; texte invalide = 0.
        assert_eq!(map_perms(&((1u64 << 12) | (1 << 14) | (1 << 16)).to_string()), 0);
        assert_eq!(map_perms("abc"), 0);
        assert_eq!(map_perms(&u64::MAX.to_string()) & !perm::ALL, 0);
    }

    #[test]
    fn plan_order_and_mapping() {
        let mut managed = role("5", "Bot", 3, 0);
        managed.managed = true;
        let mut colored = role("3", "Modo", 2, 1 << 13);
        colored.color = 0x3498db;
        colored.hoist = true;
        let guild = DGuild {
            id: "1".into(),
            name: "Test".into(),
            description: None,
            system_channel_id: Some("12".into()),
            rules_channel_id: Some("12".into()),
            public_updates_channel_id: Some("77".into()),
            safety_alerts_channel_id: Some("77".into()),
            roles: vec![role("1", "@everyone", 0, (1 << 10) | (1 << 11)), colored, role("4", "Admin", 4, 8), role("2", "Membre", 1, 0), managed, role("6", "velox-abcd1234", 5, 0)],
            emojis: vec![
                DEmoji { id: Some("50".into()), name: Some("pepe-ok".into()), animated: false },
                DEmoji { id: Some("51".into()), name: Some("danse".into()), animated: true },
            ],
            stickers: vec![
                DSticker { id: "60".into(), name: "Gros chat".into(), format_type: 1 },
                DSticker { id: "61".into(), name: "anim".into(), format_type: 3 },
            ],
            icon: Some("abc".into()),
            banner: Some("a_def".into()),
            sounds: vec![
                DSound { sound_id: "70".into(), name: "Applaudissements".into(), volume: Some(0.5), emoji_name: Some("👏".into()), emoji_id: None },
                DSound { sound_id: "71".into(), name: "  ".into(), volume: None, emoji_name: None, emoji_id: None },
            ],
        };
        let deny_view = DOverwrite { id: "1".into(), kind: 0, allow: "0".into(), deny: (1u64 << 10).to_string() };
        let allow_mod = DOverwrite { id: "3".into(), kind: 0, allow: (1u64 << 10).to_string(), deny: "0".into() };
        let member = DOverwrite { id: "99".into(), kind: 1, allow: "1024".into(), deny: "0".into() };
        let bot = DOverwrite { id: "5".into(), kind: 0, allow: "1024".into(), deny: "0".into() };
        let channels = vec![
            chan("20", 4, "Vocal", 1, None, vec![]),
            chan("10", 4, "Infos", 0, None, vec![]),
            chan("21", 2, "Salon vocal", 0, Some("20"), vec![]),
            chan("13", 2, "Radio", 0, Some("10"), vec![]),
            chan("12", 0, "Bienvenue Ici", 1, Some("10"), vec![]),
            chan("11", 5, "annonces", 2, Some("10"), vec![]),
            chan("14", 15, "aide", 3, Some("10"), vec![deny_view, allow_mod, member, bot]),
            chan("30", 0, "sans-categorie", 9, None, vec![]),
            chan("31", 11, "un-fil", 0, Some("12"), vec![]),
            chan("32", 13, "Scène", 1, Some("20"), vec![]),
        ];
        let plan = build_plan(&guild, &channels, "velox-abcd1234");
        assert_eq!(plan.everyone_perms, perm::VIEW_CHANNELS | perm::SEND_MESSAGES);
        let names: Vec<_> = plan.roles.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(names, ["Membre", "Modo", "Admin"]);
        assert_eq!(plan.roles[1].color.as_deref(), Some("#3498db"));
        assert!(plan.roles[1].hoist);
        assert_eq!(plan.roles[2].permissions, perm::ADMINISTRATOR);
        assert_eq!(plan.categories, ["Infos", "Vocal"]);
        let order: Vec<_> = plan.channels.iter().map(|c| (c.name.as_str(), c.kind, c.category)).collect();
        assert_eq!(
            order,
            [
                ("sans-categorie", "text", None),
                ("bienvenue-ici", "text", Some(0)),
                ("annonces", "announcement", Some(0)),
                ("aide", "text", Some(0)),
                ("Radio", "voice", Some(0)),
                ("Salon vocal", "voice", Some(1)),
                ("Scène", "stage", Some(1)),
            ]
        );
        let aide = &plan.channels[3];
        assert!(aide.forum);
        assert_eq!(aide.overwrites, vec![(Target::Everyone, 0, perm::VIEW_CHANNELS), (Target::Role(1), perm::VIEW_CHANNELS, 0)]);
        assert_eq!(plan.member_overwrites, 1);
        assert_eq!(plan.welcome, Some(1));
        assert!(plan.notes.iter().any(|n| n.contains("Bot")));
        assert!(plan.notes.iter().any(|n| n.contains("un-fil")));
        assert!(plan.notes.iter().any(|n| n.contains("au moins 1")));
        let assets: Vec<_> = plan.assets.iter().map(|a| (a.name.as_str(), a.path.as_str(), a.kind)).collect();
        assert_eq!(
            assets,
            [
                ("pepe_ok", "/emojis/50.png?size=128", "emoji"),
                ("danse", "/emojis/51.gif?size=128", "emoji"),
                ("Gros_chat", "/stickers/60.png?size=320", "sticker"),
                ("icon", "/icons/1/abc.png?size=512", "icon"),
                ("banner", "/banners/1/a_def.gif?size=1024", "banner"),
                ("Applaudissements", "/soundboard-sounds/70", "sound"),
            ]
        );
        let son = plan.assets.last().unwrap();
        assert_eq!((son.ext, son.emoji.as_deref(), son.volume), ("audio", Some("👏"), 0.5));
        assert_eq!(audio_ext(b"OggS\0"), Some("ogg"));
        assert_eq!(audio_ext(b"ID3\x04"), Some("mp3"));
        assert_eq!(audio_ext(&[0xFF, 0xFB, 0x90]), Some("mp3"));
        assert_eq!(audio_ext(b"<html>"), None);
        assert!(plan.notes.iter().any(|n| n.contains("Lottie non copiés (1)")));
    }

    #[test]
    fn bot_admin_detecte() {
        let mut g: DGuild = serde_json::from_value(serde_json::json!({ "id": "1", "name": "x", "roles": [] })).unwrap();
        let mut bot = role("9", "Zouplin", 2, 1 << 10);
        bot.managed = true;
        bot.tags = Some(DRoleTags { bot_id: Some("42".into()) });
        g.roles = vec![role("1", "@everyone", 0, 8), bot.clone()];
        // L'Administrateur d'un autre rôle ne compte pas : seul celui du bot.
        assert!(!bot_is_admin(&g, "42"));
        bot.permissions = ((1u64 << 3) | (1 << 10)).to_string();
        g.roles[1] = bot;
        assert!(bot_is_admin(&g, "42"));
        assert!(!bot_is_admin(&g, "7"));
    }

    #[test]
    fn modele_discord() {
        for l in ["https://discord.new/hgM48av5Q69A", "discord.com/template/hgM48av5Q69A", " hgM48av5Q69A ", "https://discord.new/hgM48av5Q69A?x=1"] {
            assert_eq!(template_code(l).unwrap(), "hgM48av5Q69A");
        }
        for l in ["", "https://evil.example/abc", "../../users/@me", "abc/def", "discord.new/"] {
            assert!(template_code(l).is_err(), "{l}");
        }
        let t = json!({ "serialized_source_guild": { "name": "Club", "system_channel_id": 2, "icon": "a_x",
            "roles": [{ "id": 0, "name": "@everyone", "permissions": "1024", "color": 0 }, { "id": 1, "name": "Équipe", "permissions": "8", "color": 255, "hoist": true }],
            "channels": [{ "id": 1, "type": 4, "name": "Infos" }, { "id": 2, "type": 0, "name": "accueil", "parent_id": 1, "topic": null,
                "permission_overwrites": [{ "id": 0, "type": 0, "allow": "0", "deny": "2048" }, { "id": 1, "type": 0, "allow": "2048", "deny": "0" }] }] } });
        let (g, c) = template_guild(&t).unwrap();
        let p = template_plan(&g, &c);
        assert_eq!((p.roles.len(), p.roles[0].name.as_str(), p.categories.len(), p.channels.len()), (1, "Équipe", 1, 1));
        assert_eq!(p.everyone_perms, perm::VIEW_CHANNELS);
        assert_eq!(p.channels[0].category, Some(0));
        assert_eq!(p.channels[0].overwrites, vec![(Target::Everyone, 0, perm::SEND_MESSAGES), (Target::Role(0), perm::SEND_MESSAGES, 0)]);
        assert_eq!(p.welcome, Some(0));
        assert!(p.assets.is_empty());
        assert!(template_guild(&json!({ "message": "404" })).is_none());
    }

    #[test]
    fn bot_en_lecture_seule() {
        // Le jeton du bot ne sert qu'aux requêtes GET : aucune requête d'écriture vers l'API Discord,
        // hormis l'échange du code OAuth2 (qui n'utilise pas le jeton du bot et ne touche pas au serveur).
        let src = include_str!("mod.rs");
        let code = &src[..src.find("#[cfg(test)]").unwrap()];
        for m in [".patch(", ".put(", ".delete(", "Method::POST", "Method::PATCH", "Method::PUT", "Method::DELETE"] {
            assert!(!code.contains(m), "requête d'écriture trouvée : {m}");
        }
        assert_eq!(code.matches(".post(").count(), 1, "seul l'échange du code OAuth2 peut utiliser POST");
        assert!(code.contains(".post(format!(\"{}/oauth2/token\""));
    }

    /// Écritures en base (icône, bannière, sons). À lancer sur un schéma de test seulement :
    /// SBTEST_DB=<url avec search_path> SBTEST_SID=<serveur> SBTEST_UID=<compte> cargo test -- --ignored import_en_base
    #[tokio::test]
    #[ignore]
    async fn import_en_base() {
        let db = sqlx::PgPool::connect(&std::env::var("SBTEST_DB").unwrap()).await.unwrap();
        let sid: i64 = std::env::var("SBTEST_SID").unwrap().parse().unwrap();
        let uid: i64 = std::env::var("SBTEST_UID").unwrap().parse().unwrap();
        let plan = Plan { everyone_perms: 0, roles: vec![], categories: vec![], channels: vec![], welcome: None, notes: vec![], member_overwrites: 0, assets: vec![] };
        let files = vec![
            ("icon".to_string(), "/media/sb-icon.png".to_string(), "icon", None, 1.0),
            ("ER".to_string(), "/media/sb-son0.ogg".to_string(), "sound", Some("🛬".to_string()), 0.6),
            ("POUBELLE".to_string(), "/media/sb-son1.ogg".to_string(), "sound", Some("🗑️".to_string()), 1.0),
            ("Trop".to_string(), "/media/sb-son1.ogg".to_string(), "sound", None, 1.0),
        ];
        let assets = Downloaded { files, failed: 0, sound_slots: 2 };
        let mut tx = db.begin().await.unwrap();
        let report = apply(&mut tx, sid, &plan, Mode::Add { top: 1000 }, &assets, uid).await.unwrap();
        tx.commit().await.unwrap();
        assert_eq!(report["counts"]["sounds"], 2);
        assert_eq!(report["counts"]["icon"], true);
        assert!(report["notes"].to_string().contains("emplacements de la soundboard"));
        let icon: Option<String> = sqlx::query_scalar("SELECT icon_url FROM servers WHERE id = $1").bind(sid).fetch_one(&db).await.unwrap();
        assert_eq!(icon.as_deref(), Some("/media/sb-icon.png"));
        let sons: Vec<(String, Option<String>, f32)> = sqlx::query_as("SELECT name, emoji, volume FROM server_sounds WHERE server_id = $1 ORDER BY id").bind(sid).fetch_all(&db).await.unwrap();
        assert_eq!(sons, vec![("ER".into(), Some("🛬".into()), 0.6), ("POUBELLE".into(), Some("🗑️".into()), 1.0)]);
        println!("rapport : {report}");
    }
}
