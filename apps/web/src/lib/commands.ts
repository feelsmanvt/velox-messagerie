// Commandes « / » utilisables partout (serveurs, messages privés, groupes).
// Actions (/calin, /hug…) : le message stocke [[action:code:cible:gif]] ; la phrase est rendue
// dans la langue de chaque lecteur, avec un GIF anime choisi au hasard à l'envoi.
import { api } from './api';
import { currentLang, f, t as tr } from './i18n';
import { displayName, getUser, useStore } from './store';
import { settings } from './settings';
import { gifIdFromUrl, type Gif } from './gifs';

type Action = { code: string; names: string[]; search: string; target: boolean; text: Record<string, string> };

// {a} = auteur, {b} = cible
export const ACTIONS: Action[] = [
  { code: 'hug', names: ['calin', 'câlin', 'hug', 'abrazo', 'hagu'], search: 'anime hug', target: true,
    text: { fr: '{a} a fait un câlin à {b}', en: '{a} hugged {b}', ja: '{a}が{b}をハグした', es: '{a} abrazó a {b}', de: '{a} umarmt {b}', pt: '{a} abraçou {b}' } },
  { code: 'kiss', names: ['bisou', 'kiss', 'beso', 'kisu'], search: 'anime kiss cheek', target: true,
    text: { fr: '{a} a fait un bisou à {b}', en: '{a} kissed {b}', ja: '{a}が{b}にキスした', es: '{a} besó a {b}', de: '{a} küsst {b}', pt: '{a} beijou {b}' } },
  { code: 'pat', names: ['caresse', 'pat', 'headpat', 'nade', 'caricia'], search: 'anime head pat', target: true,
    text: { fr: '{a} a caressé la tête de {b}', en: '{a} patted {b}', ja: '{a}が{b}の頭をなでた', es: '{a} acarició la cabeza de {b}', de: '{a} streichelt {b} den Kopf', pt: '{a} fez cafuné em {b}' } },
  { code: 'slap', names: ['gifle', 'slap', 'bofetada', 'binta'], search: 'anime slap', target: true,
    text: { fr: '{a} a giflé {b}', en: '{a} slapped {b}', ja: '{a}が{b}をビンタした', es: '{a} abofeteó a {b}', de: '{a} ohrfeigt {b}', pt: '{a} deu um tapa em {b}' } },
  { code: 'poke', names: ['poke', 'pique', 'tsutsuku', 'toque'], search: 'anime poke', target: true,
    text: { fr: '{a} a embêté {b}', en: '{a} poked {b}', ja: '{a}が{b}をつついた', es: '{a} le dio un toque a {b}', de: '{a} stupst {b} an', pt: '{a} cutucou {b}' } },
  { code: 'highfive', names: ['tape5', 'highfive', 'chocalas', 'haitatchi'], search: 'anime high five', target: true,
    text: { fr: '{a} a tapé dans la main de {b}', en: '{a} high-fived {b}', ja: '{a}が{b}とハイタッチした', es: '{a} chocó los cinco con {b}', de: '{a} klatscht {b} ab', pt: '{a} bateu na mão de {b}' } },
  { code: 'cuddle', names: ['blottir', 'cuddle', 'acurrucar'], search: 'anime snuggle', target: true,
    text: { fr: '{a} se blottit contre {b}', en: '{a} cuddled {b}', ja: '{a}が{b}に寄り添った', es: '{a} se acurrucó con {b}', de: '{a} kuschelt sich an {b}', pt: '{a} se aconchegou em {b}' } },
  { code: 'bite', names: ['mord', 'bite', 'morder', 'kamu'], search: 'anime bite', target: true,
    text: { fr: '{a} a mordu {b}', en: '{a} bit {b}', ja: '{a}が{b}をかんだ', es: '{a} mordió a {b}', de: '{a} beißt {b}', pt: '{a} mordeu {b}' } },
  { code: 'wave', names: ['coucou', 'wave', 'saludo', 'tewofuru'], search: 'anime wave hello', target: false,
    text: { fr: '{a} fait coucou', en: '{a} waves', ja: '{a}が手を振っている', es: '{a} saluda', de: '{a} winkt', pt: '{a} acena' } },
  { code: 'cry', names: ['pleure', 'cry', 'llorar', 'naku'], search: 'anime cry', target: false,
    text: { fr: '{a} pleure', en: '{a} is crying', ja: '{a}が泣いている', es: '{a} está llorando', de: '{a} weint', pt: '{a} está chorando' } },
  { code: 'dance', names: ['danse', 'dance', 'bailar', 'odoru'], search: 'anime dance', target: false,
    text: { fr: '{a} danse', en: '{a} is dancing', ja: '{a}が踊っている', es: '{a} está bailando', de: '{a} tanzt', pt: '{a} está dançando' } },
  { code: 'happy', names: ['content', 'happy', 'feliz', 'ureshii'], search: 'anime happy', target: false,
    text: { fr: '{a} est tout content', en: '{a} is happy', ja: '{a}はうれしそう', es: '{a} está feliz', de: '{a} freut sich', pt: '{a} está feliz' } },
];

