//! Autour des amis : listes et surnoms privés, stories, anniversaires, quêtes de la semaine,
//! parrainage, recherche de joueurs, choix d'une date à plusieurs, et le lapin avec ses autocollants.

pub mod birthdays;
pub mod clock;
pub mod daily;
pub mod dates;
pub mod hare;
pub mod lists;
pub mod loans;
pub mod players;
pub mod playtime;
pub mod quests;
pub mod referral;
pub mod stories;

use axum::Router;

use crate::{
    auth::AuthUser,
    error::ApiResult,
    messaging::{self, ChannelCtx, NewMessage},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .merge(birthdays::routes())
        .merge(clock::routes())
        .merge(daily::routes())
        .merge(dates::routes())
        .merge(hare::routes())
        .merge(lists::routes())
        .merge(loans::routes())
        .merge(players::routes())
        .merge(playtime::routes())
        .merge(quests::routes())
        .merge(referral::routes())
        .merge(stories::routes())
}

/// Tâche de fond, toutes les minutes.
pub async fn tick(st: &AppState) {
    stories::cleanup(st).await;
    birthdays::tick(st).await;
    players::tick(st).await;
    clock::tick(st).await;
    daily::tick(st).await;
    loans::tick(st).await;
    playtime::cleanup(st).await;
}

/// Texte court saisi par une personne : sans caractère invisible, coupé à `max`.
pub(crate) fn clean(s: &str, max: usize) -> String {
    s.trim().chars().filter(|c| !c.is_control()).take(max).collect()
}

/// Publie une carte dans un salon, au nom de son auteur (joueurs, dates, tournoi, formulaire).
pub(crate) async fn post_card(st: &AppState, u: &AuthUser, ctx: &ChannelCtx, kind: &str, token: String) -> ApiResult<serde_json::Value> {
    let m = NewMessage {
        content: token,
        encrypted: false,
        kind: kind.into(),
        reply_to_id: None,
        attachments: vec![],
        mentions: vec![],
        poll_id: None,
        checklist_id: None,
        view_once: None,
        capsule: None,
        sticker_id: None,
        expires_in: None,
        nonce: None,
        components: None,
    };
    messaging::create_message(st, u, ctx, m, true).await
}
