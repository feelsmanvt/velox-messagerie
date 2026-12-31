//! Jeux d'appel : bataille navale, échecs, petit bac et loup-garou.
//!
//! Le serveur connaît seul ce qui est caché (bateaux, réponses, rôles) : `view` n'envoie à chaque
//! personne que ce qu'elle a le droit de voir, et `step` refuse tout coup hors des règles.

use std::collections::HashMap;

use rand::{seq::SliceRandom, Rng};
use serde_json::{json, Value};

use super::now_ms;

pub enum Game {
    Battle(Battle),
    Chess(Box<Chess>),
    Bac(Bac),
    Wolf(Wolf),
}

pub const KINDS: [&str; 4] = ["battleship", "chess", "bac", "werewolf"];

impl Game {
    pub fn new(kind: &str, by: i64) -> Option<Game> {
        Some(match kind {
            "battleship" => Game::Battle(Battle { seats: Seats::new(by), fleets: [vec![], vec![]], shots: [vec![], vec![]], turn: 0, over: None, gave_up: false }),
            "chess" => Game::Chess(Box::new(Chess::new(by))),
            "bac" => Game::Bac(Bac::new(by)),
            "werewolf" => Game::Wolf(Wolf::new(by)),
            _ => return None,
        })
    }
    pub fn view(&self, uid: i64) -> Value {
        match self {
            Game::Battle(g) => g.view(uid),
            Game::Chess(g) => g.view(uid),
            Game::Bac(g) => g.view(uid),
            Game::Wolf(g) => g.view(uid),
        }
    }
    /// Vrai : quelque chose a changé. `timer` : durée de la nouvelle étape, s'il y en a une.
    pub fn step(&mut self, uid: i64, a: &str, d: &Value, timer: &mut Option<u64>) -> bool {
        match self {
            Game::Battle(g) => g.step(uid, a, d),
            Game::Chess(g) => g.step(uid, a, d, timer),
            Game::Bac(g) => g.step(uid, a, d, timer),
            Game::Wolf(g) => g.step(uid, a, d, timer),
        }
    }
    /// Fin du temps de l'étape.
    pub fn tick(&mut self, timer: &mut Option<u64>) -> bool {
        match self {
            Game::Battle(_) => false,
            Game::Chess(g) => g.tick(),
            Game::Bac(g) => g.tick(timer),
            Game::Wolf(g) => g.tick(timer),
        }
    }
    /// Personnes d'une partie terminée (vide tant qu'elle continue).
    pub fn finished(&self) -> Vec<i64> {
        match self {
            Game::Battle(g) if g.over.is_some() => g.seats.now(),
            Game::Chess(g) if g.over.is_some() => g.seats.now(),
            Game::Bac(g) if g.phase == "end" => g.players.clone(),
            Game::Wolf(g) if g.phase == "end" => g.players.iter().map(|p| p.id).collect(),
            _ => vec![],
        }
    }
    /// Personnes qui ont gagné une partie terminée (personne à égalité).
    pub fn winners(&self) -> Vec<i64> {
        let seat = |s: &Seats, over: Option<usize>| over.and_then(|i| s.at.get(i).copied().flatten()).into_iter().collect();
        match self {
            Game::Battle(g) => seat(&g.seats, g.over),
            Game::Chess(g) => seat(&g.seats, g.over),
            Game::Bac(g) if g.phase == "end" => best(&g.scores),
            Game::Wolf(g) => g.won.map_or(vec![], |w| g.players.iter().filter(|p| (p.role == "wolf") == (w == "wolves")).map(|p| p.id).collect()),
            _ => vec![],
        }
    }
    /// Le jeu coupe-t-il le micro de cette personne en ce moment ?
    pub fn silenced(&self, uid: i64) -> bool {
        matches!(self, Game::Wolf(g) if g.silenced(uid))
    }
}

/// Meilleur score d'une partie, à plusieurs en cas d'égalité ; personne si tout le monde est à zéro.
pub fn best(scores: &HashMap<i64, u32>) -> Vec<i64> {
    let top = scores.values().copied().max().unwrap_or(0);
    scores.iter().filter(|(_, n)| top > 0 && **n == top).map(|(u, _)| *u).collect()
}

// ------------------------------------------------------------------ Deux places et une file

struct Seats {
    at: [Option<i64>; 2],
    queue: Vec<i64>,
    wins: HashMap<i64, u32>,
}

impl Seats {
    fn new(by: i64) -> Self {
        Seats { at: [Some(by), None], queue: vec![], wins: HashMap::new() }
    }
    fn now(&self) -> Vec<i64> {
        self.at.iter().flatten().copied().collect()
    }
    fn of(&self, uid: i64) -> Option<usize> {
        self.at.iter().position(|s| *s == Some(uid))
    }
    fn full(&self) -> bool {
        self.at.iter().all(|s| s.is_some())
    }
    fn fill(&mut self) -> bool {
        let mut moved = false;
        for i in 0..2 {
            if self.at[i].is_none() && !self.queue.is_empty() {
                self.at[i] = Some(self.queue.remove(0));
                moved = true;
            }
        }
        moved
    }
    /// Vrai : la personne a pris une place libre.
    fn join(&mut self, uid: i64) -> bool {
        if self.of(uid).is_some() || self.queue.contains(&uid) || self.queue.len() >= 50 {
            return false;
        }
        self.queue.push(uid);
        self.fill()
    }
    /// Vrai : la personne avait une place.
    fn quit(&mut self, uid: i64, playing: bool) -> bool {
        self.queue.retain(|q| *q != uid);
        let Some(i) = self.of(uid) else { return false };
        if playing {
            self.win(1 - i);
        }
        self.at[i] = None;
        self.fill();
        true
    }
    fn win(&mut self, i: usize) {
        if let Some(u) = self.at[i] {
            *self.wins.entry(u).or_default() += 1;
        }
    }
    /// Partie suivante : la personne qui a perdu laisse sa place si quelqu'un attend.
    fn next(&mut self, loser: usize) {
        if !self.queue.is_empty() {
            if let Some(out) = self.at[loser].take() {
                self.queue.push(out);
            }
            self.fill();
        }
    }
    fn view(&self) -> Value {
        json!({"at": self.at, "queue": self.queue, "wins": self.wins})
    }
}

// ------------------------------------------------------------------ Bataille navale (10 × 10)

const FLEET: [usize; 5] = [5, 4, 3, 3, 2];

pub struct Battle {
    seats: Seats,
    /// Cases de chaque bateau ; vide tant que la flotte n'est pas placée.
    fleets: [Vec<Vec<usize>>; 2],
    /// Tirs reçus par chaque place.
    shots: [Vec<usize>; 2],
    turn: usize,
    over: Option<usize>,
    gave_up: bool,
}

