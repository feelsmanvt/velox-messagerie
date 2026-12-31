//! Activités pendant un appel : regarder ou écouter ensemble, tableau blanc, puissance 4, morpion,
//! dessin à deviner et quiz.
//!
//! * Une seule activité par appel, gardée en mémoire et oubliée quand tout le monde est parti.
//! * Toute personne qui a le droit de parler dans l'appel peut la lancer, la commander et l'arrêter.
//! * Le serveur fait autorité : ordre de lecture, coups joués, mot à deviner, bonnes réponses.
//! * Appels privés : la file de lecture et les dessins sont chiffrés par les appareils avec une clé
//!   que le serveur ne peut pas lire (`key`, enveloppe chiffrée pour chaque membre).

use std::{
    collections::HashMap,
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};

use axum::{
    extract::{Path, State},
    routing::{get, put},
    Json, Router,
};
use dashmap::DashMap;
use once_cell::sync::Lazy;
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{games, can_speak_on_stage, current_room, now_ms, room_members};
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    notifications::event,
    servers::perm,
    state::AppState,
};

const MAX_QUEUE: usize = 50;
const MAX_ELEMENT: usize = 48 * 1024;
const MAX_ELEMENTS: usize = 3000;
const MAX_BOARD: usize = 4 * 1024 * 1024;
const MAX_KEY: usize = 64 * 1024;
const DRAW_MS: u64 = 80_000;
const DRAW_ROUNDS: usize = 3;
const QUIZ_MS: u64 = 20_000;
const REVEAL_MS: u64 = 5_000;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/me/quizzes", get(list_quizzes).post(create_quiz))
        .route("/me/quizzes/{id}", put(save_quiz).delete(delete_quiz))
}

// ------------------------------------------------------------------ État

struct Item {
    id: u64,
    by: i64,
    /// Contenu : JSON vérifié (serveur) ou texte chiffré (appel privé).
    d: String,
    /// Fichier envoyé pour l'activité, effacé avec elle.
    file: Option<String>,
}

#[derive(Default)]
struct Media {
    items: Vec<Item>,
    current: Option<u64>,
    playing: bool,
    /// Position en secondes à l'instant `at` (heure du serveur, en ms).
    pos: f64,
    at: u64,
    note: Option<(i64, &'static str)>,
}

impl Media {
    fn now(&self) -> f64 {
        if self.playing { self.pos + now_ms().saturating_sub(self.at) as f64 / 1000.0 } else { self.pos }
    }
    fn set(&mut self, pos: f64, playing: bool) {
        self.pos = pos.clamp(0.0, 86_400.0);
        self.playing = playing;
        self.at = now_ms();
    }
    fn index(&self) -> Option<usize> {
        self.current.and_then(|c| self.items.iter().position(|i| i.id == c))
    }
    fn go(&mut self, i: usize) {
        self.current = self.items.get(i).map(|x| x.id);
        let on = self.current.is_some();
        self.set(0.0, on);
    }
}

/// Dessin partagé. Le serveur ne lit pas les traits : il les range et les transmet.
#[derive(Default)]
struct Board {
    items: Vec<(String, i64, String)>,
    bytes: usize,
}

impl Board {
    fn put(&mut self, id: &str, by: i64, d: String) -> bool {
        let old = self.items.iter().position(|e| e.0 == id);
        let before = old.map(|i| self.items[i].2.len()).unwrap_or(0);
        if d.len() > MAX_ELEMENT || self.bytes - before + d.len() > MAX_BOARD || (old.is_none() && self.items.len() >= MAX_ELEMENTS) {
            return false;
        }
        self.bytes = self.bytes - before + d.len();
        match old {
            Some(i) => self.items[i].2 = d,
            None => self.items.push((id.to_string(), by, d)),
        }
        true
    }
    fn del(&mut self, ids: &[String]) {
        self.items.retain(|e| !ids.contains(&e.0));
        self.bytes = self.items.iter().map(|e| e.2.len()).sum();
    }
    fn clear(&mut self) {
        *self = Board::default();
    }
    fn view(&self) -> Value {
        json!(self.items.iter().map(|(id, by, d)| json!({"id": id, "by": by, "d": d})).collect::<Vec<_>>())
    }
}

/// Puissance 4 (7 × 6) ou morpion (3 × 3) : deux places, les autres font la queue.
struct Duel {
    four: bool,
    cells: Vec<u8>,
    seats: [Option<i64>; 2],
    turn: usize,
    last: Option<usize>,
    /// 0 ou 1 : place gagnante ; 2 : égalité.
    over: Option<usize>,
    line: Vec<usize>,
    wins: HashMap<i64, u32>,
    queue: Vec<i64>,
}

impl Duel {
    fn new(four: bool, by: i64) -> Self {
        Duel { four, cells: vec![0; if four { 42 } else { 9 }], seats: [Some(by), None], turn: 0, last: None, over: None, line: vec![], wins: HashMap::new(), queue: vec![] }
    }
    fn reset(&mut self) {
        self.cells.iter_mut().for_each(|c| *c = 0);
        self.last = None;
        self.over = None;
        self.line.clear();
    }
    /// Remplit les places libres avec les premières personnes de la file.
    fn fill(&mut self) {
        for i in 0..2 {
            if self.seats[i].is_none() && !self.queue.is_empty() {
                self.seats[i] = Some(self.queue.remove(0));
                self.reset();
                self.turn = i;
            }
        }
    }
    fn join(&mut self, uid: i64) {
        if self.seats.contains(&Some(uid)) || self.queue.contains(&uid) || self.queue.len() >= 50 {
            return;
        }
        self.queue.push(uid);
        self.fill();
    }
    fn quit(&mut self, uid: i64) {
        self.queue.retain(|q| *q != uid);
        if let Some(i) = self.seats.iter().position(|s| *s == Some(uid)) {
            // Partie en cours abandonnée : l'autre personne gagne.
            if self.over.is_none() && self.last.is_some() {
                if let Some(o) = self.seats[1 - i] {
                    *self.wins.entry(o).or_default() += 1;
                }
            }
            self.seats[i] = None;
            self.reset();
            self.turn = 1 - i;
            self.fill();
        }
    }
    fn play(&mut self, uid: i64, c: usize) -> bool {
        if self.over.is_some() || self.seats.iter().any(|s| s.is_none()) || self.seats[self.turn] != Some(uid) {
            return false;
        }
        let cell = if self.four {
            if c >= 7 {
                return false;
            }
            match (0..6).rev().map(|r| r * 7 + c).find(|i| self.cells[*i] == 0) {
                Some(i) => i,
                None => return false,
            }
        } else if c < 9 && self.cells[c] == 0 {
            c
        } else {
            return false;
        };
        self.cells[cell] = self.turn as u8 + 1;
        self.last = Some(cell);
        if let Some(l) = winning_line(&self.cells, self.four, cell) {
            self.line = l;
            self.over = Some(self.turn);
            *self.wins.entry(uid).or_default() += 1;
        } else if self.cells.iter().all(|c| *c != 0) {
            self.over = Some(2);
        } else {
            self.turn = 1 - self.turn;
        }
        true
    }
    /// Partie suivante : la personne qui a gagné reste, la première de la file prend l'autre place.
    fn again(&mut self) {
        let Some(over) = self.over else { return };
        let loser = if over < 2 { 1 - over } else { 1 };
        if !self.queue.is_empty() {
            if let Some(out) = self.seats[loser].take() {
                self.queue.push(out);
            }
            self.fill();
        }
        self.reset();
        self.turn = loser;
    }
}

/// Alignement gagnant passant par `cell`, s'il y en a un.
fn winning_line(cells: &[u8], four: bool, cell: usize) -> Option<Vec<usize>> {
    let (w, h, need) = if four { (7i32, 6i32, 4) } else { (3, 3, 3) };
    let me = cells[cell];
    let (x, y) = (cell as i32 % w, cell as i32 / w);
    for (dx, dy) in [(1, 0), (0, 1), (1, 1), (1, -1)] {
        let mut l = vec![cell];
        for s in [1, -1] {
            let (mut cx, mut cy) = (x + dx * s, y + dy * s);
            while cx >= 0 && cy >= 0 && cx < w && cy < h && cells[(cy * w + cx) as usize] == me {
                l.push((cy * w + cx) as usize);
                cx += dx * s;
                cy += dy * s;
            }
        }
        if l.len() >= need {
            return Some(l);
        }
    }
    None
}

#[derive(Clone, Copy, PartialEq)]
enum Phase {
    Lobby,
    Play,
    Reveal,
    End,
}

impl Phase {
    fn name(self) -> &'static str {
        match self {
            Phase::Lobby => "lobby",
            Phase::Play => "play",
            Phase::Reveal => "reveal",
            Phase::End => "end",
        }
    }
}

