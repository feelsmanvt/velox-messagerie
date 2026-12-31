//! Page publique /uptime : contrôle des services de Zouplin, historique et pannes.
//!
//! Le serveur se contrôle lui-même : s'il est arrêté, la page l'est aussi. L'arrêt est donc constaté
//! au redémarrage (trou dans les contrôles) et compté comme une panne. Pour une surveillance vraiment
//! indépendante, un outil installé sur une autre machine peut interroger `GET /api/health`.

use std::{
    collections::{BTreeMap, VecDeque},
    sync::atomic::Ordering,
    time::{Duration, Instant},
};

use axum::{extract::State, http::header, response::IntoResponse, routing::get, Json, Router};
use chrono::{DateTime, Utc};
use once_cell::sync::Lazy;
use serde_json::{json, Value};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::Mutex,
};

use crate::state::AppState;

const DOWN: i16 = 0;
const UP: i16 = 1;
const MAINTENANCE: i16 = 2;

/// (identifiant, nom affiché, description)
const MONITORS: &[(&str, &str, &str)] = &[
    ("site", "Site web", "La page de Zouplin, vue depuis Internet"),
    ("api", "API", "Les actions de l'application : connexion, serveurs, réglages"),
    ("ws", "Messages en temps réel", "La réception instantanée des messages"),
    ("db", "Base de données", "Les comptes, serveurs et messages"),
    ("media", "Images et fichiers", "L'enregistrement et la lecture des fichiers envoyés"),
    ("voice", "Appels vocaux", "Le relais des salons vocaux"),
];

const TIMEOUT: Duration = Duration::from_secs(10);
/// Contrôles gardés en mémoire quand la base ne répond plus (environ 24 h), écrits à son retour.
const MAX_PENDING: usize = 10_000;

#[derive(Clone)]
struct Check {
    monitor: &'static str,
    at: DateTime<Utc>,
    state: i16,
    ms: Option<i32>,
}

/// Dernier état connu de chaque service, disponible même si la base est en panne.
static LAST: Lazy<Mutex<BTreeMap<&'static str, Check>>> = Lazy::new(Default::default);
/// Réponse gardée quelques secondes : la page est publique, elle ne doit pas charger la base.
static CACHE: Lazy<Mutex<Option<(Instant, Value)>>> = Lazy::new(Default::default);
const CACHE_FOR: Duration = Duration::from_secs(15);

pub fn routes() -> Router<AppState> {
    Router::new().route("/uptime", get(status))
}

fn interval() -> i64 {
    std::env::var("UPTIME_INTERVAL_SECS").ok().and_then(|v| v.trim().parse().ok()).unwrap_or(60).clamp(5, 300)
}

fn monitors(st: &AppState) -> impl Iterator<Item = &'static (&'static str, &'static str, &'static str)> {
    let voice = st.cfg.sfu_enabled;
    MONITORS.iter().filter(move |m| m.0 != "voice" || voice)
}

// ------------------------------------------------------------------ Contrôles

pub fn spawn(st: AppState) {
    tokio::spawn(async move {
        // Laisse au serveur le temps d'ouvrir son port.
        tokio::time::sleep(Duration::from_secs(5)).await;
        let step = interval();
        let mut tick = tokio::time::interval(Duration::from_secs(step as u64));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut pending: VecDeque<Check> = VecDeque::new();
        let mut turn: u32 = 0;
        loop {
            tick.tick().await;
            let round = check_all(&st).await;
            {
                let mut last = LAST.lock().await;
                for c in &round {
                    last.insert(c.monitor, c.clone());
                }
            }
            pending.extend(round);
            while pending.len() > MAX_PENDING {
                pending.pop_front();
            }
            match flush(&st, &pending, step).await {
                Ok(()) => pending.clear(),
                Err(e) => tracing::warn!("uptime : contrôles non enregistrés, nouvel essai au prochain tour : {e}"),
            }
            if turn % 60 == 0 {
                cleanup(&st).await;
            }
            turn = turn.wrapping_add(1);
        }
    });
}

async fn check_all(st: &AppState) -> Vec<Check> {
    let at = Utc::now();
    let maintenance = st.maintenance.load(Ordering::Relaxed);
    let checks = monitors(st).map(|&(id, ..)| async move {
        if maintenance {
            return Check { monitor: id, at, state: MAINTENANCE, ms: None };
        }
        let mut r = probe(st, id).await;
        if r.is_err() {
            // Une coupure d'une seconde n'est pas une panne : second essai avant de compter.
            tokio::time::sleep(Duration::from_secs(3)).await;
            r = probe(st, id).await;
        }
        match r {
            Ok(ms) => Check { monitor: id, at, state: UP, ms },
            Err(e) => {
                // La cause reste dans les journaux du serveur, jamais sur la page publique.
                tracing::warn!("uptime : « {id} » ne répond pas : {e}");
                Check { monitor: id, at, state: DOWN, ms: None }
            }
        }
    });
    futures::future::join_all(checks).await
}