const DESC: Record<string, Record<string, string>> = {
  roll: { fr: 'Lancer un dé (/roll 20)', en: 'Roll a die (/roll 20)', ja: 'サイコロを振る（/roll 20）', es: 'Tirar un dado (/roll 20)', de: 'Einen Würfel werfen (/roll 20)', pt: 'Rolar um dado (/roll 20)' },
  flip: { fr: 'Pile ou face', en: 'Flip a coin', ja: 'コイントス', es: 'Cara o cruz', de: 'Kopf oder Zahl', pt: 'Cara ou coroa' },
};

// Commandes des bots de serveur (traitées par Chat : elles ouvrent une fenêtre ou appellent l'API).
const SERVER_DESC: Record<string, Record<string, string>> = {
  rank: { fr: 'Votre niveau sur ce serveur', en: 'Your level on this server', ja: 'このサーバーでのレベル', es: 'Tu nivel en este servidor', de: 'Ihr Level auf diesem Server', pt: 'Seu nível neste servidor' },
  top: { fr: 'Classement des niveaux', en: 'Level leaderboard', ja: 'レベルランキング', es: 'Clasificación de niveles', de: 'Level-Rangliste', pt: 'Classificação de níveis' },
  ticket: { fr: 'Ouvrir un ticket avec la modération', en: 'Open a ticket with the moderators', ja: 'モデレーターにチケットを開く', es: 'Abrir un ticket con la moderación', de: 'Ein Ticket bei der Moderation öffnen', pt: 'Abrir um ticket com a moderação' },
  importdiscord: { fr: 'Importer un serveur Discord : /importdiscord ID', en: 'Import a Discord server: /importdiscord ID', ja: 'Discordサーバーをインポート：/importdiscord ID', es: 'Importar un servidor de Discord: /importdiscord ID', de: 'Einen Discord-Server importieren: /importdiscord ID', pt: 'Importar um servidor do Discord: /importdiscord ID' },
  giveaway: { fr: 'Lancer un giveaway', en: 'Start a giveaway', ja: 'ギブアウェイを開始', es: 'Iniciar un sorteo', de: 'Ein Gewinnspiel starten', pt: 'Iniciar um sorteio' },
  ban: { fr: 'Bannir : /ban @pseudo [raison]', en: 'Ban: /ban @user [reason]', ja: 'BAN：/ban @ユーザー [理由]', es: 'Banear: /ban @usuario [motivo]', de: 'Sperren: /ban @Benutzer [Grund]', pt: 'Banir: /ban @usuário [motivo]' },
  unban: { fr: 'Débannir : /unban @pseudo', en: 'Unban: /unban @user', ja: 'BAN解除：/unban @ユーザー', es: 'Desbanear: /unban @usuario', de: 'Entsperren: /unban @Benutzer', pt: 'Desbanir: /unban @usuário' },
  kick: { fr: 'Expulser : /kick @pseudo [raison]', en: 'Kick: /kick @user [reason]', ja: 'キック：/kick @ユーザー [理由]', es: 'Expulsar: /kick @usuario [motivo]', de: 'Entfernen: /kick @Benutzer [Grund]', pt: 'Expulsar: /kick @usuário [motivo]' },
  warn: { fr: 'Avertir : /warn @pseudo raison (dossier de modération)', en: 'Warn: /warn @user reason', ja: '警告：/warn @ユーザー 理由', es: 'Advertir: /warn @usuario motivo', de: 'Verwarnen: /warn @Benutzer Grund', pt: 'Advertir: /warn @usuário motivo' },
  timeout: { fr: 'Exclure temporairement : /timeout @pseudo 10m [raison]', en: 'Timeout: /timeout @user 10m [reason]', ja: 'タイムアウト：/timeout @ユーザー 10m [理由]', es: 'Aislar: /timeout @usuario 10m [motivo]', de: 'Vorübergehend ausschließen: /timeout @Benutzer 10m [Grund]', pt: 'Suspender temporariamente: /timeout @usuário 10m [motivo]' },
  untimeout: { fr: "Lever l'exclusion : /untimeout @pseudo", en: 'Remove timeout: /untimeout @user', ja: 'タイムアウト解除：/untimeout @ユーザー', es: 'Quitar aislamiento: /untimeout @usuario', de: 'Ausschluss aufheben: /untimeout @Benutzer', pt: 'Retirar a suspensão: /untimeout @usuário' },
  rankup: { fr: "Monter d'un grade : /rankup @pseudo [1j] [raison]", en: 'Promote one rank: /rankup @user [1d] [reason]', ja: '1段階昇格：/rankup @ユーザー [1d] [理由]', es: 'Subir un rango: /rankup @usuario [1d] [motivo]', de: 'Um einen Rang befördern: /rankup @Benutzer [1d] [Grund]', pt: 'Subir uma patente: /rankup @usuário [1d] [motivo]' },
  derank: { fr: "Descendre d'un grade : /derank @pseudo [1j] [raison]", en: 'Demote one rank: /derank @user [1d] [reason]', ja: '1段階降格：/derank @ユーザー [1d] [理由]', es: 'Bajar un rango: /derank @usuario [1d] [motivo]', de: 'Um einen Rang herabstufen: /derank @Benutzer [1d] [Grund]', pt: 'Baixar uma patente: /derank @usuário [1d] [motivo]' },
  purge: { fr: 'Supprimer les derniers messages : /purge 20 [@pseudo]', en: 'Delete recent messages: /purge 20 [@user]', ja: '最近のメッセージを削除：/purge 20 [@ユーザー]', es: 'Borrar mensajes recientes: /purge 20 [@usuario]', de: 'Letzte Nachrichten löschen: /purge 20 [@Benutzer]', pt: 'Excluir mensagens recentes: /purge 20 [@usuário]' },
};
export const MOD_COMMANDS = ['ban', 'unban', 'kick', 'timeout', 'untimeout', 'purge', 'rankup', 'derank', 'warn'];