/// Dessin à deviner : chacun dessine une fois par manche, les autres proposent des réponses.
struct Draw {
    players: Vec<i64>,
    scores: HashMap<i64, u32>,
    phase: Phase,
    round: usize,
    drawer: usize,
    word: String,
    used: Vec<String>,
    deadline: u64,
    found: Vec<i64>,
    /// (auteur, texte, points) ; points > 0 : bonne réponse, dont le texte n'est pas montré.
    guesses: Vec<(i64, String, u32)>,
    board: Board,
}

impl Draw {
    fn drawer_id(&self) -> Option<i64> {
        self.players.get(self.drawer).copied()
    }
    fn all_found(&self) -> bool {
        self.found.len() + 1 >= self.players.len()
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Question {
    q: String,
    a: Vec<String>,
    c: usize,
}

struct Quiz {
    title: String,
    author: Option<i64>,
    qs: Vec<Question>,
    i: usize,
    phase: Phase,
    deadline: u64,
    answers: HashMap<i64, (usize, u64)>,
    scores: HashMap<i64, u32>,
}

enum Data {
    Media(Media),
    Board(Board),
    Duel(Duel),
    Draw(Draw),
    Quiz(Quiz),
    Game(games::Game),
}

struct Act {
    kind: &'static str,
    by: i64,
    private: bool,
    key: Option<String>,
    /// Change à chaque étape : un minuteur d'une étape passée ne fait plus rien.
    gen: u64,
    data: Data,
}

static ACTS: Lazy<DashMap<i64, Act>> = Lazy::new(DashMap::new);
static SEQ: AtomicU64 = AtomicU64::new(1);

fn seq() -> u64 {
    SEQ.fetch_add(1, Ordering::Relaxed)
}

fn kind_of(k: &str) -> Option<&'static str> {
    ["watch", "listen", "board", "connect4", "tictactoe", "draw", "quiz"].into_iter().chain(games::KINDS).find(|x| *x == k)
}

/// Une activité est-elle en cours dans ce salon ? (salon d'absence : personne n'en est retiré)
pub fn running(ch: i64) -> bool {
    ACTS.contains_key(&ch)
}

/// Un jeu coupe-t-il le micro de cette personne ? (nuit du loup-garou)
pub fn silenced(ch: i64, uid: i64) -> bool {
    ACTS.get(&ch).is_some_and(|a| matches!(&a.data, Data::Game(g) if g.silenced(uid)))
}

// ------------------------------------------------------------------ Ce que voit chacun

fn view(ch: i64, a: &Act, uid: i64) -> Value {
    let data = match &a.data {
        Data::Media(m) => json!({
            "items": m.items.iter().map(|i| json!({"id": i.id, "by": i.by, "d": i.d})).collect::<Vec<_>>(),
            "current": m.current, "playing": m.playing, "pos": m.pos, "at": m.at,
            "note": m.note.map(|(by, what)| json!({"by": by, "what": what})),
        }),
        Data::Board(b) => json!({ "items": b.view() }),
        Data::Duel(d) => json!({
            "cells": d.cells, "seats": d.seats, "turn": d.turn, "last": d.last, "over": d.over, "line": d.line,
            "wins": d.wins, "queue": d.queue,
        }),
        Data::Draw(d) => {
            let mine = d.drawer_id() == Some(uid);
            // Le mot n'est envoyé qu'à la personne qui dessine, puis à tous à la fin du tour.
            let word = (d.phase == Phase::Reveal || (d.phase == Phase::Play && mine)).then(|| d.word.clone());
            let hint: String = d.word.chars().map(|c| if c.is_alphanumeric() { '_' } else { c }).collect();
            json!({
                "phase": d.phase.name(), "players": d.players, "scores": d.scores, "round": d.round + 1, "rounds": DRAW_ROUNDS,
                "drawer": d.drawer_id(), "word": word, "hint": hint, "deadline": d.deadline, "found": d.found,
                "guesses": d.guesses.iter().map(|(by, t, p)| json!({"by": by, "t": t, "p": p})).collect::<Vec<_>>(),
                "items": d.board.view(),
            })
        }
        Data::Quiz(q) => {
            let cur = q.qs.get(q.i);
            let shown = q.phase == Phase::Play || q.phase == Phase::Reveal;
            json!({
                "phase": q.phase.name(), "title": q.title, "author": q.author, "i": q.i, "n": q.qs.len(), "deadline": q.deadline, "scores": q.scores,
                "q": cur.filter(|_| shown).map(|c| &c.q), "a": cur.filter(|_| shown).map(|c| &c.a),
                // La bonne réponse et celles des autres : seulement une fois la question terminée.
                "c": cur.filter(|_| q.phase == Phase::Reveal).map(|c| c.c),
                "mine": q.answers.get(&uid).map(|x| x.0),
                "answered": q.answers.keys().collect::<Vec<_>>(),
            })
        }
        Data::Game(g) => g.view(uid),
    };
    json!({"channel_id": ch, "kind": a.kind, "by": a.by, "key": a.key, "now": now_ms(), "data": data})
}

fn publish(st: &AppState, ch: i64) {
    let members = room_members(st, ch);
    let views: Vec<(i64, Value)> = match ACTS.get(&ch) {
        Some(a) => members.iter().map(|u| (*u, view(ch, &a, *u))).collect(),
        None => return,
    };
    for (u, v) in views {
        st.hub.send_user(u, &event("VOICE_ACTIVITY", v));
    }
}

fn relay(st: &AppState, ch: i64, d: Value) {
    st.hub.send_users(&room_members(st, ch), &event("VOICE_ACT_OP", d));
}

fn refuse(st: &AppState, uid: i64, msg: &str) {
    st.hub.send_user(uid, &event("VOICE_ERROR", json!({ "message": msg })));
}

// ------------------------------------------------------------------ Droits

/// Peut agir dans l'appel : mêmes conditions que pour parler. Réponse gardée 5 s (un dessin envoie
/// beaucoup de messages). Renvoie `Some(privé)`.
async fn may_act(st: &AppState, user: &AuthUser, ch: i64) -> Option<bool> {
    static CACHE: Lazy<DashMap<(i64, i64), (Instant, Option<bool>)>> = Lazy::new(DashMap::new);
    if CACHE.len() > 5000 {
        CACHE.retain(|_, v| v.0.elapsed() < Duration::from_secs(5));
    }
    if !can_speak_on_stage(st, ch, user.id) {
        return None;
    }
    if let Some(c) = CACHE.get(&(user.id, ch)) {
        if c.0.elapsed() < Duration::from_secs(5) {
            return c.1;
        }
    }
    let ok = match messaging::channel_ctx(st, user.id, ch).await {
        Ok(ctx) => match ctx.server_id {
            None => Some(true),
            Some(sid) if ctx.can(perm::CONNECT) && ctx.can(perm::SPEAK) => messaging::server_write_guard(st, sid, user.id).await.is_ok().then_some(false),
            _ => None,
        },
        Err(_) => None,
    };
    CACHE.insert((user.id, ch), (Instant::now(), ok));
    ok
}

// ------------------------------------------------------------------ Actions reçues

pub async fn handle(st: &AppState, user: &AuthUser, d: &Value) {
    let Some(ch) = current_room(st, user.id) else { return };
    let Some(private) = may_act(st, user, ch).await else {
        return refuse(st, user.id, "Vous ne pouvez pas participer à l'activité de ce salon");
    };
    let a = d["a"].as_str().unwrap_or("");
    match a {
        "start" => start(st, user, ch, private, d).await,
        "stop" => {
            // Ne vise que l'activité affichée chez la personne : un clic en retard n'arrête pas la suivante.
            let gone = ACTS.remove_if(&ch, |_, x| d["kind"].as_str() == Some(x.kind));
            if let Some((_, act)) = gone {
                drop_files(st, files_of(&act)).await;
                st.hub.send_users(&room_members(st, ch), &event("VOICE_ACTIVITY", json!({"channel_id": ch, "kind": null, "stopped_by": user.id})));
            }
        }
        "put" | "del" | "clear" | "live" => board_op(st, user.id, ch, a, d),
        "add" => add_item(st, user, ch, d).await,
        "chat" => {
            // Petite discussion de l'activité : transmise, jamais enregistrée.
            let t = d["d"].as_str().unwrap_or("").trim();
            let max = if private { 4000 } else { 300 };
            if !t.is_empty() && t.chars().count() <= max && running(ch) {
                if let Err(e) = st.actions.check(&st.db, user.id, "activity_chat") {
                    return refuse(st, user.id, &e.message);
                }
                relay(st, ch, json!({"channel_id": ch, "a": "chat", "by": user.id, "d": t}));
            }
        }
        _ => {
            if let Some(gone) = step(st, user.id, ch, a, d) {
                publish(st, ch);
                drop_files(st, gone).await;
            }
        }
    }
}

async fn start(st: &AppState, user: &AuthUser, ch: i64, private: bool, d: &Value) {
    let Some(kind) = d["kind"].as_str().and_then(kind_of) else { return };
    if running(ch) {
        return refuse(st, user.id, "Une activité est déjà en cours dans cet appel");
    }
    if let Err(e) = st.actions.check(&st.db, user.id, "activity") {
        return refuse(st, user.id, &e.message);
    }
    let key = d["key"].as_str().filter(|k| private && k.len() <= MAX_KEY).map(String::from);
    if private && key.is_none() && matches!(kind, "watch" | "listen" | "board" | "draw") {
        return refuse(st, user.id, "Clé de chiffrement manquante");
    }
    let data = match kind {
        "watch" | "listen" => Data::Media(Media::default()),
        "board" => Data::Board(Board::default()),
        "connect4" | "tictactoe" => Data::Duel(Duel::new(kind == "connect4", user.id)),
        "draw" => Data::Draw(Draw {
            players: vec![user.id],
            scores: HashMap::new(),
            phase: Phase::Lobby,
            round: 0,
            drawer: 0,
            word: String::new(),
            used: vec![],
            deadline: 0,
            found: vec![],
            guesses: vec![],
            board: Board::default(),
        }),
        k if games::KINDS.contains(&k) => match games::Game::new(k, user.id) {
            Some(g) => Data::Game(g),
            None => return,
        },
        _ => match load_quiz(st, user.id, d).await {
            Some((title, author, qs)) => {
                Data::Quiz(Quiz { title, author, qs, i: 0, phase: Phase::Lobby, deadline: 0, answers: HashMap::new(), scores: HashMap::new() })
            }
            None => return refuse(st, user.id, "Ce quiz est introuvable"),
        },
    };
    // Deux personnes lancent en même temps : la première gagne.
    let mut taken = true;
    ACTS.entry(ch).or_insert_with(|| {
        taken = false;
        Act { kind, by: user.id, private, key, gen: seq(), data }
    });
    if taken {
        return refuse(st, user.id, "Une activité est déjà en cours dans cet appel");
    }
    // La personne a pu quitter l'appel pendant la préparation.
    if room_members(st, ch).is_empty() {
        ACTS.remove(&ch);
        return;
    }
    publish(st, ch);
}

fn board_op(st: &AppState, uid: i64, ch: i64, a: &str, d: &Value) {
    let mut full = false;
    let out = {
        let Some(mut act) = ACTS.get_mut(&ch) else { return };
        let board = match &mut act.data {
            Data::Board(b) => b,
            // Dessin à deviner : seule la personne qui dessine, pendant son tour.
            Data::Draw(g) if g.phase == Phase::Play && g.drawer_id() == Some(uid) => &mut g.board,
            _ => return,
        };
        match a {
            "put" => {
                let (Some(id), Some(e)) = (d["id"].as_str().filter(|i| !i.is_empty() && i.len() <= 40), d["d"].as_str()) else { return };
                if board.put(id, uid, e.to_string()) {
                    json!({"channel_id": ch, "a": "put", "by": uid, "id": id, "d": e})
                } else {
                    full = true;
                    Value::Null
                }
            }
            "del" => {
                let ids: Vec<String> = d["ids"].as_array().into_iter().flatten().filter_map(|x| x.as_str().map(String::from)).take(500).collect();
                board.del(&ids);
                json!({"channel_id": ch, "a": "del", "by": uid, "ids": ids})
            }
            "clear" => {
                board.clear();
                json!({"channel_id": ch, "a": "clear", "by": uid})
            }
            _ => {
                let Some(e) = d["d"].as_str().filter(|e| e.len() <= MAX_ELEMENT) else { return };
                json!({"channel_id": ch, "a": "live", "by": uid, "d": e})
            }
        }
    };
    if full {
        return refuse(st, uid, "Le dessin est plein : effacez une partie avant de continuer");
    }
    relay(st, ch, out);
}

/// Contenu d'un titre dans un salon de serveur : vidéo YouTube ou fichier envoyé sur Zouplin, rien d'autre.
fn clean_item(raw: &str) -> Option<String> {
    let v: Value = serde_json::from_str(raw).ok()?;
    let text = |k: &str, n: usize| v[k].as_str().unwrap_or("").chars().filter(|c| !c.is_control()).take(n).collect::<String>();
    match v["t"].as_str()? {
        "yt" => {
            let id = v["v"].as_str().filter(|i| i.len() == 11 && i.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))?;
            let img = v["img"].as_str().filter(|i| i.starts_with("/api/embed/") && i.len() < 2000).unwrap_or("");
            Some(json!({"t": "yt", "v": id, "title": text("title", 200), "img": img}).to_string())
        }
        "file" => {
            let url = v["url"].as_str().filter(|u| media_name(u).is_some())?;
            let mime = v["mime"].as_str().filter(|m| m.starts_with("audio/") || m.starts_with("video/"))?;
            Some(json!({"t": "file", "url": url, "title": text("title", 200), "mime": mime.chars().take(60).collect::<String>()}).to_string())
        }
        _ => None,
    }
}