/// Flotte valable : cinq bateaux dans la grille, sans se croiser.
fn fleet(v: &Value) -> Option<Vec<Vec<usize>>> {
    let list = v.as_array().filter(|l| l.len() == FLEET.len())?;
    let mut used = [false; 100];
    let mut out = vec![];
    for (n, s) in FLEET.iter().zip(list) {
        let (c, down) = (s[0].as_u64().filter(|c| *c < 100)? as usize, s[1].as_bool()?);
        let (x, y) = (c % 10, c / 10);
        if (if down { y } else { x }) + n > 10 {
            return None;
        }
        let cells: Vec<usize> = (0..*n).map(|i| if down { c + i * 10 } else { c + i }).collect();
        for c in &cells {
            if std::mem::replace(&mut used[*c], true) {
                return None;
            }
        }
        out.push(cells);
    }
    Some(out)
}

impl Battle {
    fn reset(&mut self) {
        self.fleets = [vec![], vec![]];
        self.shots = [vec![], vec![]];
        self.over = None;
        self.gave_up = false;
    }
    fn playing(&self) -> bool {
        self.over.is_none() && self.seats.full() && self.fleets.iter().all(|f| !f.is_empty())
    }
    fn sunk(&self, i: usize) -> Vec<&Vec<usize>> {
        self.fleets[i].iter().filter(|s| s.iter().all(|c| self.shots[i].contains(c))).collect()
    }
    fn view(&self, uid: i64) -> Value {
        let me = self.seats.of(uid);
        let boards: Vec<Value> = (0..2)
            .map(|i| {
                let all: Vec<usize> = self.fleets[i].iter().flatten().copied().collect();
                let sunk = self.sunk(i);
                json!({
                    "ready": !self.fleets[i].is_empty(),
                    "shots": self.shots[i].iter().map(|c| json!([c, all.contains(c)])).collect::<Vec<_>>(),
                    "sunk": sunk, "left": FLEET.len() - sunk.len(),
                    // Bateaux : seulement les siens, puis ceux des deux à la fin.
                    "ships": (me == Some(i) || self.over.is_some()).then_some(&self.fleets[i]),
                })
            })
            .collect();
        json!({"seats": self.seats.view(), "boards": boards, "turn": self.turn, "playing": self.playing(), "over": self.over, "gave_up": self.gave_up})
    }
    fn step(&mut self, uid: i64, a: &str, d: &Value) -> bool {
        let me = self.seats.of(uid);
        match (a, me) {
            ("join", None) => {
                if self.seats.join(uid) {
                    self.reset();
                }
                true
            }
            ("leave", _) => {
                let playing = self.playing();
                if self.seats.quit(uid, playing) {
                    self.reset();
                }
                true
            }
            ("place", Some(i)) if self.over.is_none() && self.fleets[i].is_empty() => match fleet(&d["ships"]) {
                Some(f) => {
                    self.fleets[i] = f;
                    if self.playing() {
                        self.turn = rand::thread_rng().gen_range(0..2);
                    }
                    true
                }
                None => false,
            },
            ("shoot", Some(i)) if self.playing() && self.turn == i => {
                let (o, Some(c)) = (1 - i, d["c"].as_u64().filter(|c| *c < 100).map(|c| c as usize)) else { return false };
                if self.shots[o].contains(&c) {
                    return false;
                }
                self.shots[o].push(c);
                if self.sunk(o).len() == FLEET.len() {
                    self.over = Some(i);
                    self.seats.win(i);
                } else {
                    self.turn = o;
                }
                true
            }
            ("resign", Some(i)) if self.playing() => {
                self.over = Some(1 - i);
                self.gave_up = true;
                self.seats.win(1 - i);
                true
            }
            ("again", _) => {
                let Some(w) = self.over else { return false };
                self.seats.next(1 - w);
                self.reset();
                true
            }
            _ => false,
        }
    }
}

// ------------------------------------------------------------------ Échecs

/// Cases de 0 (a8) à 63 (h1). Majuscules : blancs ; minuscules : noirs ; `.` : vide.
#[derive(Clone, PartialEq)]
struct Pos {
    b: [u8; 64],
    white: bool,
    /// Roques encore possibles : petit et grand blancs, petit et grand noirs.
    castle: [bool; 4],
    ep: Option<usize>,
    half: u32,
}

const START: &str = "rnbqkbnrpppppppp................................PPPPPPPPRNBQKBNR";
const ROOK: [(i32, i32); 4] = [(1, 0), (-1, 0), (0, 1), (0, -1)];
const BISHOP: [(i32, i32); 4] = [(1, 1), (1, -1), (-1, 1), (-1, -1)];
const KNIGHT: [(i32, i32); 8] = [(1, 2), (2, 1), (-1, 2), (-2, 1), (1, -2), (2, -1), (-1, -2), (-2, -1)];

fn shift(c: usize, dx: i32, dy: i32) -> Option<usize> {
    let (x, y) = (c as i32 % 8 + dx, c as i32 / 8 + dy);
    ((0..8).contains(&x) && (0..8).contains(&y)).then_some((y * 8 + x) as usize)
}