// Unités de durée dans les langues de l'app : « 1j » (fr) ou « 1d » (en/es), « 1日 » (ja)…
const DURATION_UNITS: [RegExp, number][] = [
  [/^(s|sec|secs|seconde|secondes|second|seconds|segundo|segundos|sekunde|sekunden|sek|秒)$/, 1],
  [/^(m|mn|min|mins|minute|minutes|minuto|minutos|minuten|分)$/, 60],
  [/^(h|hr|hrs|heure|heures|hour|hours|hora|horas|std|stunde|stunden|時間)$/, 3600],
  [/^(j|jr|jour|jours|d|day|days|dia|dias|día|días|t|tag|tage|日)$/, 86400],
  [/^(w|sem|semaine|semaines|week|weeks|semana|semanas|woche|wochen|週|週間)$/, 604800],
  [/^(mois|month|months|mes|meses|mês|monat|monate|ヶ月|か月)$/, 2592000],
];

/** « 10m », « 2h », « 1j » / « 1d », « 30s », « 1sem » / « 1w », « 3日 » → secondes (sans unité : minutes). */
export function parseDuration(s: string): number | null {
  const m = /^(\d+)\s*([^\d\s]*)$/i.exec(s.trim());
  if (!m) return null;
  const n = Number(m[1]);
  const u = (m[2] || 'm').toLowerCase();
  const unit = DURATION_UNITS.find(([re]) => re.test(u));
  return unit ? n * unit[1] : null;
}
export const SERVER_COMMANDS = Object.keys(SERVER_DESC);

