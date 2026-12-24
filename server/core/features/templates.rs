//! Modèles de serveur : créer un serveur prêt à l'emploi (gaming, étude, communauté).

use std::collections::HashMap;

use axum::{routing::get, Json, Router};
use serde_json::{json, Value};

use crate::{
    error::{ApiResult, AppError},
    servers::perm,
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/server-templates", get(list))
}

type Chan = (&'static str, &'static str, &'static str, bool); // nom, type, sujet, « Créer un salon »
type Cat = (&'static str, &'static [Chan]);
type Role = (&'static str, &'static str, &'static str, i64, bool); // nom, couleur, icône, permissions, affiché à part
struct Template {
    id: &'static str,
    name: &'static str,
    description: &'static str,
    icon: &'static str,
    cats: &'static [Cat],
    roles: &'static [Role],
    rules: &'static str,
    /// Salon (nom) recevant les étiquettes de forum, et ses étiquettes.
    forum: Option<(&'static str, &'static [(&'static str, &'static str)])>,
}

const MOD: i64 = perm::DEFAULT | perm::MANAGE_MESSAGES | perm::KICK_MEMBERS | perm::BAN_MEMBERS | perm::VIEW_AUDIT_LOG | perm::PIN_MESSAGES | perm::MANAGE_EVENTS | perm::MANAGE_NICKNAMES;

const TEMPLATES: &[Template] = &[
    Template {
        id: "gaming",
        name: "Gaming",
        description: "Pour jouer ensemble : recherche de joueurs, clips, vocaux par équipe et salons temporaires.",
        icon: "🎮",
        cats: &[
            ("Infos", &[("règles", "text", "Le règlement du serveur", false), ("annonces", "announcement", "Nouveautés et tournois", false)]),
            ("Discussions", &[
                ("général", "text", "", false),
                ("recherche-de-joueurs", "text", "Trouvez des coéquipiers : jeu, plateforme, niveau", false),
                ("clips", "text", "Vos meilleurs moments", false),
            ]),
            ("Vocal", &[("Créer un salon", "voice", "", true), ("Équipe 1", "voice", "", false), ("Équipe 2", "voice", "", false), ("Tournois", "stage", "", false)]),
        ],
        roles: &[("Modérateur", "#60a5fa", "🛡️", MOD, true), ("Streamer", "#a78bfa", "🎥", perm::DEFAULT | perm::CREATE_THREADS, true), ("Joueur", "#34d399", "🎮", perm::DEFAULT, false)],
        rules: "# Règlement\n\n1. Respect et fair-play.\n2. Pas de triche ni de spam.\n3. Les liens vers d'autres serveurs vont dans le bon salon.",
        forum: Some(("recherche-de-joueurs", &[("PC", "💻"), ("Console", "🎮"), ("Mobile", "📱"), ("Complet", "✅")])),
    },
    Template {
        id: "etude",
        name: "Étude",
        description: "Pour réviser à plusieurs : questions avec étiquettes, ressources, salles de travail en vocal.",
        icon: "📚",
        cats: &[
            ("Infos", &[("annonces", "announcement", "Dates importantes", false), ("règles", "text", "", false)]),
            ("Travail", &[
                ("général", "text", "", false),
                ("questions", "text", "Une question par message : un fil s'ouvre pour y répondre", false),
                ("ressources", "text", "Cours, fiches et liens utiles", false),
                ("devoirs", "text", "", false),
            ]),
            ("Vocal", &[("Bibliothèque (silence)", "voice", "", false), ("Révisions", "voice", "", false), ("Créer un salon", "voice", "", true), ("Cours", "stage", "", false)]),
        ],
        roles: &[("Professeur", "#f59e0b", "🎓", MOD, true), ("Tuteur", "#60a5fa", "🧑‍🏫", perm::DEFAULT | perm::PIN_MESSAGES | perm::MANAGE_MESSAGES, true), ("Élève", "#9aa4b2", "📘", perm::DEFAULT, false)],
        rules: "# Règlement\n\n1. Entraide et bienveillance.\n2. Pas de triche aux examens.\n3. Une question par message dans #questions.",
        forum: Some(("questions", &[("Question", "❓"), ("Résolu", "✅"), ("Maths", "📐"), ("Langues", "🗣️"), ("Sciences", "🔬")])),
    },
    Template {
        id: "communaute",
        name: "Communauté",
        description: "Pour une communauté : présentations, suggestions, événements sur scène et détente.",
        icon: "🌍",
        cats: &[
            ("Bienvenue", &[("règles", "text", "", false), ("annonces", "announcement", "", false), ("présentations", "text", "Présentez-vous !", false)]),
            ("Discussions", &[("général", "text", "", false), ("médias", "text", "Photos, vidéos, musique", false), ("suggestions", "text", "Une idée par message", false)]),
            ("Événements", &[("événements", "announcement", "", false), ("Scène", "stage", "", false)]),
            ("Vocal", &[("Détente", "voice", "", false), ("Créer un salon", "voice", "", true)]),
        ],
        roles: &[("Modérateur", "#60a5fa", "🛡️", MOD, true), ("Animateur", "#f472b6", "🎤", perm::DEFAULT | perm::MANAGE_EVENTS, true), ("Membre", "#9aa4b2", "🌱", perm::DEFAULT, false)],
        rules: "# Règlement\n\n1. Respectez les autres membres.\n2. Pas de spam ni de publicité sans accord.\n3. Restez dans le sujet de chaque salon.",
        forum: Some(("suggestions", &[("Idée", "💡"), ("Acceptée", "✅"), ("Refusée", "❌"), ("En cours", "🛠️")])),
    },
];

async fn list() -> Json<Value> {
    Json(Value::Array(
        TEMPLATES
            .iter()
            .map(|t| {
                json!({"id": t.id, "name": t.name, "description": t.description, "icon": t.icon,
                       "categories": t.cats.iter().map(|(c, ch)| json!({"name": c, "channels": ch.iter().map(|x| json!({"name": x.0, "kind": x.1})).collect::<Vec<_>>()})).collect::<Vec<_>>(),
                       "roles": t.roles.iter().map(|r| r.0).collect::<Vec<_>>()})
            })
            .collect(),
    ))
}

/// Supprime la structure par défaut d'un serveur tout neuf (catégories et salons).
async fn clear_default(st: &AppState, sid: i64) -> ApiResult<()> {
    sqlx::query("DELETE FROM channels WHERE server_id = $1").bind(sid).execute(&st.db).await?;
    sqlx::query("DELETE FROM categories WHERE server_id = $1").bind(sid).execute(&st.db).await?;
    Ok(())
}

/// Applique un modèle à un serveur qui vient d'être créé.
pub async fn apply_template(st: &AppState, sid: i64, template: &str) -> ApiResult<()> {
    let t = TEMPLATES.iter().find(|t| t.id == template).ok_or_else(|| AppError::bad_request("Modèle inconnu"))?;
    clear_default(st, sid).await?;
    let mut first_text = None;
    let mut by_name: HashMap<&str, i64> = HashMap::new();
    for (ci, (cat, chans)) in t.cats.iter().enumerate() {
        let (cid,): (i64,) = sqlx::query_as("INSERT INTO categories (server_id, name, position) VALUES ($1,$2,$3) RETURNING id")
            .bind(sid)
            .bind(cat)
            .bind(ci as i32)
            .fetch_one(&st.db)
            .await?;
        for (pi, (name, kind, topic, temp)) in chans.iter().enumerate() {
            let (id,): (i64,) = sqlx::query_as(
                "INSERT INTO channels (server_id, category_id, kind, name, topic, position, temp_creator) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
            )
            .bind(sid)
            .bind(cid)
            .bind(kind)
            .bind(name)
            .bind(topic)
            .bind(pi as i32)
            .bind(*temp)
            .fetch_one(&st.db)
            .await?;
            by_name.insert(name, id);
            if *kind == "text" && *name == "général" {
                first_text = Some(id);
            }
        }
    }
    let n = t.roles.len() as i32;
    for (i, (name, color, icon, p, hoist)) in t.roles.iter().enumerate() {
        sqlx::query("INSERT INTO roles (server_id, name, color, icon, permissions, position, hoist) VALUES ($1,$2,$3,$4,$5,$6,$7)")
            .bind(sid)
            .bind(name)
            .bind(color)
            .bind(icon)
            .bind(p)
            .bind(n - i as i32)
            .bind(hoist)
            .execute(&st.db)
            .await?;
    }
    if let Some((chan, tags)) = t.forum {
        if let Some(id) = by_name.get(chan) {
            let list: Vec<Value> = tags.iter().enumerate().map(|(i, (n, e))| json!({"id": format!("t{i}"), "name": n, "emoji": e, "color": null})).collect();
            sqlx::query("UPDATE channels SET forum_tags = $2 WHERE id = $1").bind(id).bind(Value::Array(list)).execute(&st.db).await?;
            // Les questions / suggestions ouvrent chacune leur fil.
            sqlx::query(
                "INSERT INTO server_bots (server_id, bot, enabled, config) VALUES ($1, 'autothread', TRUE, $2)
                 ON CONFLICT (server_id, bot) DO UPDATE SET enabled = TRUE, config = EXCLUDED.config",
            )
            .bind(sid)
            .bind(json!({"channels": [id]}))
            .execute(&st.db)
            .await?;
        }
    }
    sqlx::query("UPDATE servers SET rules = $2, welcome_channel_id = $3 WHERE id = $1").bind(sid).bind(t.rules).bind(first_text).execute(&st.db).await?;
    Ok(())
}
