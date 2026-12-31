//! Fonctions de la liste « idées Zouplin » : rappels, casier de modération, notes, recherche globale,
//! statistiques, AutoMod, vérification à l'entrée, salons temporaires, scènes, soundboard, modèles de
//! serveur, profils par serveur, boutique, galerie de thèmes, API publique des bots, envois lourds.

use axum::Router;

use crate::state::AppState;

pub mod automod;
pub mod botapi;
pub mod botaudio;
pub mod cases;
pub mod downloads;
pub mod forum;
pub mod notebook;
pub mod notes;
pub mod onboarding;
pub mod plus;
pub mod projects;
pub mod decks;
pub mod exams;
pub mod sheet;
pub mod reminders;
pub mod search;
pub mod shop;
pub mod soundboard;
pub mod stage;
pub mod stats;
pub mod templates;
pub mod tempvoice;
pub mod themes;
pub mod uploads;

pub fn routes() -> Router<AppState> {
    Router::new()
        .merge(reminders::routes())
        .merge(downloads::routes())
        .merge(cases::routes())
        .merge(notes::routes())
        .merge(notebook::routes())
        .merge(projects::routes())
        .merge(decks::routes())
        .merge(exams::routes())
        .merge(sheet::routes())
        .merge(search::routes())
        .merge(stats::routes())
        .merge(forum::routes())
        .merge(soundboard::routes())
        .merge(templates::routes())
        .merge(shop::routes())
        .merge(themes::routes())
        .merge(botapi::routes())
        .merge(botaudio::routes())
        .merge(plus::routes())
        .merge(uploads::routes())
        .merge(stage::routes())
        .merge(tempvoice::routes())
        .merge(automod::routes())
        .merge(onboarding::routes())
}

/// Zouplin+ actif (l'Owner en profite toujours).
pub async fn is_plus(st: &AppState, user_id: i64) -> bool {
    if user_id == crate::auth::OWNER_ID {
        return true;
    }
    sqlx::query_scalar("SELECT coalesce(plus_until > now(), false) FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_optional(&st.db)
        .await
        .ok()
        .flatten()
        .unwrap_or(false)
}

/// Tâches régulières (toutes les 5 s) : rappels arrivés à échéance, salons temporaires vides.
pub async fn tick(st: &AppState) {
    reminders::dispatch(st).await;
    tempvoice::cleanup(st).await;
}

/// Tâches lentes (toutes les minutes) : envois inachevés, inscriptions jamais confirmées (après 24 h).
pub async fn slow_tick(st: &AppState) {
    uploads::cleanup(st).await;
    projects::due_reminders(st).await;
    crate::voice::meetings::tick(st).await;
    crate::bots::automations::sweep();
    crate::webhooks::retry_due(st).await;
    crate::voice::absence::sweep(st).await;
    crate::servers::timed_roles::tick(st).await;
    crate::servers::counters::tick(st).await;
    crate::servers::seasons::tick(st).await;
    crate::moderation::reports::tick(st).await;
    crate::servers::backups::tick(st).await;
    crate::auth::pause_chat::tick(st).await;
    let _ = crate::auth::purge_unverified(st, None, 24 * 60).await;
}