/** Liste pour l'autocomplétion : nom affiché dans la langue de l'app + description. */
export function commandList(q: string, inServer = false): { name: string; desc: string }[] {
  const lang = currentLang();
  const idx = { fr: 0, en: 1, es: 2, ja: 3, de: 1, pt: 1 }[lang] ?? 0;
  const out: { name: string; desc: string }[] = [];
  for (const a of ACTIONS) {
    const name = a.names[Math.min(idx, a.names.length - 1)].normalize('NFD').replace(/[̀-ͯ]/g, '');
    const all = a.names.map((n) => n.normalize('NFD').replace(/[̀-ͯ]/g, ''));
    if (q && !all.some((n) => n.startsWith(q))) continue;
    const t = (a.text[lang] ?? a.text.fr).replace('{a}', '…').replace('{b}', a.target ? '@…' : '');
    out.push({ name: name + (a.target ? ' @' : ''), desc: t });
  }
  for (const [n, d] of Object.entries(DESC)) if (!q || n.startsWith(q)) out.push({ name: n, desc: d[lang] ?? d.fr });
  if (inServer) for (const [n, d] of Object.entries(SERVER_DESC)) if (!q || n.startsWith(q)) out.push({ name: n, desc: d[lang] ?? d.fr });
  return out.slice(0, 12);
}

/**
 * Transforme une commande en contenu de message. Renvoie null si le texte n'est pas une commande connue.
 * `resolveUser` convertit « @pseudo » ou « <@id> » en identifiant.
 */
export async function runCommand(text: string, resolveUser: (s: string) => number | null): Promise<string | null> {
  const m = /^\/(\S+)\s*(.*)$/s.exec(text.trim());
  if (!m) return null;
  const name = m[1].toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const arg = m[2].trim();
  if (name === 'roll') {
    const faces = Math.min(1000, Math.max(2, parseInt(arg, 10) || 6));
    return `[[roll:${faces}:${1 + Math.floor(Math.random() * faces)}]]`;
  }
  if (name === 'flip') return `[[flip:${Math.random() < 0.5 ? 'heads' : 'tails'}]]`;
  const a = ACTIONS.find((x) => x.names.some((n) => n.normalize('NFD').replace(/[̀-ͯ]/g, '') === name));
  if (!a) return null;
  let target = 0;
  if (a.target) {
    const t = resolveUser(arg.split(/\s+/)[0] ?? '');
    if (!t) throw new Error(f('Mentionnez quelqu\'un : /{0} @pseudo', m[1]));
    target = t;
  }
  return actionContent(a.code, target);
}

// Mot-clé qui, dans le titre d'un GIF, trahit une action précise.
const GIF_WORD: Record<string, string> = { kiss: 'kiss|smooch|bisou', slap: 'slap', bite: 'bite', poke: 'poke', highfive: 'high ?five', cry: 'cry|crying|sad', dance: 'danc', wave: 'wave|bye' };

