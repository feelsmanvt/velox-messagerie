//! Droits de l'équipe Zouplin, grade par grade. Seul endroit où ils sont décidés : chaque action du serveur
//! passe par `require`, l'application ne fait que cacher les menus inutiles.

use serde_json::{json, Value};

use super::AuthUser;
use crate::{
    error::{ApiResult, AppError},
    state::AppState,
};

/// Droits que l'Owner peut cocher pour un nom de grade libre.
pub const RIGHTS: [&str; 10] = ["pause", "unpause", "pause_chat", "reports", "reviews", "idea_comments", "ideas", "bugs", "translations", "automations"];
/// Pause sans limite de durée et sur les pauses des autres : Owner et Administrateur, jamais à cocher.
pub const PAUSE_ANY: &str = "pause_any";
/// Durée maximum d'une pause sans `PAUSE_ANY`.
pub const PAUSE_DAYS: i32 = 30;

const PRESETS: [(&str, &[&str]); 5] = [
    ("Administrateur", &["pause", "unpause", "pause_chat", "reports", "reviews", "idea_comments", "ideas", "bugs", "translations", "automations", PAUSE_ANY]),
    ("Modérateur", &["pause", "unpause", "pause_chat", "reviews", "idea_comments"]),
    ("Support", &["pause_chat", "idea_comments", "ideas", "bugs"]),
    ("Développeur", &["ideas", "bugs", "translations", "automations"]),
    ("Partenaire", &[]),
];

fn fold(s: &str) -> String {
    s.trim().to_lowercase().replace(['é', 'è', 'ê'], "e")
}

/// Modèle de grade portant ce nom, sans tenir compte des majuscules ni des accents.
pub fn preset(role: &str) -> Option<(&'static str, &'static [&'static str])> {
    PRESETS.into_iter().find(|p| fold(p.0) == fold(role))
}

/// Droits d'un grade : ceux du modèle, ou ceux cochés pour un nom libre.
pub fn rights_of(role: Option<&str>, ticked: &[String]) -> Vec<&'static str> {
    match role {
        None => vec![],
        Some(r) => match preset(r) {
            Some((_, rights)) => rights.to_vec(),
            None => RIGHTS.into_iter().filter(|x| ticked.iter().any(|t| t == x)).collect(),
        },
    }
}

pub async fn rights(st: &AppState, user: i64) -> ApiResult<Vec<&'static str>> {
    if user == super::OWNER_ID {
        return Ok(RIGHTS.into_iter().chain([PAUSE_ANY]).collect());
    }
    let row: Option<(Option<String>, Vec<String>)> = sqlx::query_as("SELECT staff_role, staff_rights FROM users WHERE id = $1 AND NOT is_bot").bind(user).fetch_optional(&st.db).await?;
    Ok(row.map(|(role, ticked)| rights_of(role.as_deref(), &ticked)).unwrap_or_default())
}

/// Vrai si la personne a ce droit (une erreur de lecture compte comme un refus).
pub async fn can(st: &AppState, u: &AuthUser, right: &str) -> bool {
    rights(st, u.id).await.is_ok_and(|r| r.contains(&right))
}

pub async fn require(st: &AppState, u: &AuthUser, right: &str) -> ApiResult<()> {
    if rights(st, u.id).await?.contains(&right) {
        return Ok(());
    }
    Err(AppError::forbidden("Votre grade ne permet pas cette action"))
}

/// Comptes de l'équipe qui ont ce droit, Owner compris.
pub async fn holders(st: &AppState, right: &str) -> ApiResult<Vec<i64>> {
    let rows: Vec<(i64, Option<String>, Vec<String>)> =
        sqlx::query_as("SELECT id, staff_role, staff_rights FROM users WHERE (staff_role IS NOT NULL OR id = $1) AND NOT is_bot").bind(super::OWNER_ID).fetch_all(&st.db).await?;
    Ok(rows.into_iter().filter(|(id, role, ticked)| *id == super::OWNER_ID || rights_of(role.as_deref(), ticked).contains(&right)).map(|r| r.0).collect())
}

/// Modèles et droits à cocher, pour l'écran des grades.
pub fn table() -> Value {
    json!({ "rights": RIGHTS, "presets": PRESETS.iter().map(|(name, rights)| json!({ "name": name, "rights": rights })).collect::<Vec<_>>() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn droits_par_grade() {
        let all: Vec<String> = RIGHTS.iter().map(|x| x.to_string()).chain([PAUSE_ANY.to_string(), "inconnu".into()]).collect();
        // Un modèle ignore les cases cochées ; son nom est reconnu sans accent ni majuscule.
        assert!(rights_of(Some("Partenaire"), &all).is_empty());
        assert_eq!(rights_of(Some("moderateur"), &all), rights_of(Some("Modérateur"), &[]));
        assert!(!rights_of(Some("Modérateur"), &[]).contains(&PAUSE_ANY));
        // Les signalements : Administrateur seulement, ou un nom libre coché.
        assert!(rights_of(Some("Administrateur"), &[]).contains(&"reports"));
        assert!(!rights_of(Some("Modérateur"), &all).contains(&"reports"));
        // Un nom libre n'a rien au départ, et jamais la pause sans limite.
        assert!(rights_of(Some("Graphiste"), &[]).is_empty());
        assert_eq!(rights_of(Some("Graphiste"), &all), RIGHTS.to_vec());
        assert!(rights_of(None, &all).is_empty());
    }
}