impl Pos {
    fn start() -> Pos {
        Pos { b: START.as_bytes().try_into().expect("64 cases"), white: true, castle: [true; 4], ep: None, half: 0 }
    }
    fn mine(&self, c: usize, white: bool) -> bool {
        if white { self.b[c].is_ascii_uppercase() } else { self.b[c].is_ascii_lowercase() }
    }
    fn attacked(&self, c: usize, by_white: bool) -> bool {
        let is = |t: Option<usize>, k: u8| t.is_some_and(|t| self.b[t] == if by_white { k.to_ascii_uppercase() } else { k });
        let dy = if by_white { 1 } else { -1 };
        if is(shift(c, 1, dy), b'p') || is(shift(c, -1, dy), b'p') || KNIGHT.iter().any(|(x, y)| is(shift(c, *x, *y), b'n')) {
            return true;
        }
        for (dirs, k) in [(ROOK, b'r'), (BISHOP, b'b')] {
            for (dx, dy) in dirs {
                let mut at = shift(c, dx, dy);
                if is(at, b'k') {
                    return true;
                }
                while let Some(t) = at {
                    if self.b[t] != b'.' {
                        if is(at, k) || is(at, b'q') {
                            return true;
                        }
                        break;
                    }
                    at = shift(t, dx, dy);
                }
            }
        }
        false
    }
    fn check(&self, white: bool) -> bool {
        let k = if white { b'K' } else { b'k' };
        self.b.iter().position(|p| *p == k).is_some_and(|c| self.attacked(c, !white))
    }
    /// Cases atteignables, sans regarder si le roi reste en échec.
    fn reach(&self, from: usize) -> Vec<usize> {
        let w = self.white;
        let mut out = vec![];
        if !self.mine(from, w) {
            return out;
        }
        let slide = |dirs: &[(i32, i32)], far: bool, out: &mut Vec<usize>| {
            for (dx, dy) in dirs {
                let mut at = shift(from, *dx, *dy);
                while let Some(t) = at {
                    if self.mine(t, w) {
                        break;
                    }
                    out.push(t);
                    if self.b[t] != b'.' || !far {
                        break;
                    }
                    at = shift(t, *dx, *dy);
                }
            }
        };
        match self.b[from].to_ascii_lowercase() {
            b'p' => {
                let dy = if w { -1 } else { 1 };
                if let Some(t) = shift(from, 0, dy).filter(|t| self.b[*t] == b'.') {
                    out.push(t);
                    if from / 8 == if w { 6 } else { 1 } {
                        out.extend(shift(from, 0, dy * 2).filter(|t| self.b[*t] == b'.'));
                    }
                }
                for dx in [1, -1] {
                    out.extend(shift(from, dx, dy).filter(|t| self.mine(*t, !w) || self.ep == Some(*t)));
                }
            }
            b'n' => slide(&KNIGHT, false, &mut out),
            b'b' => slide(&BISHOP, true, &mut out),
            b'r' => slide(&ROOK, true, &mut out),
            b'q' => {
                slide(&ROOK, true, &mut out);
                slide(&BISHOP, true, &mut out);
            }
            _ => {
                slide(&ROOK, false, &mut out);
                slide(&BISHOP, false, &mut out);
                let (home, o) = if w { (60, 0) } else { (4, 2) };
                let free = |l: &[usize]| l.iter().all(|c| self.b[*c] == b'.');
                if from == home && !self.attacked(home, !w) {
                    if self.castle[o] && free(&[home + 1, home + 2]) && !self.attacked(home + 1, !w) {
                        out.push(home + 2);
                    }
                    if self.castle[o + 1] && free(&[home - 1, home - 2, home - 3]) && !self.attacked(home - 1, !w) {
                        out.push(home - 2);
                    }
                }
            }
        }
        out
    }
    fn after(&self, from: usize, to: usize, promo: u8) -> Pos {
        let mut n = self.clone();
        let p = n.b[from];
        let pawn = p.eq_ignore_ascii_case(&b'p');
        n.half = if pawn || n.b[to] != b'.' { 0 } else { n.half + 1 };
        n.b[to] = p;
        n.b[from] = b'.';
        n.ep = None;
        if pawn {
            if self.ep == Some(to) {
                n.b[from / 8 * 8 + to % 8] = b'.';
            }
            if from.abs_diff(to) == 16 {
                n.ep = Some((from + to) / 2);
            }
            if to < 8 || to >= 56 {
                n.b[to] = if self.white { promo.to_ascii_uppercase() } else { promo };
            }
        }
        if p.eq_ignore_ascii_case(&b'k') && from.abs_diff(to) == 2 {
            let (rook, side) = if to > from { (to + 1, to - 1) } else { (to - 2, to + 1) };
            n.b.swap(rook, side);
        }
        for (c, l) in [(60, &[0, 1][..]), (63, &[0]), (56, &[1]), (4, &[2, 3]), (7, &[2]), (0, &[3])] {
            if from == c || to == c {
                l.iter().for_each(|i| n.castle[*i] = false);
            }
        }
        n.white = !self.white;
        n
    }
    fn legal(&self) -> Vec<(usize, usize)> {
        (0..64).flat_map(|f| self.reach(f).into_iter().map(move |t| (f, t))).filter(|(f, t)| !self.after(*f, *t, b'q').check(self.white)).collect()
    }
    fn promotes(&self, from: usize, to: usize) -> bool {
        self.b[from].eq_ignore_ascii_case(&b'p') && (to < 8 || to >= 56)
    }
    fn key(&self) -> String {
        format!("{}{}{:?}{:?}", String::from_utf8_lossy(&self.b), self.white, self.castle, self.ep)
    }
    /// Plus assez de pièces pour un mat : roi seul, ou roi et une pièce légère.
    fn bare(&self) -> bool {
        let rest: Vec<u8> = self.b.iter().map(|p| p.to_ascii_lowercase()).filter(|p| *p != b'.' && *p != b'k').collect();
        rest.is_empty() || (rest.len() == 1 && matches!(rest[0], b'n' | b'b'))
    }
    /// Notation du coup, lettres anglaises (l'application les traduit).
    fn san(&self, from: usize, to: usize, promo: u8, legal: &[(usize, usize)]) -> String {
        let sq = |c: usize| format!("{}{}", (b'a' + (c % 8) as u8) as char, 8 - c / 8);
        let p = self.b[from].to_ascii_uppercase();
        let next = self.after(from, to, promo);
        let takes = self.b[to] != b'.' || (p == b'P' && from % 8 != to % 8);
        let mut s = if p == b'K' && from.abs_diff(to) == 2 {
            if to > from { "O-O".into() } else { "O-O-O".to_string() }
        } else if p == b'P' {
            format!("{}{}{}", if takes { format!("{}x", &sq(from)[..1]) } else { String::new() }, sq(to), if self.promotes(from, to) { format!("={}", promo.to_ascii_uppercase() as char) } else { String::new() })
        } else {
            let twins: Vec<usize> = legal.iter().filter(|(f, t)| *t == to && *f != from && self.b[*f] == self.b[from]).map(|m| m.0).collect();
            let who = if twins.is_empty() {
                String::new()
            } else if twins.iter().all(|t| t % 8 != from % 8) {
                sq(from)[..1].into()
            } else if twins.iter().all(|t| t / 8 != from / 8) {
                sq(from)[1..].into()
            } else {
                sq(from)
            };
            format!("{}{who}{}{}", p as char, if takes { "x" } else { "" }, sq(to))
        };
        if next.check(next.white) {
            s.push(if next.legal().is_empty() { '#' } else { '+' });
        }
        s
    }
}

pub struct Chess {
    seats: Seats,
    pos: Pos,
    /// Place qui joue les blancs.
    white: usize,
    moves: Vec<String>,
    last: Option<(usize, usize)>,
    seen: HashMap<String, u8>,
    minutes: u64,
    /// Temps restant de chaque place à l'instant `at`, en ms.
    left: [u64; 2],
    at: u64,
    draw: Option<usize>,
    /// 0 ou 1 : place gagnante ; 2 : partie nulle.
    over: Option<usize>,
    why: &'static str,
}