async fn probe(st: &AppState, id: &str) -> Result<Option<i32>, String> {
    let start = Instant::now();
    let run = async {
        match id {
            "site" => http_ok(st, &format!("{}/version.json", st.cfg.public_url.trim_end_matches('/')), true).await?,
            "api" => http_ok(st, &format!("http://{}/api/health", local_addr(&st.cfg.bind_addr)), false).await?,
            "ws" => websocket(&local_addr(&st.cfg.bind_addr)).await?,
            "db" => {
                sqlx::query("SELECT 1").execute(&st.db).await.map_err(|e| e.to_string())?;
            }
            "media" => files(&st.cfg.media_dir).await.map_err(|e| e.to_string())?,
            "voice" => {
                if !st.sfu.get().ok_or("relais vocal non démarré")?.probe().await {
                    return Err("le relais vocal ne lit plus les paquets".to_string());
                }
                return Ok(false);
            }
            _ => return Err("service inconnu".to_string()),
        }
        Ok(true)
    };
    let timed = tokio::time::timeout(TIMEOUT, run).await.map_err(|_| "délai dépassé".to_string())??;
    Ok(timed.then(|| start.elapsed().as_millis().min(i32::MAX as u128) as i32))
}

/// `through_proxy` : un refus de Cloudflare envers ce robot (403, 429) n'est pas une panne du site.
async fn http_ok(st: &AppState, url: &str, through_proxy: bool) -> Result<(), String> {
    let r = st.http.get(url).send().await.map_err(|e| e.without_url().to_string())?;
    let s = r.status();
    if s.is_success() || (through_proxy && matches!(s.as_u16(), 403 | 429)) {
        Ok(())
    } else {
        Err(format!("réponse {s}"))
    }
}

/// Adresse locale du serveur : « 0.0.0.0:8080 » s'écoute partout mais se joint par 127.0.0.1.
fn local_addr(bind: &str) -> String {
    match bind.parse::<std::net::SocketAddr>() {
        Ok(a) if a.ip().is_unspecified() => format!("127.0.0.1:{}", a.port()),
        _ => bind.to_string(),
    }
}

/// Ouvre une connexion WebSocket sans s'identifier : la réponse 101 suffit.
async fn websocket(addr: &str) -> Result<(), String> {
    let mut s = tokio::net::TcpStream::connect(addr).await.map_err(|e| e.to_string())?;
    let req = format!(
        "GET /api/ws HTTP/1.1\r\nHost: {addr}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dmVsb3gtdXB0aW1lLTAwMQ==\r\n\r\n"
    );
    s.write_all(req.as_bytes()).await.map_err(|e| e.to_string())?;
    let mut b = [0u8; 12];
    s.read_exact(&mut b).await.map_err(|e| e.to_string())?;
    if &b == b"HTTP/1.1 101" {
        Ok(())
    } else {
        Err(format!("réponse {}", String::from_utf8_lossy(&b)))
    }
}

async fn files(dir: &std::path::Path) -> std::io::Result<()> {
    let p = dir.join(".uptime");
    tokio::fs::write(&p, b"ok").await?;
    let back = tokio::fs::read(&p).await?;
    let _ = tokio::fs::remove_file(&p).await;
    if back == b"ok" {
        Ok(())
    } else {
        Err(std::io::Error::other("contenu différent"))
    }
}

// ------------------------------------------------------------------ Enregistrement