/// Nom du fichier d'une adresse `/media/…` (lettres, chiffres, point et tiret).
fn media_name(url: &str) -> Option<&str> {
    let n = url.strip_prefix("/media/")?;
    (!n.is_empty() && n.len() <= 80 && !n.contains("..") && n.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))).then_some(n)
}

async fn add_item(st: &AppState, user: &AuthUser, ch: i64, d: &Value) {
    let Some(raw) = d["d"].as_str().filter(|r| r.len() <= 8192) else { return };
    let Some(private) = ACTS.get(&ch).filter(|a| matches!(a.data, Data::Media(_))).map(|a| a.private) else { return };
    if let Err(e) = st.actions.check(&st.db, user.id, "activity_add") {
        return refuse(st, user.id, &e.message);
    }
    let content = if private { Some(raw.to_string()) } else { clean_item(raw) };
    let Some(content) = content else {
        return refuse(st, user.id, "Seuls les liens YouTube et les fichiers audio ou vidéo sont acceptés");
    };
    // Le fichier n'est effacé à la fin que si cette personne vient de l'envoyer elle-même :
    // personne ne peut faire effacer le fichier de quelqu'un d'autre.
    let file = d["file"].as_str().and_then(media_name).filter(|n| crate::media::take_recent(n, user.id)).map(String::from);
    if let Some(f) = &file {
        let _ = sqlx::query("INSERT INTO activity_files (name, channel_id) VALUES ($1,$2) ON CONFLICT DO NOTHING").bind(f).bind(ch).execute(&st.db).await;
    }
    let added = match ACTS.get_mut(&ch).as_deref_mut() {
        Some(Act { data: Data::Media(m), .. }) if m.items.len() < MAX_QUEUE => {
            let id = seq();
            m.items.push(Item { id, by: user.id, d: content, file: file.clone() });
            if m.current.is_none() {
                m.current = Some(id);
                m.set(0.0, true);
            }
            m.note = Some((user.id, "add"));
            true
        }
        _ => false,
    };
    if added {
        publish(st, ch);
    } else {
        drop_files(st, file.into_iter().collect()).await;
        refuse(st, user.id, "La file est pleine (50 titres)");
    }
}