impl Chess {
    fn new(by: i64) -> Self {
        let mut c = Chess { seats: Seats::new(by), pos: Pos::start(), white: 0, moves: vec![], last: None, seen: HashMap::new(), minutes: 10, left: [0; 2], at: 0, draw: None, over: None, why: "" };
        c.reset();
        c
    }
    fn reset(&mut self) {
        self.pos = Pos::start();
        self.moves.clear();
        self.last = None;
        self.seen = HashMap::from([(self.pos.key(), 1)]);
        self.left = [self.minutes * 60_000; 2];
        self.at = 0;
        self.draw = None;
        self.over = None;
        self.why = "";
    }
    fn turn(&self) -> usize {
        if self.pos.white { self.white } else { 1 - self.white }
    }
    fn end(&mut self, who: usize, why: &'static str) {
        self.over = Some(who);
        self.why = why;
        if who < 2 {
            self.seats.win(who);
        }
    }
    fn view(&self, uid: i64) -> Value {
        let me = self.seats.of(uid);
        let live = self.over.is_none() && self.seats.full();
        json!({
            "seats": self.seats.view(), "board": String::from_utf8_lossy(&self.pos.b), "white": self.white, "turn": self.turn(),
            "legal": if live && me == Some(self.turn()) { self.pos.legal() } else { vec![] },
            "moves": self.moves, "last": self.last, "minutes": self.minutes, "left": self.left, "at": self.at,
            "check": self.pos.check(self.pos.white), "draw": self.draw, "over": self.over, "why": self.why,
        })
    }
    fn step(&mut self, uid: i64, a: &str, d: &Value, timer: &mut Option<u64>) -> bool {
        let me = self.seats.of(uid);
        let live = self.over.is_none() && self.seats.full();
        match (a, me) {
            ("join", None) => {
                if self.seats.join(uid) {
                    self.reset();
                }
                true
            }
            ("leave", _) => {
                if self.seats.quit(uid, live && !self.moves.is_empty()) {
                    self.reset();
                }
                true
            }
            ("clock", Some(_)) if self.moves.is_empty() && self.over.is_none() => {
                let Some(m) = d["minutes"].as_u64().filter(|m| [0, 3, 5, 10, 15, 30].contains(m)) else { return false };
                self.minutes = m;
                self.reset();
                true
            }
            ("move", Some(i)) if live && self.turn() == i => {
                let (Some(f), Some(t)) = (d["from"].as_u64(), d["to"].as_u64()) else { return false };
                let (f, t) = (f.min(64) as usize, t.min(64) as usize);
                let legal = self.pos.legal();
                if !legal.contains(&(f, t)) {
                    return false;
                }
                let promo = d["promo"].as_str().and_then(|p| p.bytes().next()).filter(|p| b"qrbn".contains(p)).unwrap_or(b'q');
                if self.minutes > 0 {
                    let now = now_ms();
                    // La pendule part au premier coup des blancs.
                    if self.at > 0 {
                        self.left[i] = self.left[i].saturating_sub(now.saturating_sub(self.at));
                        if self.left[i] == 0 {
                            self.end(1 - i, "time");
                            return true;
                        }
                    }
                    self.at = now;
                    *timer = Some(self.left[1 - i] + 100);
                }
                self.moves.push(self.pos.san(f, t, promo, &legal));
                self.pos = self.pos.after(f, t, promo);
                self.last = Some((f, t));
                if self.draw == Some(1 - i) {
                    self.draw = None;
                }
                let n = self.seen.entry(self.pos.key()).or_default();
                *n += 1;
                let third = *n >= 3;
                if self.pos.legal().is_empty() {
                    if self.pos.check(self.pos.white) {
                        self.end(i, "mate");
                    } else {
                        self.end(2, "stalemate");
                    }
                } else if self.pos.bare() {
                    self.end(2, "material");
                } else if third {
                    self.end(2, "repeat");
                } else if self.pos.half >= 100 {
                    self.end(2, "fifty");
                }
                true
            }
            ("resign", Some(i)) if live && !self.moves.is_empty() => {
                self.end(1 - i, "resign");
                true
            }
            ("draw", Some(i)) if live && !self.moves.is_empty() => {
                if self.draw == Some(1 - i) {
                    self.end(2, "agreed");
                } else {
                    self.draw = Some(i);
                }
                true
            }
            ("again", _) => {
                let Some(w) = self.over else { return false };
                self.seats.next(if w < 2 { 1 - w } else { 1 });
                self.white = 1 - self.white;
                self.reset();
                true
            }
            _ => false,
        }
    }
    fn tick(&mut self) -> bool {
        let i = self.turn();
        if self.over.is_some() || self.minutes == 0 || self.at == 0 || now_ms().saturating_sub(self.at) < self.left[i] {
            return false;
        }
        self.left[i] = 0;
        self.end(1 - i, "time");
        true
    }
}

// ------------------------------------------------------------------ Petit bac

pub struct Bac {
    players: Vec<i64>,
    cats: Vec<String>,
    seconds: u64,
    rounds: usize,
    phase: &'static str,
    round: usize,
    letter: char,
    used: Vec<char>,
    deadline: u64,
    /// Première personne à avoir tout rempli.
    first: Option<i64>,
    answers: HashMap<i64, Vec<String>>,
    /// Mots contestés : (auteur, catégorie) → personnes contre.
    against: HashMap<(i64, usize), Vec<i64>>,
    scores: HashMap<i64, u32>,
}

const HURRY_MS: u64 = 10_000;
/// Les dernières lettres tapées ont le temps d'arriver.
const LATE_MS: u64 = 1_200;