async fn flush(st: &AppState, pending: &VecDeque<Check>, step: i64) -> sqlx::Result<()> {
    let Some(first) = pending.front() else { return Ok(()) };
    let mut tx = st.db.begin().await?;
    let last: Option<DateTime<Utc>> = sqlx::query_scalar("SELECT max(at) FROM uptime_checks").fetch_one(&mut *tx).await?;
    if let Some(last) = last.filter(|l| (first.at - *l).num_seconds() > step * 3) {
        offline(&mut tx, st, last, first.at, step).await?;
    }
    for c in pending {
        sqlx::query("INSERT INTO uptime_checks (monitor, at, state, ms) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING")
            .bind(c.monitor).bind(c.at).bind(c.state).bind(c.ms).execute(&mut *tx).await?;
        if c.state != MAINTENANCE {
            sqlx::query(
                "INSERT INTO uptime_days (monitor, day, ok, total) VALUES ($1, ($2::timestamptz AT TIME ZONE 'Europe/Paris')::date, $3, 1)
                 ON CONFLICT (monitor, day) DO UPDATE SET ok = uptime_days.ok + $3, total = uptime_days.total + 1",
            )
            .bind(c.monitor).bind(c.at).bind(i32::from(c.state == UP)).execute(&mut *tx).await?;
        }
        if c.state == DOWN {
            sqlx::query("INSERT INTO uptime_incidents (monitor, started_at) VALUES ($1,$2) ON CONFLICT (monitor) WHERE ended_at IS NULL DO NOTHING")
                .bind(c.monitor).bind(c.at).execute(&mut *tx).await?;
        } else {
            sqlx::query("UPDATE uptime_incidents SET ended_at = $2 WHERE monitor = $1 AND ended_at IS NULL")
                .bind(c.monitor).bind(c.at).execute(&mut *tx).await?;
        }
    }
    tx.commit().await
}

/// Zouplin était arrêté entre `from` et `to` : chaque contrôle manqué compte comme une panne,
/// sauf si l'arrêt a commencé pendant une maintenance.
async fn offline(tx: &mut sqlx::PgConnection, st: &AppState, from: DateTime<Utc>, to: DateTime<Utc>, step: i64) -> sqlx::Result<()> {
    let planned: bool = sqlx::query_scalar("SELECT coalesce(bool_and(state = 2), FALSE) FROM uptime_checks WHERE at = $1").bind(from).fetch_one(&mut *tx).await?;
    let from = from.max(to - chrono::Duration::days(90));
    let ids: Vec<&str> = monitors(st).map(|m| m.0).collect();
    let state = if planned { MAINTENANCE } else { DOWN };
    sqlx::query(
        "INSERT INTO uptime_checks (monitor, at, state)
         SELECT m, t, $5 FROM unnest($1::text[]) m, generate_series(greatest($2, $3 - interval '48 hours') + make_interval(secs => $4), $3 - make_interval(secs => $4 / 2.0), make_interval(secs => $4)) t
         ON CONFLICT DO NOTHING",
    )
    .bind(&ids).bind(from).bind(to).bind(step as f64).bind(state).execute(&mut *tx).await?;
    if planned {
        return Ok(());
    }
    sqlx::query(
        "INSERT INTO uptime_days (monitor, day, ok, total)
         SELECT m, (t AT TIME ZONE 'Europe/Paris')::date, 0, count(*)
         FROM unnest($1::text[]) m, generate_series($2::timestamptz + make_interval(secs => $4), $3 - make_interval(secs => $4 / 2.0), make_interval(secs => $4)) t
         GROUP BY 1, 2 ON CONFLICT (monitor, day) DO UPDATE SET total = uptime_days.total + EXCLUDED.total",
    )
    .bind(&ids).bind(from).bind(to).bind(step as f64).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO uptime_incidents (monitor, started_at, ended_at) VALUES ('velox', $1, $2)").bind(from).bind(to).execute(&mut *tx).await?;
    Ok(())
}

async fn cleanup(st: &AppState) {
    for q in [
        "DELETE FROM uptime_checks WHERE at < now() - interval '48 hours'",
        "DELETE FROM uptime_days WHERE day < current_date - 100",
        "DELETE FROM uptime_incidents WHERE ended_at < now() - interval '1 year'",
    ] {
        let _ = sqlx::query(q).execute(&st.db).await;
    }
}

// ------------------------------------------------------------------ Lecture

async fn status(State(st): State<AppState>) -> impl IntoResponse {
    // Le verrou reste pris pendant la lecture : cent visiteurs à la fois ne font qu'une lecture.
    let mut cache = CACHE.lock().await;
    let fresh = cache.as_ref().is_some_and(|(t, _)| t.elapsed() < CACHE_FOR);
    if !fresh {
        let read = tokio::time::timeout(Duration::from_secs(5), history(&st)).await;
        let old = cache.take().map(|(_, v)| v);
        let mut v = match read {
            Ok(Ok(v)) => v,
            // Base en panne : dernier historique connu, avec les états actuels gardés en mémoire.
            _ => old.unwrap_or_else(|| json!({ "history": {}, "incidents": [] })),
        };
        let last = LAST.lock().await;
        let maintenance = st.maintenance.load(Ordering::Relaxed);
        v["maintenance"] = json!(maintenance);
        v["now"] = json!(Utc::now());
        v["interval"] = json!(interval());
        v["monitors"] = monitors(&st)
            .map(|(id, name, desc)| {
                let c = last.get(id);
                json!({ "id": id, "name": name, "description": desc, "state": c.map(|c| c.state), "ms": c.and_then(|c| c.ms), "checked_at": c.map(|c| c.at) })
            })
            .collect();
        *cache = Some((Instant::now(), v));
    }
    let v = cache.as_ref().map(|(_, v)| v.clone()).unwrap_or(Value::Null);
    ([(header::CACHE_CONTROL, "no-store")], Json(v))
}