/// Fait avancer l'activité. `Some(fichiers à effacer)` : quelque chose a changé.
fn step(st: &AppState, uid: i64, ch: i64, a: &str, d: &Value) -> Option<Vec<String>> {
    let mut act = ACTS.get_mut(&ch)?;
    let act = &mut *act;
    let mut timer = None;
    let mut gone = vec![];
    let changed = match &mut act.data {
        Data::Media(m) => {
            let id = d["id"].as_u64();
            let i = m.index();
            match a {
                "pause" if m.playing => {
                    let p = m.now();
                    m.set(p, false);
                    m.note = Some((uid, "pause"));
                    true
                }
                "resume" if !m.playing && m.current.is_some() => {
                    let p = m.pos;
                    m.set(p, true);
                    m.note = Some((uid, "resume"));
                    true
                }
                "seek" => {
                    let p = d["pos"].as_f64().filter(|p| p.is_finite())?;
                    let on = m.playing;
                    m.set(p, on);
                    m.note = Some((uid, "seek"));
                    true
                }
                "play" => {
                    let n = m.items.iter().position(|x| Some(x.id) == id)?;
                    m.go(n);
                    m.note = Some((uid, "play"));
                    true
                }
                // `id` = titre affiché chez la personne : deux clics en même temps ne passent qu'un titre.
                "next" | "ended" if id.is_some() && id == m.current => {
                    let n = i? + 1;
                    if n < m.items.len() {
                        m.go(n);
                    } else {
                        m.set(0.0, false);
                    }
                    m.note = (a == "next").then_some((uid, "next"));
                    true
                }
                "prev" if id.is_some() && id == m.current => {
                    // Déjà bien avancé : on revient au début ; sinon, au titre d'avant.
                    let n = i?;
                    m.go(if m.now() > 5.0 || n == 0 { n } else { n - 1 });
                    m.note = Some((uid, "prev"));
                    true
                }
                "remove" => {
                    let n = m.items.iter().position(|x| Some(x.id) == id)?;
                    let was = m.current == id;
                    gone.extend(m.items.remove(n).file);
                    if was {
                        m.go(n);
                    }
                    m.note = Some((uid, "remove"));
                    true
                }
                _ => false,
            }
        }
        // Les dessins passent par `board_op`.
        Data::Board(_) => false,
        Data::Duel(g) => match a {
            "join" => {
                g.join(uid);
                true
            }
            "leave" => {
                g.quit(uid);
                true
            }
            "move" => {
                let ok = g.play(uid, d["c"].as_u64()? as usize);
                if ok && g.over.is_some() {
                    quest(st, "game", ch, g.seats.iter().flatten().copied().collect(), g.over.and_then(|i| g.seats.get(i).copied().flatten()).into_iter().collect());
                }
                ok
            }
            "again" if g.over.is_some() => {
                g.again();
                true
            }
            _ => false,
        },
        Data::Draw(g) => match a {
            "join" if g.players.len() < 12 && !g.players.contains(&uid) => {
                g.players.push(uid);
                true
            }
            "leave" => draw_leave(g, uid, &mut timer),
            "begin" if matches!(g.phase, Phase::Lobby | Phase::End) && g.players.len() >= 2 && g.players.contains(&uid) => {
                g.scores.clear();
                g.round = 0;
                g.drawer = 0;
                draw_turn(g, &mut timer);
                true
            }
            "guess" => draw_guess(g, uid, d["t"].as_str()?, &mut timer),
            _ => false,
        },
        Data::Quiz(q) => match a {
            "begin" if matches!(q.phase, Phase::Lobby | Phase::End) => {
                q.i = 0;
                q.scores.clear();
                quiz_ask(q, &mut timer);
                true
            }
            "answer" if q.phase == Phase::Play && !q.answers.contains_key(&uid) => {
                let c = d["c"].as_u64()? as usize;
                if c >= q.qs[q.i].a.len() || now_ms() > q.deadline {
                    return None;
                }
                q.answers.insert(uid, (c, now_ms()));
                if room_members(st, ch).iter().all(|m| q.answers.contains_key(m)) {
                    quiz_reveal(q, &mut timer);
                }
                true
            }
            _ => false,
        },
        Data::Game(g) => {
            let before = !g.finished().is_empty();
            let ok = g.step(uid, a, d, &mut timer);
            if ok && !before {
                quest(st, "game", ch, g.finished(), g.winners());
            }
            ok
        }
    };
    if let Some(ms) = timer {
        act.gen = seq();
        arm(st, ch, act.gen, ms);
    }
    changed.then_some(gone)
}

