//! Annoter un écran partagé : pointer un endroit ou dessiner par-dessus.
//!
//! Fermé au départ. La personne qui partage choisit qui peut annoter (personne, tout le monde ou
//! certaines personnes) et peut tout effacer. Rien n'est gardé : les traits s'effacent seuls chez
//! chacun. En appel privé, ils sont chiffrés par les appareils (`key`, comme pour les activités).

use dashmap::DashMap;
use once_cell::sync::Lazy;
use serde_json::{json, Value};

use super::{current_room, room_members, sharing};
use crate::{auth::AuthUser, notifications::event, state::AppState};

enum Who {
    All,
    Some(Vec<i64>),
}

struct Open {
    channel: i64,
    who: Who,
    key: Option<String>,
    /// Flux vidéo de l'écran : une personne peut montrer sa caméra en même temps.
    stream: Option<String>,
}

/// Partages ouverts aux annotations, par personne qui partage.
static OPEN: Lazy<DashMap<i64, Open>> = Lazy::new(DashMap::new);

fn policy(user: i64, o: &Open) -> Value {
    let who = match &o.who {
        Who::All => json!("all"),
        Who::Some(l) => json!(l),
    };
    event("VOICE_ANNOT", json!({"to": user, "channel_id": o.channel, "who": who, "key": o.key, "stream": o.stream}))
}

pub fn handle(st: &AppState, user: &AuthUser, d: &Value) {
    let Some(ch) = current_room(st, user.id) else { return };
    match d["a"].as_str() {
        Some("open") => {
            if !sharing(st, ch, user.id).0 {
                return;
            }
            let who = match &d["who"] {
                Value::String(s) if s == "all" => Who::All,
                Value::Array(l) => Who::Some(l.iter().filter_map(|x| x.as_i64()).take(100).collect()),
                _ => return close(st, ch, user.id),
            };
            let key = d["key"].as_str().filter(|k| k.len() <= 64 * 1024).map(String::from);
            let stream = d["stream"].as_str().filter(|s| s.len() <= 100).map(String::from);
            let o = Open { channel: ch, who, key, stream };
            let ev = policy(user.id, &o);
            OPEN.insert(user.id, o);
            st.hub.send_users(&room_members(st, ch), &ev);
        }
        Some("clear") => {
            if OPEN.contains_key(&user.id) {
                st.hub.send_users(&room_members(st, ch), &event("VOICE_ANNOT", json!({"to": user.id, "channel_id": ch, "clear": true})));
            }
        }
        Some("draw") => {
            let (Some(to), Some(e)) = (d["to"].as_i64(), d["d"].as_str().filter(|e| e.len() <= 16 * 1024)) else { return };
            let allowed = to == user.id
                || OPEN.get(&to).is_some_and(|o| {
                    o.channel == ch
                        && match &o.who {
                            Who::All => true,
                            Who::Some(l) => l.contains(&user.id),
                        }
                });
            if allowed && sharing(st, ch, to).0 {
                let ids: Vec<i64> = room_members(st, ch).into_iter().filter(|m| *m != user.id).collect();
                st.hub.send_users(&ids, &event("VOICE_ANNOT", json!({"to": to, "channel_id": ch, "from": user.id, "d": e})));
            }
        }
        _ => {}
    }
}

/// Partage arrêté ou annotations fermées.
pub fn close(st: &AppState, ch: i64, user: i64) {
    if OPEN.remove(&user).is_some() {
        st.hub.send_users(&room_members(st, ch), &event("VOICE_ANNOT", json!({"to": user, "channel_id": ch, "who": "none"})));
    }
}

pub fn on_leave(st: &AppState, ch: i64, user: i64) {
    close(st, ch, user);
}

pub fn on_join(st: &AppState, ch: i64, user: i64) {
    let evs: Vec<Value> = OPEN.iter().filter(|o| o.channel == ch).map(|o| policy(*o.key(), &o)).collect();
    for e in evs {
        st.hub.send_user(user, &e);
    }
}
