//! Liaison d'un compte Discord : bouton « Se connecter au compte » que Discord affiche sur l'activité Zouplin.
//!
//! Discord ouvre `/connexion/discord` (« URL du point d'entrée de connexion » du portail). La personne se
//! connecte à Zouplin, confirme, autorise sur Discord, puis revient sur la même page avec un code.
//!  - `state` est signé, lié au compte Zouplin, valable 15 minutes et utilisable une seule fois ;
//!  - le retour est terminé par la page avec la session de la personne : un lien d'autorisation envoyé à
//!    quelqu'un d'autre ne peut donc pas lier son Discord au compte de l'expéditeur ;
//!  - les jetons de Discord servent à lire l'identifiant et le pseudo, puis sont oubliés.

use super::*;

/// Page de l'application, à déclarer sur le portail Discord (point d'entrée et redirection OAuth2).
pub const PAGE: &str = "/connexion/discord";
/// Place du serveur Discord dans `state` : jamais un identifiant de serveur (toujours numérique).
const MARK: &str = "compte";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/me/discord", get(status).delete(unlink))
        .route("/me/discord/start", post(start))
        .route("/me/discord/finish", post(finish))
}

fn redirect_uri(st: &AppState) -> String {
    format!("{}{PAGE}", st.cfg.public_url.trim_end_matches('/'))
}

async fn status(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let link: Option<(String, chrono::DateTime<chrono::Utc>)> =
        sqlx::query_as("SELECT username, linked_at FROM discord_links WHERE user_id = $1").bind(u.id).fetch_optional(&st.db).await?;
    Ok(Json(json!({
        "available": st.cfg.discord_client_secret.is_some(),
        "linked": link.map(|(username, at)| json!({ "username": username, "linked_at": at })),
    })))
}

async fn start(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "discord_check")?;
    if st.cfg.discord_client_secret.is_none() {
        return Err(AppError::unavailable("La liaison avec Discord n'est pas configurée sur ce serveur"));
    }
    Ok(Json(json!({ "url": format!(
        "https://discord.com/oauth2/authorize?client_id={}&response_type=code&redirect_uri={}&scope={}&state={}",
        st.cfg.discord_client_id,
        enc(&redirect_uri(&st)),
        enc(&st.cfg.discord_link_scopes),
        make_state(&st, u.id, MARK),
    ) })))
}

#[derive(Deserialize)]
struct FinishReq {
    code: String,
    state: String,
}

async fn finish(State(st): State<AppState>, u: AuthUser, Json(r): Json<FinishReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "discord_check")?;
    let secret = st.cfg.discord_client_secret.as_deref().ok_or_else(|| AppError::unavailable("La liaison avec Discord n'est pas configurée sur ce serveur"))?;
    let expired = || AppError::bad_request("Ce lien a expiré : recommencez la liaison");
    let (user_id, mark) = read_state(&st, &r.state).ok_or_else(expired)?;
    if mark != MARK {
        return Err(expired());
    }
    if user_id != u.id {
        return Err(AppError::forbidden("Cette demande vient d'un autre compte Zouplin : recommencez la liaison"));
    }
    if r.code.is_empty() || r.code.len() > 512 || !use_state_once(&r.state) {
        return Err(expired());
    }
    let down = |e: reqwest::Error| {
        tracing::warn!("liaison Discord : {}", e.without_url());
        AppError::unavailable("Discord ne répond pas, réessayez dans un instant")
    };
    let res = st
        .http
        .post(format!("{}/oauth2/token", st.cfg.discord_api))
        .basic_auth(&st.cfg.discord_client_id, Some(secret))
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(format!("grant_type=authorization_code&code={}&redirect_uri={}", enc(&r.code), enc(&redirect_uri(&st))))
        .send()
        .await
        .map_err(down)?;
    if !res.status().is_success() {
        tracing::warn!("liaison Discord : échange du code refusé ({})", res.status());
        return Err(AppError::bad_request("Discord a refusé la liaison : recommencez"));
    }
    let tok: Value = res.json().await.map_err(down)?;
    let access = tok["access_token"].as_str().ok_or_else(|| AppError::unavailable("Réponse de Discord illisible"))?;
    let me: Value = st
        .http
        .get(format!("{}/users/@me", st.cfg.discord_api))
        .bearer_auth(access)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(down)?
        .json()
        .await
        .map_err(down)?;
    let id = me["id"].as_str().filter(|i| (5..=25).contains(&i.len()) && i.bytes().all(|b| b.is_ascii_digit()));
    let id = id.ok_or_else(|| AppError::unavailable("Réponse de Discord illisible"))?;
    let username: String = me["username"].as_str().unwrap_or("Discord").chars().filter(|c| !c.is_control()).take(64).collect();
    // Un compte Discord ne se lie qu'à un compte Zouplin, sans dire lequel.
    let done = sqlx::query(
        "INSERT INTO discord_links (user_id, discord_id, username) VALUES ($1, $2, $3)
         ON CONFLICT (user_id) DO UPDATE SET discord_id = EXCLUDED.discord_id, username = EXCLUDED.username, linked_at = now()",
    )
    .bind(u.id)
    .bind(id)
    .bind(&username)
    .execute(&st.db)
    .await;
    if let Err(e) = done {
        if e.as_database_error().is_some_and(|d| d.is_unique_violation()) {
            return Err(AppError::conflict("Ce compte Discord est déjà lié à un autre compte Zouplin"));
        }
        return Err(e.into());
    }
    Ok(Json(json!({ "username": username })))
}

async fn unlink(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    sqlx::query("DELETE FROM discord_links WHERE user_id = $1").bind(u.id).execute(&st.db).await?;
    Ok(Json(json!({ "ok": true })))
}