/// Partie finie à plusieurs : compte pour la quête de la semaine de chaque personne.
/// `won` : qui a gagné, pour le défi entre serveurs alliés.
fn quest(st: &AppState, code: &'static str, ch: i64, who: Vec<i64>, won: Vec<i64>) {
    if who.len() < 2 {
        return;
    }
    let (st, key) = (st.clone(), format!("{ch}:{}", now_ms()));
    tokio::spawn(async move {
        crate::bots::economy::earn(&st, ch, &who).await;
        let lost: Vec<i64> = who.iter().copied().filter(|u| !won.contains(u)).collect();
        crate::servers::duels::game_won(&st, &won, &lost).await;
        for uid in who {
            crate::social::quests::hit(&st, uid, code, &key).await;
        }
    });
}

/// Minuteur de l'étape en cours.
fn arm(st: &AppState, ch: i64, gen: u64, ms: u64) {
    let st = st.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(ms)).await;
        {
            let Some(mut act) = ACTS.get_mut(&ch) else { return };
            if act.gen != gen {
                return;
            }
            let mut timer = None;
            match &mut act.data {
                Data::Draw(g) if g.phase == Phase::Play => draw_reveal(g, &mut timer),
                Data::Draw(g) if g.phase == Phase::Reveal => {
                    draw_next(g, &mut timer);
                    if g.phase == Phase::End {
                        quest(&st, "game", ch, g.players.clone(), super::games::best(&g.scores));
                    }
                }
                Data::Quiz(q) if q.phase == Phase::Play => quiz_reveal(q, &mut timer),
                Data::Quiz(q) if q.phase == Phase::Reveal => {
                    q.i += 1;
                    if q.i < q.qs.len() {
                        quiz_ask(q, &mut timer);
                    } else {
                        q.phase = Phase::End;
                        let who: Vec<i64> = q.scores.keys().copied().collect();
                        quest(&st, "quiz", ch, who, super::games::best(&q.scores));
                    }
                }
                Data::Game(g) => {
                    let before = !g.finished().is_empty();
                    if !g.tick(&mut timer) {
                        return;
                    }
                    if !before {
                        quest(&st, "game", ch, g.finished(), g.winners());
                    }
                }
                _ => return,
            }
            act.gen = seq();
            if let Some(ms) = timer {
                arm(&st, ch, act.gen, ms);
            }
        }
        publish(&st, ch);
    });
}

// ------------------------------------------------------------------ Dessin à deviner