impl Bac {
    fn new(by: i64) -> Self {
        Bac {
            players: vec![by],
            cats: ["Prénom", "Animal", "Pays", "Métier", "Film"].map(String::from).to_vec(),
            seconds: 90,
            rounds: 5,
            phase: "lobby",
            round: 0,
            letter: ' ',
            used: vec![],
            deadline: 0,
            first: None,
            answers: HashMap::new(),
            against: HashMap::new(),
            scores: HashMap::new(),
        }
    }
    fn turn(&mut self, timer: &mut Option<u64>) {
        let mut left: Vec<char> = "ABCDEFGHIJLMNOPRSTUV".chars().filter(|c| !self.used.contains(c)).collect();
        if left.is_empty() {
            self.used.clear();
            left = "ABCDEFGHIJLMNOPRSTUV".chars().collect();
        }
        self.letter = *left.choose(&mut rand::thread_rng()).unwrap_or(&'A');
        self.used.push(self.letter);
        self.phase = "play";
        self.first = None;
        self.against.clear();
        self.answers = self.players.iter().map(|p| (*p, vec![String::new(); self.cats.len()])).collect();
        self.deadline = now_ms() + self.seconds * 1000;
        *timer = Some(self.seconds * 1000 + LATE_MS);
    }
    /// 10 points ; 5 si le mot est en double ; 0 s'il est vide, mal commencé ou refusé.
    fn points(&self, uid: i64, i: usize) -> u32 {
        let word = |u: i64| self.answers.get(&u).and_then(|a| a.get(i)).map(|w| super::activity::plain(w)).unwrap_or_default();
        let ok = |u: i64| word(u).starts_with(self.letter.to_ascii_lowercase()) && !self.refused(u, i);
        if !ok(uid) {
            0
        } else if self.answers.keys().any(|o| *o != uid && ok(*o) && word(*o) == word(uid)) {
            5
        } else {
            10
        }
    }
    fn refused(&self, uid: i64, i: usize) -> bool {
        let judges = self.answers.len().saturating_sub(1);
        self.against.get(&(uid, i)).is_some_and(|v| v.len() * 2 > judges)
    }
    fn view(&self, uid: i64) -> Value {
        let open = self.phase == "review";
        let rows: Vec<Value> = if open {
            self.players
                .iter()
                .filter_map(|p| self.answers.get(p).map(|a| (p, a)))
                .map(|(p, a)| {
                    json!({"id": p, "words": a.iter().enumerate().map(|(i, w)| {
                        let v = self.against.get(&(*p, i));
                        json!({"w": w, "p": self.points(*p, i), "no": v.map_or(0, |v| v.len()), "mine": v.is_some_and(|v| v.contains(&uid))})
                    }).collect::<Vec<_>>()})
                })
                .collect()
        } else {
            vec![]
        };
        json!({
            "phase": self.phase, "players": self.players, "cats": self.cats, "seconds": self.seconds, "rounds": self.rounds, "round": self.round + 1,
            "letter": self.letter.to_string().trim(), "deadline": self.deadline, "first": self.first, "scores": self.scores, "rows": rows,
            // Pendant la manche : ses propres mots, et seulement le nombre de cases remplies des autres.
            "mine": self.answers.get(&uid),
            "filled": self.answers.iter().map(|(p, a)| (p.to_string(), json!(a.iter().filter(|w| !w.is_empty()).count()))).collect::<serde_json::Map<_, _>>(),
        })
    }
    /// Ajoute les points de la manche affichée.
    fn count(&mut self) {
        let who: Vec<i64> = self.answers.keys().copied().collect();
        for p in who {
            let n: u32 = (0..self.cats.len()).map(|i| self.points(p, i)).sum();
            *self.scores.entry(p).or_default() += n;
        }
        self.answers.clear();
    }
    fn step(&mut self, uid: i64, a: &str, d: &Value, timer: &mut Option<u64>) -> bool {
        let inside = self.players.contains(&uid);
        let idle = matches!(self.phase, "lobby" | "end");
        match a {
            "join" if !inside && self.players.len() < 12 => {
                self.players.push(uid);
                true
            }
            "leave" if inside => {
                self.players.retain(|p| *p != uid);
                self.answers.remove(&uid);
                if self.players.is_empty() {
                    self.phase = "lobby";
                }
                true
            }
            "setup" if inside && idle => {
                if let Some(l) = d["cats"].as_array() {
                    let l: Vec<String> = l.iter().filter_map(|c| c.as_str()).map(|c| c.chars().filter(|c| !c.is_control()).take(24).collect::<String>().trim().to_string()).filter(|c| !c.is_empty()).collect();
                    if !(2..=8).contains(&l.len()) {
                        return false;
                    }
                    self.cats = l;
                }
                if let Some(s) = d["seconds"].as_u64().filter(|s| [60, 90, 120, 180].contains(s)) {
                    self.seconds = s;
                }
                if let Some(r) = d["rounds"].as_u64().filter(|r| [3, 5, 8].contains(r)) {
                    self.rounds = r as usize;
                }
                true
            }
            "begin" if inside && idle && self.players.len() >= 2 => {
                self.round = 0;
                self.scores.clear();
                self.used.clear();
                self.turn(timer);
                true
            }
            "fill" if self.phase == "play" => {
                let (Some(i), Some(t)) = (d["i"].as_u64(), d["t"].as_str()) else { return false };
                let Some(w) = self.answers.get_mut(&uid).and_then(|l| l.get_mut(i as usize)) else { return false };
                let t: String = t.trim().chars().filter(|c| !c.is_control()).take(40).collect();
                let changed = w.is_empty() != t.is_empty();
                *w = t;
                changed
            }
            "done" if self.phase == "play" && self.first.is_none() && self.answers.get(&uid).is_some_and(|l| l.iter().all(|w| !w.is_empty())) => {
                self.first = Some(uid);
                let soon = now_ms() + HURRY_MS;
                if soon < self.deadline {
                    self.deadline = soon;
                    *timer = Some(HURRY_MS + LATE_MS);
                }
                true
            }
            "contest" if self.phase == "review" && self.answers.contains_key(&uid) => {
                let (Some(who), Some(i)) = (d["who"].as_i64(), d["i"].as_u64()) else { return false };
                let i = i as usize;
                if who == uid || !self.answers.get(&who).is_some_and(|l| l.get(i).is_some_and(|w| !w.is_empty())) {
                    return false;
                }
                let v = self.against.entry((who, i)).or_default();
                match v.iter().position(|x| *x == uid) {
                    Some(n) => drop(v.remove(n)),
                    None => v.push(uid),
                }
                true
            }
            // `round` : deux clics en même temps ne passent qu'une manche.
            "next" if inside && self.phase == "review" && d["round"].as_u64() == Some(self.round as u64 + 1) => {
                self.count();
                self.round += 1;
                if self.round >= self.rounds || self.players.len() < 2 {
                    self.round = self.round.min(self.rounds) - 1;
                    self.phase = "end";
                } else {
                    self.turn(timer);
                }
                true
            }
            _ => false,
        }
    }
    fn tick(&mut self, _timer: &mut Option<u64>) -> bool {
        if self.phase != "play" {
            return false;
        }
        self.phase = "review";
        true
    }
}

// ------------------------------------------------------------------ Loup-garou

struct Player {
    id: i64,
    role: &'static str,
    alive: bool,
}