/** Contenu d'une action avec un GIF tiré au hasard (aussi utilisé par le bouton « Rendre »). */
export async function actionContent(code: string, target: number): Promise<string> {
  const a = ACTIONS.find((x) => x.code === code);
  let gif = '';
  try {
    const all = await api<Gif[]>(`/gifs/search?q=${encodeURIComponent(a?.search ?? 'anime')}`);
    // On écarte les GIF qui montrent une autre action (ex. un bisou pour « se blottir ») ou hors sujet.
    const others = Object.entries(GIF_WORD).filter(([c]) => c !== code).map(([, w]) => w).join('|');
    const avoid = new RegExp(`\\b(${others}|punch|kill|blood|gun|sexy|nsfw|vtuber)`, 'i');
    const ok = all.slice(0, 25).filter((g) => !avoid.test(g.title ?? ''));
    const list = ok.length ? ok : all;
    if (list.length) gif = list[Math.floor(Math.random() * Math.min(list.length, 20))].url;
  } catch {
    /* pas de GIF : la phrase seule */
  }
  return `[[action:${code}:${target}:${gif}]]`;
}

// Bouton proposé à la personne visée pour rendre l'action à son auteur.
const GIVE_BACK: Record<string, Record<string, string>> = {
  hug: { fr: 'Rendre le câlin', en: 'Hug back', ja: 'ハグを返す', es: 'Devolver el abrazo', de: 'Zurück umarmen', pt: 'Retribuir o abraço' },
  kiss: { fr: 'Rendre le bisou', en: 'Kiss back', ja: 'キスを返す', es: 'Devolver el beso', de: 'Zurück küssen', pt: 'Retribuir o beijo' },
  pat: { fr: 'Rendre la caresse', en: 'Pat back', ja: 'なで返す', es: 'Devolver la caricia', de: 'Zurück streicheln', pt: 'Retribuir o cafuné' },
  slap: { fr: 'Rendre la gifle', en: 'Slap back', ja: 'ビンタを返す', es: 'Devolver la bofetada', de: 'Zurück ohrfeigen', pt: 'Devolver o tapa' },
  poke: { fr: 'Embêter en retour', en: 'Poke back', ja: 'つつき返す', es: 'Devolver el toque', de: 'Zurück stupsen', pt: 'Cutucar de volta' },
  highfive: { fr: 'Taper en retour', en: 'High-five back', ja: 'ハイタッチを返す', es: 'Chocar los cinco', de: 'Zurück abklatschen', pt: 'Bater na mão também' },
  cuddle: { fr: 'Se blottir en retour', en: 'Cuddle back', ja: '寄り添い返す', es: 'Acurrucarse también', de: 'Mitkuscheln', pt: 'Aconchegar-se também' },
  bite: { fr: 'Mordre en retour', en: 'Bite back', ja: 'かみ返す', es: 'Morder también', de: 'Zurück beißen', pt: 'Morder de volta' },
};

// Actions sans cible : tout le monde (sauf l'auteur) peut répondre. `send` = action envoyée,
// `toAuthor` = elle vise l'auteur du message (ex. consoler quelqu'un qui pleure).
const REPLY: Record<string, { send: string; toAuthor: boolean; label: Record<string, string> }> = {
  wave: { send: 'wave', toAuthor: false, label: { fr: 'Coucou en retour', en: 'Wave back', ja: '手を振り返す', es: 'Saludar también', de: 'Zurück winken', pt: 'Acenar de volta' } },
  cry: { send: 'pat', toAuthor: true, label: { fr: 'Consoler', en: 'Comfort', ja: 'なぐさめる', es: 'Consolar', de: 'Trösten', pt: 'Consolar' } },
  dance: { send: 'dance', toAuthor: false, label: { fr: 'Danser aussi', en: 'Dance too', ja: '一緒に踊る', es: 'Bailar también', de: 'Mittanzen', pt: 'Dançar também' } },
  happy: { send: 'happy', toAuthor: false, label: { fr: 'Être content aussi', en: 'Be happy too', ja: '一緒に喜ぶ', es: 'Alegrarse también', de: 'Sich mitfreuen', pt: 'Ficar feliz também' } },
};