const WORDS: &str = "voilier,montagne,parapluie,guitare,escargot,phare,cactus,fusée,château,papillon,bicyclette,arc-en-ciel,pizza,lunettes,robot,volcan,\
baleine,horloge,tente,avion,piano,champignon,dragon,igloo,cerf-volant,tortue,sapin,ampoule,fantôme,couronne,moulin,girafe,ancre,échelle,gâteau,\
lapin,hélicoptère,pont,bougie,crocodile,tracteur,étoile,tambour,poisson,ballon,sorcière,pingouin,île,clé,camion,araignée,pyramide,chapeau,\
hibou,cascade,banane,trésor,licorne,brosse à dents,éléphant,train,cheminée,abeille,télescope,masque,éclair,ananas,skateboard,pieuvre,marteau,\
feu de camp,sirène,grenouille,toboggan,valise,aimant,kangourou,microscope,pomme,barrage,pirate,cygne,ciseaux,tornade,fromage,boussole,\
épouvantail,coccinelle,métro,parachute,cadenas,flamant rose,tonneau,raquette,iceberg,renard,arrosoir,trompette,labyrinthe,poubelle,autruche,\
carotte,satellite,hamac,perroquet,sablier,camping-car,méduse,enclume,cerise,fourchette,scorpion,phoque,trottinette,bouclier,pastèque,puits,\
loupe,hérisson,manège,violon,palmier,cloche,dauphin,ascenseur,noix de coco,journal,bonhomme de neige,appareil photo,dinosaure,crêpe,rame,\
mille-pattes,écharpe,catapulte,corbeau,théière,chaussette,grue,marguerite,zèbre,lampe de poche,requin,cage,sous-marin,croissant,fermeture éclair";

fn pick_word(used: &mut Vec<String>) -> String {
    let all: Vec<&str> = WORDS.split(',').filter(|w| !used.iter().any(|u| u == w)).collect();
    let w = if all.is_empty() { "surprise" } else { all[rand::thread_rng().gen_range(0..all.len())] };
    used.push(w.to_string());
    w.to_string()
}

/// Minuscules, sans accents ni signes : « Feu-de-Camp » vaut « feu de camp ».
pub fn plain(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .filter_map(|c| match c {
            'à' | 'â' | 'ä' => Some('a'),
            'é' | 'è' | 'ê' | 'ë' => Some('e'),
            'î' | 'ï' => Some('i'),
            'ô' | 'ö' => Some('o'),
            'ù' | 'û' | 'ü' => Some('u'),
            'ç' => Some('c'),
            c if c.is_alphanumeric() => Some(c),
            _ => None,
        })
        .collect()
}

fn draw_turn(g: &mut Draw, timer: &mut Option<u64>) {
    g.word = pick_word(&mut g.used);
    g.phase = Phase::Play;
    g.found.clear();
    g.guesses.clear();
    g.board.clear();
    g.deadline = now_ms() + DRAW_MS;
    *timer = Some(DRAW_MS);
}

fn draw_reveal(g: &mut Draw, timer: &mut Option<u64>) {
    g.phase = Phase::Reveal;
    g.deadline = now_ms() + REVEAL_MS;
    *timer = Some(REVEAL_MS);
}

fn draw_next(g: &mut Draw, timer: &mut Option<u64>) {
    g.drawer = g.drawer.wrapping_add(1);
    if g.drawer >= g.players.len() {
        g.drawer = 0;
        g.round += 1;
    }
    if g.players.len() < 2 || g.round >= DRAW_ROUNDS {
        g.phase = Phase::End;
        g.round = DRAW_ROUNDS - 1;
        g.board.clear();
    } else {
        draw_turn(g, timer);
    }
}

fn draw_guess(g: &mut Draw, uid: i64, t: &str, timer: &mut Option<u64>) -> bool {
    let t: String = t.trim().chars().filter(|c| !c.is_control()).take(60).collect();
    // Ni la personne qui dessine, ni celles qui ont trouvé : elles pourraient donner le mot.
    if g.phase != Phase::Play || t.is_empty() || !g.players.contains(&uid) || g.drawer_id() == Some(uid) || g.found.contains(&uid) {
        return false;
    }
    let mut points = 0;
    if plain(&t) == plain(&g.word) {
        points = 40 + (60 * g.deadline.saturating_sub(now_ms()) / DRAW_MS) as u32;
        g.found.push(uid);
        *g.scores.entry(uid).or_default() += points;
        if let Some(d) = g.drawer_id() {
            *g.scores.entry(d).or_default() += 25;
        }
    }
    g.guesses.push((uid, if points > 0 { String::new() } else { t }, points));
    if g.guesses.len() > 60 {
        g.guesses.remove(0);
    }
    if g.all_found() {
        draw_reveal(g, timer);
    }
    true
}

fn draw_leave(g: &mut Draw, uid: i64, timer: &mut Option<u64>) -> bool {
    let Some(i) = g.players.iter().position(|p| *p == uid) else { return false };
    let drawing = g.phase == Phase::Play && i == g.drawer;
    g.players.remove(i);
    g.found.retain(|f| *f != uid);
    if (i < g.drawer || drawing) && g.drawer != usize::MAX || (i == g.drawer && g.phase == Phase::Reveal) {
        // `draw_next` avance d'une place : on recule d'un cran, y compris avant la première.
        g.drawer = g.drawer.wrapping_sub(1);
    }
    if matches!(g.phase, Phase::Play | Phase::Reveal) && g.players.len() < 2 {
        g.phase = Phase::End;
        g.drawer = 0;
        g.board.clear();
        *timer = None;
    } else if drawing {
        draw_next(g, timer);
    } else if g.phase == Phase::Play && g.all_found() {
        draw_reveal(g, timer);
    }
    true
}

// ------------------------------------------------------------------ Quiz

fn quiz_ask(q: &mut Quiz, timer: &mut Option<u64>) {
    q.phase = Phase::Play;
    q.answers.clear();
    q.deadline = now_ms() + QUIZ_MS;
    *timer = Some(QUIZ_MS);
}

fn quiz_reveal(q: &mut Quiz, timer: &mut Option<u64>) {
    let right = q.qs[q.i].c;
    for (uid, (c, at)) in &q.answers {
        if *c == right {
            // 100 points au plus, 50 au dernier moment.
            *q.scores.entry(*uid).or_default() += 50 + (50 * q.deadline.saturating_sub(*at) / QUIZ_MS) as u32;
        }
    }
    q.phase = Phase::Reveal;
    q.deadline = now_ms() + REVEAL_MS;
    *timer = Some(REVEAL_MS);
}