async fn history(st: &AppState) -> sqlx::Result<Value> {
    // 48 tranches de 30 minutes sur les dernières 24 heures, la plus récente en dernier.
    let slots: Vec<(String, i32, i64, i64, i64, Option<f64>)> = sqlx::query_as(
        "SELECT monitor, 47 - floor(extract(epoch FROM now() - at) / 1800)::int, count(*) FILTER (WHERE state = 1), count(*) FILTER (WHERE state = 0),
                count(*) FILTER (WHERE state = 2), avg(ms)::float8
         FROM uptime_checks WHERE at > now() - interval '24 hours' AND at <= now() GROUP BY 1, 2 ORDER BY 1, 2",
    )
    .fetch_all(&st.db)
    .await?;
    let days: Vec<(String, chrono::NaiveDate, i32, i32)> = sqlx::query_as(
        "SELECT monitor, day, ok, total FROM uptime_days WHERE day > (now() AT TIME ZONE 'Europe/Paris')::date - 90 ORDER BY monitor, day",
    )
    .fetch_all(&st.db)
    .await?;
    let incidents: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(to_jsonb(i) - 'id' ORDER BY i.started_at DESC), '[]')
         FROM (SELECT * FROM uptime_incidents WHERE started_at > now() - interval '90 days' ORDER BY started_at DESC LIMIT 30) i",
    )
    .fetch_one(&st.db)
    .await?;
    let today: chrono::NaiveDate = sqlx::query_scalar("SELECT (now() AT TIME ZONE 'Europe/Paris')::date").fetch_one(&st.db).await?;
    let mut hist = serde_json::Map::new();
    for (id, ..) in monitors(st) {
        let mut h = vec![Value::Null; 48];
        let (mut up, mut down) = (0, 0);
        for (_, slot, ok, ko, planned, ms) in slots.iter().filter(|s| s.0 == *id) {
            up += ok;
            down += ko;
            if let Some(cell) = usize::try_from(*slot).ok().and_then(|i| h.get_mut(i)) {
                *cell = json!({ "ok": ok, "down": ko, "maintenance": planned, "ms": ms.map(|m| m.round() as i64) });
            }
        }
        let mine: Vec<_> = days.iter().filter(|d| d.0 == *id).collect();
        let over = |n: i64| {
            let (ok, total) = mine.iter().filter(|d| (today - d.1).num_days() < n).fold((0i64, 0i64), |a, d| (a.0 + i64::from(d.2), a.1 + i64::from(d.3)));
            percent(ok, total)
        };
        hist.insert(
            id.to_string(),
            json!({
                "slots": h,
                "days": mine.iter().map(|d| json!({ "day": d.1, "ok": d.2, "total": d.3 })).collect::<Vec<_>>(),
                "uptime": { "24h": percent(up, up + down), "7d": over(7), "30d": over(30), "90d": over(90) },
            }),
        );
    }
    Ok(json!({ "history": hist, "incidents": incidents, "today": today }))
}

/// Deux décimales, sans jamais arrondir une panne à 100 %.
fn percent(ok: i64, total: i64) -> Option<f64> {
    (total > 0).then(|| (ok as f64 * 10_000.0 / total as f64).floor() / 100.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pourcentages() {
        assert_eq!(percent(0, 0), None);
        assert_eq!(percent(1440, 1440), Some(100.0));
        assert_eq!(percent(99_999, 100_000), Some(99.99));
        assert_eq!(percent(0, 5), Some(0.0));
    }

    #[test]
    fn adresse_locale() {
        assert_eq!(local_addr("0.0.0.0:8080"), "127.0.0.1:8080");
        assert_eq!(local_addr("[::]:9000"), "127.0.0.1:9000");
        assert_eq!(local_addr("127.0.0.1:8099"), "127.0.0.1:8099");
    }
}