pub struct Wolf {
    players: Vec<Player>,
    /// Rôles ajoutés aux loups et aux villageois.
    extra: Vec<&'static str>,
    phase: &'static str,
    night: u32,
    deadline: u64,
    votes: HashMap<i64, i64>,
    /// Victime des loups cette nuit.
    prey: Option<i64>,
    poison: Option<i64>,
    potions: [bool; 2],
    /// Découvertes de la voyante : (nuit, personne, rôle).
    known: Vec<(u32, i64, &'static str)>,
    /// Morts annoncées au dernier matin ou au dernier vote.
    fallen: Vec<i64>,
    /// Étape après l'annonce, ou après le tir du chasseur.
    after: &'static str,
    won: Option<&'static str>,
}

const EXTRA: [&str; 4] = ["seer", "witch", "hunter", "girl"];
const NEWS_MS: u64 = 9_000;

impl Wolf {
    fn new(by: i64) -> Self {
        Wolf {
            players: vec![Player { id: by, role: "villager", alive: true }],
            extra: vec!["seer", "witch"],
            phase: "lobby",
            night: 0,
            deadline: 0,
            votes: HashMap::new(),
            prey: None,
            poison: None,
            potions: [true; 2],
            known: vec![],
            fallen: vec![],
            after: "",
            won: None,
        }
    }
    fn idle(&self) -> bool {
        matches!(self.phase, "lobby" | "end")
    }
    fn dark(&self) -> bool {
        matches!(self.phase, "seer" | "wolves" | "witch")
    }
    fn role(&self, uid: i64) -> Option<&Player> {
        self.players.iter().find(|p| p.id == uid)
    }
    fn alive(&self, uid: i64) -> bool {
        self.role(uid).is_some_and(|p| p.alive)
    }
    fn holder(&self, role: &str) -> Option<i64> {
        self.players.iter().find(|p| p.role == role && p.alive).map(|p| p.id)
    }
    fn count(&self, wolves: bool) -> usize {
        self.players.iter().filter(|p| p.alive && (p.role == "wolf") == wolves).count()
    }
    /// La nuit, personne ne parle ; ensuite, les personnes éliminées restent muettes jusqu'à la fin.
    fn silenced(&self, uid: i64) -> bool {
        !self.idle() && self.role(uid).is_some_and(|p| self.dark() || !p.alive)
    }
    fn enter(&mut self, phase: &'static str, ms: u64, timer: &mut Option<u64>) {
        self.phase = phase;
        self.votes.clear();
        self.deadline = now_ms() + ms;
        *timer = Some(ms);
    }
    fn begin(&mut self, timer: &mut Option<u64>) {
        let n = self.players.len();
        let mut deck = vec!["wolf"; (n / 4).max(1)];
        deck.extend(self.extra.iter().copied().take(n - deck.len()));
        deck.resize(n, "villager");
        deck.shuffle(&mut rand::thread_rng());
        for (p, r) in self.players.iter_mut().zip(deck) {
            p.role = r;
            p.alive = true;
        }
        self.night = 0;
        self.potions = [true; 2];
        self.known.clear();
        self.won = None;
        self.dusk(timer);
    }
    fn dusk(&mut self, timer: &mut Option<u64>) {
        self.night += 1;
        self.prey = None;
        self.poison = None;
        self.fallen.clear();
        if self.holder("seer").is_some() {
            self.enter("seer", 30_000, timer);
        } else {
            self.enter("wolves", 45_000, timer);
        }
    }
    /// Personne la plus désignée ; égalité : au hasard pour les loups, personne pour le village.
    fn chosen(&self, toss: bool) -> Option<i64> {
        let mut n: HashMap<i64, usize> = HashMap::new();
        self.votes.values().for_each(|t| *n.entry(*t).or_default() += 1);
        let max = *n.values().max()?;
        let top: Vec<i64> = n.into_iter().filter(|x| x.1 == max).map(|x| x.0).collect();
        if top.len() == 1 || toss { top.choose(&mut rand::thread_rng()).copied() } else { None }
    }
    /// Annonce des morts ; le chasseur éliminé tire avant la suite.
    fn news(&mut self, dead: Vec<i64>, phase: &'static str, after: &'static str, timer: &mut Option<u64>) {
        for p in self.players.iter_mut().filter(|p| dead.contains(&p.id)) {
            p.alive = false;
        }
        self.fallen = dead;
        self.after = after;
        self.enter(phase, NEWS_MS, timer);
    }
    fn winner(&self) -> Option<&'static str> {
        let (w, v) = (self.count(true), self.count(false));
        if w == 0 {
            Some("village")
        } else if w >= v {
            Some("wolves")
        } else {
            None
        }
    }
    fn stop(&mut self, won: &'static str) {
        self.won = Some(won);
        self.phase = "end";
        self.votes.clear();
        self.deadline = 0;
    }
    /// Étape suivante, dès que tout le monde a joué ou que le temps est écoulé.
    fn advance(&mut self, timer: &mut Option<u64>) {
        match self.phase {
            "seer" => self.enter("wolves", 45_000, timer),
            "wolves" => {
                self.prey = self.chosen(true);
                if self.holder("witch").is_some() && self.potions.contains(&true) {
                    self.enter("witch", 30_000, timer);
                } else {
                    self.dawn(timer);
                }
            }
            "witch" => self.dawn(timer),
            "day" => {
                let out: Vec<i64> = self.chosen(false).into_iter().collect();
                self.news(out, "verdict", "night", timer);
            }
            "morning" | "verdict" | "shot" => {
                // Le chasseur n'a pas besoin d'attendre : il tire même si son camp vient de perdre.
                if self.fallen.iter().any(|f| self.role(*f).is_some_and(|p| p.role == "hunter")) {
                    self.enter("hunter", 25_000, timer);
                } else {
                    self.go_on(timer);
                }
            }
            "hunter" => {
                self.fallen.clear();
                self.go_on(timer);
            }
            _ => {}
        }
    }
    fn go_on(&mut self, timer: &mut Option<u64>) {
        if let Some(w) = self.winner() {
            self.stop(w);
        } else if self.after == "day" {
            self.enter("day", 180_000, timer);
        } else {
            self.dusk(timer);
        }
    }
    fn dawn(&mut self, timer: &mut Option<u64>) {
        let mut dead: Vec<i64> = self.prey.into_iter().chain(self.poison).collect();
        dead.dedup();
        self.news(dead, "morning", "day", timer);
    }
    fn view(&self, uid: i64) -> Value {
        let me = self.role(uid);
        let on = !self.idle();
        let wolf = on && me.is_some_and(|p| p.role == "wolf");
        let lives = me.is_some_and(|p| p.alive);
        let is = |r: &str| on && lives && me.is_some_and(|p| p.role == r);
        // Votes : ceux du jour sont publics, ceux de la nuit restent entre loups.
        let votes = match self.phase {
            "day" => json!(self.votes),
            "wolves" if wolf && lives => json!(self.votes),
            _ => json!({}),
        };
        json!({
            "phase": self.phase, "night": self.night, "deadline": self.deadline, "extra": self.extra, "fallen": self.fallen, "won": self.won,
            "me": me.filter(|_| on || self.phase == "end").map(|p| json!({"role": p.role, "alive": p.alive})),
            "silenced": self.silenced(uid),
            "players": self.players.iter().map(|p| {
                // Un rôle n'est montré qu'à soi, entre loups, après une élimination ou à la fin.
                let shown = self.phase == "end" || (on && (!p.alive || p.id == uid || (wolf && p.role == "wolf")));
                json!({"id": p.id, "alive": p.alive, "role": shown.then_some(p.role)})
            }).collect::<Vec<_>>(),
            "votes": votes,
            "known": if on && me.is_some_and(|p| p.role == "seer") { json!(self.known) } else { json!([]) },
            // Petite fille : elle aperçoit les personnes visées, jamais les loups.
            "seen": if self.phase == "wolves" && is("girl") { let mut t: Vec<i64> = self.votes.values().copied().collect(); t.sort(); t.dedup(); json!(t) } else { json!([]) },
            "prey": if self.phase == "witch" && is("witch") { json!(self.prey) } else { Value::Null },
            "potions": if on && me.is_some_and(|p| p.role == "witch") { json!(self.potions) } else { Value::Null },
        })
    }
    fn step(&mut self, uid: i64, a: &str, d: &Value, timer: &mut Option<u64>) -> bool {
        let who = d["who"].as_i64();
        let target = who.filter(|w| self.alive(*w));
        let mine = self.role(uid).map(|p| (p.role, p.alive));
        match a {
            "join" if self.idle() && mine.is_none() && self.players.len() < 16 => {
                self.phase = "lobby";
                self.players.push(Player { id: uid, role: "villager", alive: true });
                true
            }
            "leave" => {
                let Some((role, alive)) = mine else { return false };
                if self.idle() {
                    self.players.retain(|p| p.id != uid);
                    self.phase = "lobby";
                    return true;
                }
                if !alive {
                    return false;
                }
                // Départ en pleine partie : la personne est éliminée, sans tir ni pouvoir.
                self.players.iter_mut().filter(|p| p.id == uid).for_each(|p| p.alive = false);
                self.votes.retain(|v, t| *v != uid && *t != uid);
                self.fallen.retain(|f| *f != uid);
                if self.prey == Some(uid) {
                    self.prey = None;
                }
                if let Some(w) = self.winner() {
                    self.stop(w);
                } else if self.phase == role {
                    self.advance(timer);
                } else {
                    self.hurry(timer);
                }
                true
            }
            "setup" if self.idle() && mine.is_some() => {
                let Some(l) = d["extra"].as_array() else { return false };
                self.extra = EXTRA.into_iter().filter(|e| l.iter().any(|x| x == e)).collect();
                true
            }
            "begin" if self.idle() && mine.is_some() && self.players.len() >= 6 => {
                self.begin(timer);
                true
            }
            "look" if self.phase == "seer" && mine == Some(("seer", true)) => {
                let Some(t) = target.filter(|t| *t != uid) else { return false };
                let role = self.role(t).map_or("villager", |p| p.role);
                self.known.push((self.night, t, role));
                self.advance(timer);
                true
            }
            "vote" if self.phase == "wolves" && mine == Some(("wolf", true)) => {
                let Some(t) = target.filter(|t| self.role(*t).is_some_and(|p| p.role != "wolf")) else { return false };
                self.votes.insert(uid, t);
                self.hurry(timer);
                true
            }
            "vote" if self.phase == "day" && self.alive(uid) => {
                match target {
                    Some(t) if self.votes.get(&uid) != Some(&t) => self.votes.insert(uid, t),
                    Some(_) => self.votes.remove(&uid),
                    None => return false,
                };
                self.hurry(timer);
                true
            }
            "save" if self.phase == "witch" && mine == Some(("witch", true)) && self.potions[0] && self.prey.is_some() => {
                self.potions[0] = false;
                self.prey = None;
                true
            }
            "poison" if self.phase == "witch" && mine == Some(("witch", true)) && self.potions[1] => {
                let Some(t) = target.filter(|t| *t != uid && Some(*t) != self.prey) else { return false };
                self.potions[1] = false;
                self.poison = Some(t);
                self.advance(timer);
                true
            }
            "skip" if self.phase == "witch" && mine == Some(("witch", true)) => {
                self.advance(timer);
                true
            }
            "shoot" if self.phase == "hunter" && mine.is_some_and(|m| m.0 == "hunter") && self.fallen.contains(&uid) => {
                let Some(t) = target else { return false };
                let after = self.after;
                self.news(vec![t], "shot", after, timer);
                true
            }
            _ => false,
        }
    }
    /// Tout le monde a voté : inutile d'attendre la fin du temps.
    fn hurry(&mut self, timer: &mut Option<u64>) {
        let need = match self.phase {
            "wolves" => {
                let mut t: Vec<i64> = self.votes.values().copied().collect();
                t.dedup();
                if t.len() > 1 {
                    return; // les loups ne sont pas encore d'accord
                }
                self.count(true)
            }
            "day" => self.players.iter().filter(|p| p.alive).count(),
            _ => return,
        };
        if self.votes.len() >= need {
            self.advance(timer);
        }
    }
    fn tick(&mut self, timer: &mut Option<u64>) -> bool {
        if self.idle() {
            return false;
        }
        self.advance(timer);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn perft(p: &Pos, n: u32) -> u64 {
        if n == 0 {
            return 1;
        }
        p.legal()
            .into_iter()
            .map(|(f, t)| if p.promotes(f, t) { b"qrbn".iter().map(|k| perft(&p.after(f, t, *k), n - 1)).sum() } else { perft(&p.after(f, t, b'q'), n - 1) })
            .sum()
    }
    fn fen(s: &str) -> Pos {
        let mut p = s.split(' ');
        let mut b = vec![];
        for c in p.next().unwrap().bytes().filter(|c| *c != b'/') {
            if c.is_ascii_digit() { b.extend(vec![b'.'; (c - b'0') as usize]) } else { b.push(c) }
        }
        let white = p.next() == Some("w");
        let c = p.next().unwrap();
        Pos { b: b.try_into().unwrap(), white, castle: ['K', 'Q', 'k', 'q'].map(|k| c.contains(k)), ep: None, half: 0 }
    }

    /// Nombres de positions connus : ils ne tombent juste que si toutes les règles sont exactes.
    #[test]
    fn echecs_nombre_de_coups() {
        assert_eq!(perft(&Pos::start(), 3), 8902);
        assert_eq!(perft(&fen("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq"), 2), 2039);
        assert_eq!(perft(&fen("8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w -"), 3), 2812);
        assert_eq!(perft(&fen("r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq"), 2), 264);
        assert_eq!(perft(&fen("rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ"), 2), 1486);
    }

    #[test]
    fn echecs_mat_et_tours() {
        let mut g = Chess::new(1);
        g.step(2, "join", &Value::Null, &mut None);
        let c = |s: &str| (s.as_bytes()[0] - b'a') as usize + (b'8' - s.as_bytes()[1]) as usize * 8;
        let mut go = |u: i64, f: &str, t: &str| g.step(u, "move", &json!({"from": c(f), "to": c(t)}), &mut None);
        assert!(!go(2, "e7", "e5"), "les blancs commencent");
        assert!(go(1, "f2", "f3") && go(2, "e7", "e5") && go(1, "g2", "g4"));
        assert!(!go(2, "e5", "e3"), "coup interdit");
        assert!(go(2, "d8", "h4"));
        assert_eq!((g.over, g.why, g.moves.last().map(String::as_str)), (Some(1), "mate", Some("Qh4#")));
        assert!(!g.step(1, "move", &json!({"from": 52, "to": 44}), &mut None));
    }

    #[test]
    fn bataille_secrets_et_fin() {
        let mut g = Battle { seats: Seats::new(1), fleets: [vec![], vec![]], shots: [vec![], vec![]], turn: 0, over: None, gave_up: false };
        g.step(2, "join", &Value::Null);
        assert!(fleet(&json!([[0, false], [0, true], [20, false], [30, false], [40, false]])).is_none(), "bateaux croisés");
        assert!(fleet(&json!([[6, false], [10, false], [20, false], [30, false], [40, false]])).is_none(), "hors de la grille");
        let ships = json!({"ships": [[0, false], [10, false], [20, false], [30, false], [40, false]]});
        assert!(g.step(1, "place", &ships) && g.step(2, "place", &ships));
        assert!(!g.step(1, "place", &ships), "flotte déjà placée");
        assert!(g.view(1)["boards"][1]["ships"].is_null() && g.view(3)["boards"][0]["ships"].is_null());
        g.turn = 0;
        assert!(!g.step(2, "shoot", &json!({"c": 1})), "pas son tour");
        let cells: Vec<usize> = g.fleets[1].iter().flatten().copied().collect();
        for c in cells {
            g.turn = 0;
            assert!(g.step(1, "shoot", &json!({ "c": c })));
            assert!(!g.step(1, "shoot", &json!({ "c": c })));
        }
        assert_eq!(g.over, Some(0));
        assert!(!g.view(1)["boards"][1]["ships"].is_null());
    }

    #[test]
    fn petit_bac_points() {
        let mut g = Bac::new(1);
        for u in [2, 3] {
            g.step(u, "join", &Value::Null, &mut None);
        }
        g.step(1, "setup", &json!({"cats": ["Prénom", "Pays"]}), &mut None);
        assert!(g.step(1, "begin", &Value::Null, &mut None));
        g.letter = 'E';
        for (u, i, t) in [(1, 0, "Élise"), (1, 1, "Espagne"), (2, 0, "Emma"), (2, 1, "espagne "), (3, 0, "Marc")] {
            g.step(u, "fill", &json!({"i": i, "t": t}), &mut None);
        }
        assert!(!g.view(2).to_string().contains("Élise"), "les mots des autres restent cachés");
        assert!(!g.step(3, "done", &Value::Null, &mut None), "il reste une case vide");
        g.tick(&mut None);
        assert_eq!([g.points(1, 0), g.points(1, 1), g.points(3, 0), g.points(3, 1)], [10, 5, 0, 0]);
        g.step(2, "contest", &json!({"who": 1, "i": 0}), &mut None);
        assert_eq!(g.points(1, 0), 10, "une voix sur deux ne suffit pas");
        g.step(3, "contest", &json!({"who": 1, "i": 0}), &mut None);
        assert_eq!(g.points(1, 0), 0);
        assert!(!g.step(1, "contest", &json!({"who": 1, "i": 1}), &mut None));
        assert!(g.step(1, "next", &json!({"round": 1}), &mut None) && !g.step(2, "next", &json!({"round": 1}), &mut None));
        assert_eq!(g.scores[&2], 15);
    }

    #[test]
    fn loup_garou_partie() {
        let mut g = Wolf::new(1);
        for u in 2..=8 {
            g.step(u, "join", &Value::Null, &mut None);
        }
        g.step(1, "setup", &json!({"extra": ["seer", "witch", "hunter", "girl", "roi"]}), &mut None);
        assert!(g.step(1, "begin", &Value::Null, &mut None));
        assert_eq!(g.count(true), 2);
        for (p, r) in g.players.iter_mut().zip(["wolf", "wolf", "seer", "witch", "hunter", "girl", "villager", "villager"]) {
            p.role = r;
        }
        // Une villageoise ne reçoit aucun rôle, sauf le sien.
        let v = g.view(7);
        assert_eq!(v["players"].as_array().unwrap().iter().filter(|p| !p["role"].is_null()).count(), 1);
        assert_eq!(g.view(1)["players"].as_array().unwrap().iter().filter(|p| !p["role"].is_null()).count(), 2);
        assert!(g.silenced(1) && g.silenced(7) && !g.silenced(99));
        assert!(!g.step(7, "look", &json!({"who": 1}), &mut None));
        assert!(g.step(3, "look", &json!({"who": 1}), &mut None));
        assert_eq!(g.view(3)["known"][0][2], "wolf");
        assert!(g.view(7)["known"].as_array().unwrap().is_empty());
        assert!(!g.step(1, "vote", &json!({"who": 2}), &mut None), "pas un autre loup");
        g.step(1, "vote", &json!({"who": 5}), &mut None);
        assert!(g.view(7)["votes"].as_object().unwrap().is_empty() && g.view(6)["seen"][0] == 5);
        g.step(2, "vote", &json!({"who": 5}), &mut None);
        assert_eq!((g.phase, g.view(4)["prey"].as_i64(), g.view(1)["prey"].is_null()), ("witch", Some(5), true));
        g.step(4, "skip", &Value::Null, &mut None);
        assert_eq!((g.phase, g.alive(5)), ("morning", false));
        g.tick(&mut None);
        assert_eq!(g.phase, "hunter");
        assert!(!g.step(6, "shoot", &json!({"who": 1}), &mut None));
        assert!(g.step(5, "shoot", &json!({"who": 1}), &mut None));
        g.tick(&mut None);
        assert_eq!(g.phase, "day");
        assert!(g.silenced(5) && !g.silenced(6));
        for u in [3, 4, 6, 7, 8] {
            g.step(u, "vote", &json!({"who": 2}), &mut None);
        }
        g.step(2, "vote", &json!({"who": 3}), &mut None);
        assert_eq!((g.phase, g.alive(2)), ("verdict", false));
        g.tick(&mut None);
        assert_eq!((g.phase, g.won), ("end", Some("village")));
        assert_eq!(Game::Wolf(g).finished().len(), 8);
    }

    #[test]
    fn loup_garou_departs() {
        let mut g = Wolf::new(1);
        for u in 2..=6 {
            g.step(u, "join", &Value::Null, &mut None);
        }
        g.step(1, "begin", &Value::Null, &mut None);
        for (p, r) in g.players.iter_mut().zip(["wolf", "seer", "witch", "villager", "villager", "villager"]) {
            p.role = r;
        }
        g.step(2, "leave", &Value::Null, &mut None);
        assert_eq!(g.phase, "wolves", "la voyante partie n'est pas attendue");
        g.step(1, "leave", &Value::Null, &mut None);
        assert_eq!(g.won, Some("village"));
    }
}