/// Quiz fournis avec Zouplin : (code, titre, questions « question|bonne réponse|autre|autre|autre »).
const BUILTIN: &[(&str, &str, &[&str])] = &[
    (
        "culture",
        "Culture générale",
        &[
            "Quelle planète est la plus proche du Soleil ?|Mercure|Vénus|Mars|La Terre",
            "Combien de côtés a un hexagone ?|6|5|7|8",
            "Qui a peint La Joconde ?|Léonard de Vinci|Michel-Ange|Raphaël|Botticelli",
            "Quel est le plus grand océan ?|Pacifique|Atlantique|Indien|Arctique",
            "En quelle année a eu lieu la prise de la Bastille ?|1789|1792|1804|1715",
            "Quel métal est liquide à température ambiante ?|Le mercure|Le plomb|L'étain|Le zinc",
            "Combien y a-t-il de touches sur un piano classique ?|88|76|92|64",
            "Quelle est la capitale de l'Australie ?|Canberra|Sydney|Melbourne|Perth",
            "Quel organe produit l'insuline ?|Le pancréas|Le foie|La rate|Le rein",
            "Quel écrivain a créé Jean Valjean ?|Victor Hugo|Émile Zola|Honoré de Balzac|Alexandre Dumas",
        ],
    ),
    (
        "nature",
        "Animaux et nature",
        &[
            "Quel est l'animal terrestre le plus rapide ?|Le guépard|Le lion|L'antilope|Le lapin",
            "Combien de cœurs a une pieuvre ?|3|1|2|8",
            "Comment appelle-t-on le petit du lapin ?|Le lapereau|Le levraut|Le faon|Le marcassin",
            "Quel est le plus grand mammifère du monde ?|La baleine bleue|L'éléphant d'Afrique|Le cachalot|L'orque",
            "Quel gaz les plantes absorbent-elles pour la photosynthèse ?|Le dioxyde de carbone|L'oxygène|L'azote|L'hélium",
            "Combien de pattes a une araignée ?|8|6|10|12",
            "Quel arbre produit des glands ?|Le chêne|Le hêtre|Le frêne|Le bouleau",
            "Quel oiseau ne vole pas ?|L'autruche|Le héron|Le flamant rose|Le cygne",
            "Dans quel milieu vit l'axolotl ?|L'eau douce|La mer|Le désert|Les arbres",
            "Quelle est la plus haute montagne d'Europe occidentale ?|Le mont Blanc|Le Cervin|La Jungfrau|Le mont Rose",
        ],
    ),
];

async fn load_quiz(st: &AppState, uid: i64, d: &Value) -> Option<(String, Option<i64>, Vec<Question>)> {
    let (title, author, mut qs) = if let Some(code) = d["quiz"].as_str() {
        let (_, title, list) = BUILTIN.iter().find(|b| b.0 == code)?;
        let qs = list
            .iter()
            .map(|l| {
                let mut p = l.split('|').map(String::from);
                Question { q: p.next().unwrap_or_default(), a: p.collect(), c: 0 }
            })
            .collect();
        (title.to_string(), None, qs)
    } else {
        // Seulement ses propres quiz.
        let row: Option<(String, Value)> =
            sqlx::query_as("SELECT title, questions FROM quizzes WHERE id = $1 AND user_id = $2").bind(d["quiz"].as_i64()?).bind(uid).fetch_optional(&st.db).await.ok()?;
        let (t, q) = row?;
        (t, Some(uid), serde_json::from_value::<Vec<Question>>(q).ok()?)
    };
    // Réponses mélangées : la bonne n'est pas toujours à la même place.
    let mut rng = rand::thread_rng();
    for q in &mut qs {
        for i in (1..q.a.len()).rev() {
            let j = rng.gen_range(0..=i);
            q.a.swap(i, j);
            if q.c == i {
                q.c = j;
            } else if q.c == j {
                q.c = i;
            }
        }
    }
    (!qs.is_empty()).then_some((title, author, qs))
}

#[derive(Deserialize)]
struct QuizReq {
    title: String,
    questions: Vec<Question>,
}

fn check_quiz(r: &QuizReq) -> ApiResult<(String, Value)> {
    let len = |s: &str| s.trim().chars().count();
    if !(1..=60).contains(&len(&r.title)) {
        return Err(AppError::bad_request("Titre du quiz : 1 à 60 caractères"));
    }
    if r.questions.is_empty() || r.questions.len() > 30 {
        return Err(AppError::bad_request("Un quiz contient de 1 à 30 questions"));
    }
    for (i, q) in r.questions.iter().enumerate() {
        if !(1..=200).contains(&len(&q.q)) || !(2..=4).contains(&q.a.len()) || q.a.iter().any(|a| !(1..=100).contains(&len(a))) || q.c >= q.a.len() {
            return Err(AppError::bad_request(format!("Question {} : il faut un texte, 2 à 4 réponses remplies et une bonne réponse", i + 1)));
        }
    }
    let qs: Vec<Question> =
        r.questions.iter().map(|q| Question { q: q.q.trim().into(), a: q.a.iter().map(|a| a.trim().to_string()).collect(), c: q.c }).collect();
    Ok((r.title.trim().to_string(), json!(qs)))
}

async fn list_quizzes(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let mine: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_agg(jsonb_build_object('id', id, 'title', title, 'questions', questions) ORDER BY updated_at DESC) FROM quizzes WHERE user_id = $1",
    )
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    let ready: Vec<Value> = BUILTIN.iter().map(|b| json!({"id": b.0, "title": b.1, "count": b.2.len()})).collect();
    Ok(Json(json!({"mine": mine.unwrap_or_else(|| json!([])), "ready": ready})))
}

async fn create_quiz(State(st): State<AppState>, u: AuthUser, Json(r): Json<QuizReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "quiz_save")?;
    let (title, qs) = check_quiz(&r)?;
    let id: Option<i64> = sqlx::query_scalar(
        "INSERT INTO quizzes (user_id, title, questions) SELECT $1, $2, $3 WHERE (SELECT count(*) FROM quizzes WHERE user_id = $1) < 30 RETURNING id",
    )
    .bind(u.id)
    .bind(title)
    .bind(qs)
    .fetch_optional(&st.db)
    .await?;
    let id = id.ok_or_else(|| AppError::bad_request("30 quiz au maximum : supprimez-en un"))?;
    Ok(Json(json!({ "id": id })))
}

async fn save_quiz(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<QuizReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "quiz_save")?;
    let (title, qs) = check_quiz(&r)?;
    let n = sqlx::query("UPDATE quizzes SET title = $3, questions = $4, updated_at = now() WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(u.id)
        .bind(title)
        .bind(qs)
        .execute(&st.db)
        .await?;
    if n.rows_affected() == 0 {
        return Err(AppError::not_found("Quiz introuvable"));
    }
    Ok(Json(json!({ "id": id })))
}