const STAR = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/></svg>';
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Rendu HTML d'un message de commande, dans la langue du lecteur. Null si ce n'en est pas un. */
/** `noReturn` : pas de bouton « Rendre » (message lui-même une réponse, ou déjà rendu). */
export function renderCommand(content: string, authorId: number, noReturn = false): string | null {
  const lang = currentLang();
  const name = (id: number) => {
    const u = getUser(id);
    return `<span class="mention" data-user="${id}">${esc(u ? displayName(u) : tr('utilisateur'))}</span>`;
  };
  let m = /^\[\[action:(\w+):(\d+):(https:\/\/[^\s\]"<>]*)?\]\]$/.exec(content.trim());
  if (m) {
    const a = ACTIONS.find((x) => x.code === m![1]);
    if (!a) return null;
    const phrase = esc(a.text[lang] ?? a.text.fr).replace('{a}', name(authorId)).replace('{b}', name(Number(m[2])));
    const okGif = !!m[3] && /^https:\/\/(media\d*\.giphy\.com|media\.tenor\.com|static\.klipy\.com|i\.giphy\.com)\//.test(m[3]);
    // Étoile pour mettre le GIF de l'action en favori (gérée par le clic du message).
    const fav = okGif && (settings().favoriteGifs ?? []).some((f) => f.id === gifIdFromUrl(m![3]));
    const gif = okGif
      ? `<span class="sent-gif action-gif-wrap"><img class="action-gif" src="${esc(m[3])}" alt="" loading="lazy"><button type="button" class="gif-fav${fav ? ' on' : ''}" data-favgif="${esc(m[3])}" title="${fav ? 'Retirer des favoris' : 'Ajouter aux favoris'}">${STAR}</button></span>`
      : '';
    const me = useStore.getState().me?.id;
    const back = GIVE_BACK[a.code];
    const reply = REPLY[a.code];
    let btn = '';
    if (noReturn) btn = '';
    else if (back && me && me === Number(m[2]) && me !== authorId)
      btn = `<button type="button" class="action-return" data-return="${a.code}:${authorId}">${esc(back[lang] ?? back.fr)}</button>`;
    else if (reply && me && me !== authorId)
      btn = `<button type="button" class="action-return" data-return="${reply.send}:${reply.toAuthor ? authorId : 0}">${esc(reply.label[lang] ?? reply.label.fr)}</button>`;
    return `<div class="action-msg"><div class="action-text">${phrase}</div>${gif}${btn}</div>`;
  }
  m = /^\[\[roll:(\d+):(\d+)\]\]$/.exec(content.trim());
  if (m) {
    const t = { fr: 'a lancé un dé à {f} faces : {r}', en: 'rolled a {f}-sided die: {r}', ja: 'が{f}面ダイスを振った：{r}', es: 'tiró un dado de {f} caras: {r}', de: 'hat einen Würfel mit {f} Seiten geworfen: {r}', pt: 'rolou um dado de {f} lados: {r}' }[lang] ?? '';
    return `<div class="action-msg"><div class="action-text">${name(authorId)} ${esc(t).replace('{f}', m[1]).replace('{r}', `<b class="roll-result">${m[2]}</b>`)}</div></div>`;
  }
  m = /^\[\[flip:(heads|tails)\]\]$/.exec(content.trim());
  if (m) {
    const side = { fr: { heads: 'pile', tails: 'face' }, en: { heads: 'heads', tails: 'tails' }, ja: { heads: '表', tails: '裏' }, es: { heads: 'cara', tails: 'cruz' }, de: { heads: 'Kopf', tails: 'Zahl' }, pt: { heads: 'cara', tails: 'coroa' } }[lang] ?? { heads: 'pile', tails: 'face' };
    const t = { fr: 'a lancé une pièce :', en: 'flipped a coin:', ja: 'がコインを投げた：', es: 'lanzó una moneda:', de: 'hat eine Münze geworfen:', pt: 'jogou uma moeda:' }[lang] ?? '';
    return `<div class="action-msg"><div class="action-text">${name(authorId)} ${esc(t)} <b class="roll-result">${(side as any)[m[1]]}</b></div></div>`;
  }
  return null;
}
