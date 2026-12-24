//! Accès PostgreSQL : pool de connexions, migrations et utilitaires partagés.

use std::time::Duration;

use sqlx::{postgres::PgPoolOptions, PgPool};

pub async fn connect(url: &str) -> anyhow::Result<PgPool> {
    let pool = PgPoolOptions::new()
        .max_connections(32)
        .acquire_timeout(Duration::from_secs(10))
        .connect(url)
        .await?;
    sqlx::migrate!("./migrations").run(&pool).await?;
    Ok(pool)
}

/// Lit une valeur JSON de la table `app_config`.
pub async fn get_config(db: &PgPool, key: &str) -> Result<serde_json::Value, sqlx::Error> {
    let v: Option<(serde_json::Value,)> = sqlx::query_as("SELECT value FROM app_config WHERE key = $1")
        .bind(key)
        .fetch_optional(db)
        .await?;
    Ok(v.map(|x| x.0).unwrap_or(serde_json::Value::Null))
}

pub async fn set_config(db: &PgPool, key: &str, value: &serde_json::Value) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO app_config (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    )
    .bind(key)
    .bind(value)
    .execute(db)
    .await?;
    Ok(())
}