async fn delete_quiz(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let n = sqlx::query("DELETE FROM quizzes WHERE id = $1 AND user_id = $2").bind(id).bind(u.id).execute(&st.db).await?;
    if n.rows_affected() == 0 {
        return Err(AppError::not_found("Quiz introuvable"));
    }
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Arrivées, départs, fichiers

pub fn on_join(st: &AppState, ch: i64, uid: i64) {
    let v = ACTS.get(&ch).map(|a| view(ch, &a, uid));
    if let Some(v) = v {
        st.hub.send_user(uid, &event("VOICE_ACTIVITY", v));
    }
}

/// Départ d'une personne. Court délai : une page rechargée ou un réseau coupé ne fait pas perdre la
/// partie ni le dessin.
pub fn on_leave(st: &AppState, ch: i64, uid: i64) {
    if !running(ch) {
        return;
    }
    let st = st.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(8)).await;
        let members = room_members(&st, ch);
        if members.contains(&uid) {
            return;
        }
        if members.is_empty() {
            if let Some((_, act)) = ACTS.remove(&ch) {
                drop_files(&st, files_of(&act)).await;
            }
            return;
        }
        let mut changed = step(&st, uid, ch, "leave", &Value::Null).is_some();
        // Quiz : la personne partie était la dernière attendue.
        let gen = ACTS.get_mut(&ch).and_then(|mut a| {
            let Data::Quiz(q) = &mut a.data else { return None };
            if q.phase != Phase::Play || !members.iter().all(|m| q.answers.contains_key(m)) {
                return None;
            }
            let mut timer = None;
            quiz_reveal(q, &mut timer);
            a.gen = seq();
            Some((a.gen, timer.unwrap_or(REVEAL_MS)))
        });
        if let Some((gen, ms)) = gen {
            arm(&st, ch, gen, ms);
            changed = true;
        }
        if changed {
            publish(&st, ch);
        }
    });
}

fn files_of(a: &Act) -> Vec<String> {
    match &a.data {
        Data::Media(m) => m.items.iter().filter_map(|i| i.file.clone()).collect(),
        _ => vec![],
    }
}

async fn drop_files(st: &AppState, names: Vec<String>) {
    for n in names {
        match tokio::fs::remove_file(st.cfg.media_dir.join(&n)).await {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => continue, // nouvel essai au prochain démarrage
            _ => {}
        }
        let _ = sqlx::query("DELETE FROM activity_files WHERE name = $1").bind(&n).execute(&st.db).await;
    }
}

/// Démarrage du serveur : plus aucune activité, donc plus aucun de leurs fichiers.
pub async fn cleanup_at_start(st: &AppState) {
    let names: Vec<String> = sqlx::query_scalar("SELECT name FROM activity_files").fetch_all(&st.db).await.unwrap_or_default();
    drop_files(st, names).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn puissance4_aligne() {
        let mut g = Duel::new(true, 1);
        g.join(2);
        for c in [0, 1, 0, 1, 0, 1] {
            let who = g.seats[g.turn].unwrap();
            assert!(g.play(who, c));
        }
        // La personne qui arrive commence : c'est elle qui a joué la colonne 0.
        assert!(!g.play(1, 3), "pas son tour");
        assert!(g.play(2, 0));
        assert_eq!(g.over, Some(1));
        assert_eq!(g.line.len(), 4);
        // La personne qui attend prend la place de celle qui a perdu.
        g.join(3);
        g.again();
        assert_eq!(g.seats, [Some(3), Some(2)]);
        assert_eq!(g.queue, vec![1]);
        assert!(g.cells.iter().all(|c| *c == 0));
    }

    #[test]
    fn puissance4_diagonale_sans_retour_a_la_ligne() {
        // Quatre cases qui se suivent en passant d'un bord à l'autre ne sont pas alignées.
        let mut c = vec![0u8; 42];
        for i in [5, 6, 7, 8] {
            c[i] = 1;
        }
        assert!(winning_line(&c, true, 6).is_none());
        let mut c = vec![0u8; 42];
        for i in [3, 9, 15, 21] {
            c[i] = 2;
        }
        assert!(winning_line(&c, true, 15).is_some());
    }

    #[test]
    fn morpion_egalite() {
        let mut g = Duel::new(false, 1);
        g.join(2);
        for c in [0, 1, 2, 4, 3, 5, 7, 6, 8] {
            let who = g.seats[g.turn].unwrap();
            assert!(g.play(who, c));
        }
        assert_eq!(g.over, Some(2));
    }

    #[test]
    fn mots_sans_accents() {
        assert_eq!(plain("Feu-de-Camp "), plain("feu de camp"));
        assert_eq!(plain("ÉLÉPHANT"), "elephant");
    }

    fn game(n: i64) -> Draw {
        Draw { players: (1..=n).collect(), scores: HashMap::new(), phase: Phase::Lobby, round: 0, drawer: 0, word: String::new(), used: vec![], deadline: 0, found: vec![], guesses: vec![], board: Board::default() }
    }

    #[test]
    fn dessin_departs() {
        // La première personne part pendant son dessin : la suivante dessine, dans la même manche.
        let (mut g, mut t) = (game(3), None);
        draw_turn(&mut g, &mut t);
        assert!(draw_leave(&mut g, 1, &mut t));
        assert_eq!((g.drawer_id(), g.round), (Some(2), 0));
        // La dernière part pendant son dessin : manche suivante.
        let mut g = game(3);
        g.drawer = 2;
        draw_turn(&mut g, &mut t);
        draw_leave(&mut g, 3, &mut t);
        assert_eq!((g.drawer_id(), g.round), (Some(1), 1));
        // Plus qu'une personne : partie terminée.
        draw_leave(&mut g, 1, &mut t);
        assert!(g.phase == Phase::End);
    }

    #[test]
    fn titres_acceptes() {
        assert!(clean_item(r#"{"t":"yt","v":"dQw4w9WgXcQ","title":"x"}"#).is_some());
        assert!(clean_item(r#"{"t":"yt","v":"../../../etc"}"#).is_none());
        assert!(clean_item(r#"{"t":"file","url":"/media/ab.mp4","mime":"video/mp4"}"#).is_some());
        assert!(clean_item(r#"{"t":"file","url":"https://pirate.test/a.mp4","mime":"video/mp4"}"#).is_none());
        assert!(clean_item(r#"{"t":"file","url":"/media/../secret","mime":"video/mp4"}"#).is_none());
        assert!(clean_item(r#"{"t":"file","url":"/media/a.html","mime":"text/html"}"#).is_none());
    }
}
