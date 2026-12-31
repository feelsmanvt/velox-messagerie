import { Fragment, useEffect, useRef, useState } from 'react';
import { Ic } from './Icon';
import { hue } from './ui';
import { api, mediaUrl, uploadFile } from '../lib/api';
import { uiConfirm } from '../lib/dialog';
import { openModal, toast, useStore } from '../lib/store';
import { settings, updateSettings, useSettings } from '../lib/settings';
import { GIF_SOURCES, loadPrivateGifs, toggleFavGif, togglePrivateGif, usePrivateGifs, type Gif, type PrivateGif } from '../lib/gifs';
import { decryptFileUrl } from '../lib/crypto';
import { loc } from '../lib/i18n';

const CATEGORIES: [string, string][] = [
  ['😀', '😀😃😄😁😆😅🤣😂🙂🙃😉😊😇🥰😍🤩😘😗😚😙😋😛😜🤪😝🤑🤗🤭🤫🤔🤐🤨😐😑😶😏😒🙄😬🤥😌😔😪🤤😴😷🤒🤕🤢🤮🥵🥶🥴😵🤯🤠🥳😎🤓🧐😕😟🙁😮😯😲😳🥺😦😧😨😰😥😢😭😱😖😣😞😓😩😫🥱😤😡😠🤬😈👿💀☠️💩🤡👹👺👻👽👾🤖'],
  ['👍', '👋🤚🖐️✋🖖👌🤌🤏✌️🤞🤟🤘🤙👈👉👆🖕👇☝️👍👎✊👊🤛🤜👏🙌👐🤲🤝🙏✍️💅🤳💪🦾🧠🫀👀👁️👅👄💋'],
  ['❤️', '❤️🧡💛💚💙💜🖤🤍🤎💔❣️💕💞💓💗💖💘💝💟☮️✝️☯️🕉️☸️✡️🔯♈♉♊♋♌♍♎♏♐♑♒♓⚛️🆗🆒🆕🆙✅❌⭕🛑⛔📛🚫💯💢♨️❗❓‼️⁉️⚠️🔱⚜️🔰♻️✳️❇️✴️🔴🟠🟡🟢🔵🟣⚫⚪'],
  ['🐶', '🐶🐱🐭🐹🐰🦊🐻🐼🐨🐯🦁🐮🐷🐸🐵🙈🙉🙊🐔🐧🐦🐤🦆🦅🦉🦇🐺🐗🐴🦄🐝🐛🦋🐌🐞🐜🦟🐢🐍🦎🦖🦕🐙🦑🦐🦞🦀🐡🐠🐟🐬🐳🐋🦈🐊🐅🐆🦓🦍🐘🦛🦏🐪🐫🦒🦘🌵🎄🌲🌳🌴🌱🌿☘️🍀🍁🍂🍃🌸🌼🌻🌞🌝🌛⭐🌟✨⚡🔥🌈☀️⛅☁️🌧️⛈️❄️☃️🌊'],
  ['🍕', '🍏🍎🍐🍊🍋🍌🍉🍇🍓🫐🍈🍒🍑🥭🍍🥥🥝🍅🍆🥑🥦🌶️🌽🥕🥐🍞🥖🧀🥚🍳🥞🧇🥓🍗🍖🌭🍔🍟🍕🥪🌮🌯🥗🍝🍜🍲🍣🍱🍤🍙🍚🍦🍩🍪🎂🍰🧁🍫🍬🍭☕🍵🧃🥤🍺🍻🥂🍷🍸🍹🧉'],
  ['⚽', '⚽🏀🏈⚾🥎🎾🏐🏉🥏🎱🏓🏸🏒🥅⛳🏹🎣🥊🥋🎽🛹⛸️🎿🏂🏋️🤸⛹️🏆🥇🥈🥉🏅🎖️🎗️🎫🎟️🎪🎭🎨🎬🎤🎧🎼🎹🥁🎷🎺🎸🎻🎲♟️🎯🎳🎮🕹️🧩'],
  ['💻', '⌚📱💻⌨️🖥️🖨️🖱️💾💿📷📸📹🎥📞☎️📺📻🎙️⏱️⏰⌛⏳📡🔋🔌💡🔦🕯️💸💵💰💳💎⚖️🔧🔨⚒️🛠️⚙️🔩🧲🔫💣🔪🛡️🔮🔭🔬💊💉🧬🦠🧪🌡️🧹🔑🗝️🚪🛏️🎁🎈🎉🎊✉️📩📦📜📄📊📈📉🗒️📅📌📍✂️🖊️✏️🔒🔓🔐'],
];

const CATEGORY_NAMES = ['Visages', 'Gestes et personnes', 'Cœurs et symboles', 'Animaux et nature', 'Nourriture', 'Activités', 'Objets'];

const split = (s: string) => Array.from(new Intl.Segmenter('fr', { granularity: 'grapheme' }).segment(s), (x) => x.segment);

// Drapeaux : construits à partir des codes pays (deux lettres régionales), plus quelques drapeaux spéciaux.
const FLAG_CODES = 'FR BE CH CA LU MC US GB IE DE AT NL ES PT IT GR PL CZ SK HU RO BG HR SI RS BA ME AL MK UA BY RU LT LV EE FI SE NO DK IS TR CY MT '
  + 'MA DZ TN LY EG SN CI ML BF NE TD CM GA CG CD CF GN BJ TG GH NG KE ET SO TZ UG RW BI MG MU RE YT KM DJ ZA AO MZ ZW ZM NA BW '
  + 'MX GT HN SV NI CR PA CU DO HT JM PR BR AR CL UY PY BO PE EC CO VE GF GP MQ PM '
  + 'SA AE QA KW BH OM YE IQ IR SY LB JO IL PS AF PK IN BD LK NP CN HK TW JP KR KP MN VN TH LA KH MM MY SG ID PH '
  + 'AU NZ NC PF WF FJ PG WS TO';
const SPECIAL_FLAGS = ['🏳️', '🏴', '🏁', '🚩', '🏳️‍🌈', '🏳️‍⚧️', '🏴‍☠️', '🇪🇺', '🇺🇳'];
const FLAGS = [...SPECIAL_FLAGS, ...FLAG_CODES.split(' ').map((c) => String.fromCodePoint(...[...c].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65)))];

/** Minuscules sans accents (« Cœur » → « coeur ») pour comparer une recherche à des mots-clés. */
const norm = (t: string) => t.toLowerCase().replace(/œ/g, 'oe').replace(/æ/g, 'ae').normalize('NFD').replace(/\p{M}/gu, '');

// Noms des drapeaux : nom du pays en français et en anglais, et son code (FR, BE…).
const SPECIAL_NAMES = ['drapeau blanc white flag', 'drapeau noir black flag', 'damier course chequered', 'drapeau triangulaire triangular', 'arc-en-ciel lgbt rainbow pride', 'transgenre trans', 'pirate', 'europe union europeenne eu', 'onu nations unies un'];
let flagNames: string[] | null = null;
function getFlagNames(): string[] {
  if (flagNames) return flagNames;
  const fr = new Intl.DisplayNames([loc()], { type: 'region' });
  const en = new Intl.DisplayNames(['en'], { type: 'region' });
  flagNames = [...SPECIAL_NAMES, ...FLAG_CODES.split(' ').map((c) => norm(`drapeau flag ${c} ${fr.of(c) ?? ''} ${en.of(c) ?? ''}`))];
  return flagNames;
}

// Noms des emojis : fichier chargé à la première recherche seulement.
let emojiNames: Record<string, string> | null = null;
let emojiNamesLoading: Promise<Record<string, string>> | null = null;
function loadEmojiNames(): Promise<Record<string, string>> {
  emojiNamesLoading ??= import('../lib/emojiNames').then((m) => (emojiNames = m.EMOJI_NAMES));
  return emojiNamesLoading;
}

/** Tous les résultats d'une recherche : emojis, drapeaux et emojis de chaque serveur. */
function searchEmojis(q: string, names: Record<string, string> | null) {
  const words = norm(q).split(/\s+/).filter(Boolean);
  const match = (hay: string) => words.every((w) => hay.includes(w));
  const unicode = names ? Object.entries(names).filter(([, n]) => match(norm(n))).map(([e]) => e) : [];
  const fn = getFlagNames();
  const flags = FLAGS.filter((_, i) => match(fn[i] ?? ''));
  return { unicode, flags };
}

type CustomEmoji = { id: number; name: string; url: string; server: string; serverId: number; icon?: string | null };

// Emojis personnalisés de tous mes serveurs (gardés en mémoire pendant la session).
let customCache: CustomEmoji[] | null = null;
async function loadAllCustom(): Promise<CustomEmoji[]> {
  const st = useStore.getState();
  const list = await Promise.all(
    st.serverList.map(async (sv: any) => {
      const loaded = st.servers[sv.id]?.emojis;
      const emojis: any[] = loaded ?? (await api<any[]>(`/servers/${sv.id}/emojis`).catch(() => []));
      return emojis
        .filter((e: any) => (e.kind ?? 'emoji') === 'emoji')
        .map((e: any) => ({ id: e.id, name: e.name, url: e.url, server: sv.name, serverId: sv.id, icon: sv.icon_url }));
    }),
  );
  customCache = list.flat();
  return customCache;
}

/** Panneau posé au-dessus de la zone de saisie : il ne doit jamais passer sous l'en-tête de la conversation,
 *  même quand le clavier du téléphone réduit l'écran. Sa hauteur est limitée à la place réellement libre. */
function useFitAbove() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      if (getComputedStyle(el).position !== 'absolute') return;
      const head = el.closest('.chat')?.querySelector('.chat-head');
      const top = (head ? head.getBoundingClientRect().bottom : 0) + 8;
      const free = el.getBoundingClientRect().bottom - top;
      el.style.maxHeight = `${Math.max(160, Math.floor(free))}px`;
    };
    fit();
    const vv = window.visualViewport;
    window.addEventListener('resize', fit);
    vv?.addEventListener('resize', fit);
    return () => {
      window.removeEventListener('resize', fit);
      vv?.removeEventListener('resize', fit);
    };
  }, []);
  return ref;
}

/** `only` : propose seulement les emojis de ce serveur (salons, étiquettes), en plus des emojis classiques. */
export function EmojiPicker({ onPick, onClose, docked, only }: { onPick: (e: string) => void; onClose: () => void; docked?: boolean; only?: number }) {
  const fitRef = useFitAbove();
  const [cat, setCat] = useState<number | string>(0);
  const [q, setQ] = useState('');
  const [every, setCustom] = useState<CustomEmoji[]>(customCache ?? []);
  const custom = only ? every.filter((e) => e.serverId === only) : every;
  // Salons et étiquettes : la liste s'ouvre sur les emojis du serveur, s'il en a.
  const ownReady = !!only && custom.length > 0;
  useEffect(() => { if (ownReady) setCat(`s${only}`); }, [ownReady]);
  const [names, setNames] = useState(emojiNames);
  // Téléphone : le premier thème s'affiche tout de suite, les autres juste après l'ouverture.
  const [allShown, setAllShown] = useState(!docked);
  useEffect(() => {
    if (allShown) return;
    const t = window.setTimeout(() => setAllShown(true), 150);
    return () => clearTimeout(t);
  }, [allShown]);
  useEffect(() => {
    void loadAllCustom().then(setCustom);
  }, []);
  useEffect(() => {
    if (q && !names) void loadEmojiNames().then(setNames);
  }, [q, names]);
  const kept: string[] = JSON.parse(localStorage.getItem('velox.recentEmojis') ?? '[]');
  const recents = only ? kept.filter((e) => !e.startsWith('<') || custom.some((c) => e.endsWith(`:${c.id}>`))) : kept;
  const pick = (e: string) => {
    localStorage.setItem('velox.recentEmojis', JSON.stringify([e, ...kept.filter((x) => x !== e)].slice(0, 24)));
    onPick(e);
  };
  // Un onglet par serveur qui a des emojis.
  const serverTabs = [...new Map(custom.map((c) => [c.serverId, c])).values()];
  const customImg = (e: string) => {
    const id = /:(\d+)>$/.exec(e)?.[1];
    const c = custom.find((x) => String(x.id) === id);
    return c ? <img className="emoji" src={mediaUrl(c.url)} alt={c.name} /> : '❔';
  };
  const emojiBtn = (e: CustomEmoji) => (
    <button key={e.id} title={`:${e.name}: — ${e.server}`} onClick={() => pick(`<:${e.name}:${e.id}>`)}>
      <img className="emoji" src={mediaUrl(e.url)} alt={e.name} />
    </button>
  );
  const sid = typeof cat === 'string' && cat.startsWith('s') ? Number(cat.slice(1)) : null;
  return (
    <div ref={fitRef} className="picker" onMouseDown={(e) => e.stopPropagation()}>
      <div className="picker-head">
        <input autoComplete="off" autoFocus={!docked} placeholder={docked ? 'Rechercher' : 'Rechercher un emoji (cœur, rire, chat, France…)'} aria-label="Rechercher un emoji" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="icon-btn" onClick={onClose}><Ic n="x" /></button>
      </div>
      {!docked && (
        <div className="picker-tabs">
          {CATEGORIES.map(([icon], i) => <button key={i} className={cat === i ? 'active' : ''} onClick={() => setCat(i)}>{icon}</button>)}
          <button className={cat === 'flags' ? 'active' : ''} title="Drapeaux" onClick={() => setCat('flags')}>🏳️</button>
        </div>
      )}
      <div className="picker-grid">
        {!q && cat === 0 && recents.length > 0 && (
          <>
            <div className="picker-label">Récents</div>
            {recents.map((e) => <button key={'r' + e} onClick={() => pick(e)}>{e.startsWith('<:') ? customImg(e) : e}</button>)}
            {!docked && <div className="picker-label">Tous</div>}
          </>
        )}
        {q && (() => {
          const { unicode, flags } = searchEmojis(q, names);
          const nq = norm(q.trim()).replace(/^:|:$/g, '');
          const servers = serverTabs
            .map((t) => ({ t, list: custom.filter((e) => e.serverId === t.serverId && norm(e.name).includes(nq)) }))
            .filter((x) => x.list.length);
          if (!unicode.length && !flags.length && !servers.length) return <p className="hint pad">{names ? 'Aucun emoji ne correspond.' : 'Recherche…'}</p>;
          return (
            <>
              {unicode.length > 0 && <div className="picker-label">Emojis</div>}
              {unicode.map((e) => <button key={'u' + e} title={names?.[e]?.split(' ').slice(0, 4).join(' ')} onClick={() => pick(e)}>{e}</button>)}
              {flags.length > 0 && <div className="picker-label">Drapeaux</div>}
              {flags.map((e) => <button key={'f' + e} onClick={() => pick(e)}>{e}</button>)}
              {servers.map(({ t, list }) => (
                <Fragment key={'s' + t.serverId}>
                  <div className="picker-label">{t.server}</div>
                  {list.map(emojiBtn)}
                </Fragment>
              ))}
            </>
          );
        })()}
        {!q && sid !== null && (
          <>
            <div className="picker-label">{custom.find((c) => c.serverId === sid)?.server}</div>
            {custom.filter((c) => c.serverId === sid).map(emojiBtn)}
          </>
        )}
        {!q && cat === 'flags' && FLAGS.map((e, i) => <button key={i} onClick={() => pick(e)}>{e}</button>)}
        {/* Téléphone : tous les emojis dans une seule liste, rangés par thème. */}
        {!q && docked && sid === null && (
          <>
            {CATEGORIES.slice(0, allShown ? undefined : 1).map(([, list], c) => (
              <Fragment key={c}>
                <div className="picker-label">{CATEGORY_NAMES[c]}</div>
                {split(list).map((e, i) => <button key={i} onClick={() => pick(e)}>{e}</button>)}
              </Fragment>
            ))}
            {allShown && <div className="picker-label">Drapeaux</div>}
            {allShown && FLAGS.map((e, i) => <button key={i} onClick={() => pick(e)}>{e}</button>)}
          </>
        )}
        {!q && !docked && typeof cat === 'number' && split(CATEGORIES[cat][1]).map((e, i) => <button key={i} onClick={() => pick(e)}>{e}</button>)}
      </div>
      {/* Serveurs qui ont des emojis : barre toujours visible sous la liste. */}
      {serverTabs.length > 0 && (
        <div className="picker-tabs picker-servers" role="group" aria-label="Emojis des serveurs">
          {docked && (
            <button className={`server-tab all-tab ${sid === null ? 'active' : ''}`} title="Tous les emojis" aria-label="Tous les emojis" aria-pressed={sid === null} onClick={() => { setQ(''); setCat(0); }}>
              <Ic n="smile" />
            </button>
          )}
          {serverTabs.map((t) => (
            <button key={t.serverId} className={`server-tab ${cat === 's' + t.serverId ? 'active' : ''}`} title={t.server} aria-label={`Emojis de ${t.server}`} aria-pressed={cat === 's' + t.serverId} onClick={() => { setQ(''); setCat('s' + t.serverId); }}>
              {t.icon ? <img src={mediaUrl(t.icon)} alt="" /> : <span style={{ ['--tab-color' as any]: `hsl(${hue(t.serverId)} 55% 42%)` }}>{t.server.slice(0, 2)}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** GIF favori issu d'une conversation chiffrée : déchiffré localement pour l'aperçu. */
function PrivateGifCell({ g, onPick }: { g: PrivateGif; onPick: (g: any) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    decryptFileUrl(mediaUrl(g.url), g.key, g.iv, g.mime).then((u) => alive && setUrl(u)).catch(() => {});
    return () => {
      alive = false;
    };
  }, [g.url]);
  return (
    <div className="gif-cell">
      <button className="gif-pick" disabled={!url} onClick={() => url && onPick({ id: g.url, url, blobUrl: url, width: g.width, height: g.height })} title="GIF (conversation chiffrée)">
        {url ? <img src={url} alt="" /> : <Ic n="lock" />}
      </button>
      <button className="gif-fav on" title="Retirer des favoris" onClick={(e) => { e.stopPropagation(); void togglePrivateGif(g); }}>
        <Ic n="star" />
      </button>
    </div>
  );
}

/** Résultats déjà vus pendant cette visite : revenir sur un onglet ne redemande rien. */
const gifSeen = new Map<string, Gif[]>();

export function GifPicker({ onPick, onClose, docked }: { onPick: (g: any) => void; onClose: () => void; docked?: boolean }) {
  const fitRef = useFitAbove();
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<'trending' | 'favorites'>(() => ((settings().favoriteGifs ?? []).length || settings().privateGifFavs ? 'favorites' : 'trending'));
  const [list, setList] = useState<Gif[]>([]);
  const [error, setError] = useState('');
  // Un onglet par plateforme : leurs résultats ne sont jamais mélangés.
  const sources: string[] = useStore((s) => (s.config as any)?.features?.gif_sources) ?? [];
  const chosen = useSettings().gifSource ?? '';
  const source = sources.includes(chosen) ? chosen : sources[0] ?? '';
  const brand = GIF_SOURCES[source] ?? 'GIPHY';
  const pickSource = (s: string) => { setTab('trending'); if (s !== source) void updateSettings({ gifSource: s }); };
  const favs = useSettings().favoriteGifs ?? [];
  const privFavs = usePrivateGifs((p) => p.list);
  useEffect(() => void loadPrivateGifs(), []);
  const favIds = new Set(favs.map((f) => f.id));
  const favCount = favs.length + privFavs.length;
  const showFavs = tab === 'favorites' && !q;
  useEffect(() => {
    if (showFavs) return;
    const term = q.trim();
    const id = `${source}:${term.toLowerCase()}`;
    const seen = gifSeen.get(id);
    setList(seen ?? []);
    setError('');
    if (seen) return;
    let alive = true;
    const t = setTimeout(() => {
      const from = source ? `source=${source}` : '';
      api<Gif[]>(term ? `/gifs/search?q=${encodeURIComponent(term)}&${from}` : `/gifs/trending?${from}`)
        .then((l) => {
          if (gifSeen.size > 60) gifSeen.clear();
          gifSeen.set(id, l);
          if (alive) setList(l);
        })
        .catch((e) => alive && setError(e.message));
    }, term ? 400 : 0);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q, showFavs, source]);
  const shown = showFavs ? favs : list;
  const [importing, setImporting] = useState(false);
  // Fichiers .gif de l'appareil : envoyés sur le serveur puis ajoutés aux favoris.
  const importGifs = async (files: FileList | null, input: HTMLInputElement) => {
    if (!files?.length) return;
    setImporting(true);
    try {
      for (const f of Array.from(files)) {
        if (f.type !== 'image/gif' && !/\.gif$/i.test(f.name)) { toast(`${f.name} n'est pas un .gif`, 'error'); continue; }
        const dims = await new Promise<{ w?: number; h?: number }>((res) => {
          const img = new Image();
          img.onload = () => { res({ w: img.naturalWidth, h: img.naturalHeight }); URL.revokeObjectURL(img.src); };
          img.onerror = () => res({});
          img.src = URL.createObjectURL(f);
        });
        const up = await uploadFile(new File([f], f.name, { type: 'image/gif' }), f.name);
        toggleFavGif({ id: up.url, url: up.url, width: dims.w, height: dims.h, title: f.name });
      }
      toast('GIF ajouté aux favoris');
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setImporting(false);
      input.value = '';
    }
  };
  return (
    <div ref={fitRef} className="picker gif" onMouseDown={(e) => e.stopPropagation()}>
      <div className="picker-head">
        <input autoComplete="off" autoFocus={!docked} placeholder={`Rechercher sur ${brand}`} value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="icon-btn" onClick={onClose}><Ic n="x" /></button>
      </div>
      {(!q || sources.length > 1) && (
        <div className="gif-tabs">
          {!q && <button className={showFavs ? 'active' : ''} onClick={() => setTab('favorites')}><Ic n="star" /> Favoris{favCount ? ` (${favCount})` : ''}</button>}
          {sources.length > 1
            ? sources.map((s) => <button key={s} className={`gif-source ${!showFavs && s === source ? 'active' : ''}`} onClick={() => pickSource(s)} translate="no">{GIF_SOURCES[s] ?? s}</button>)
            : <button className={showFavs ? '' : 'active'} onClick={() => setTab('trending')}><Ic n="flame" /> Tendances</button>}
        </div>
      )}
      {error && !showFavs ? <p className="hint pad">{error}</p> : (
        <div className="gif-grid">
          {showFavs && privFavs.map((p) => <PrivateGifCell key={p.url} g={p} onPick={onPick} />)}
          {showFavs && (
            <label className="gif-import" title="Ajouter un fichier .gif de votre appareil aux favoris">
              <Ic n="upload" />
              <span>{importing ? 'Envoi…' : 'Importer un .gif'}</span>
              <input type="file" accept="image/gif,.gif" multiple hidden disabled={importing} onChange={(e) => void importGifs(e.target.files, e.target)} />
            </label>
          )}
          {showFavs && privFavs.length === 0 && favs.length === 0 && <p className="hint pad gif-empty">Aucun favori pour l'instant. Touchez l'étoile d'un GIF pour l'ajouter ici, ou importez un fichier .gif.</p>}
          {shown.map((g) => (
            <div key={g.id} className="gif-cell">
              <button className="gif-pick" onClick={() => onPick(g)} title={g.title}>
                <img src={mediaUrl(g.preview ?? g.url)} alt={g.title ?? ''} loading="lazy" />
              </button>
              <button
                className={`gif-fav ${favIds.has(String(g.id)) ? 'on' : ''}`}
                title={favIds.has(String(g.id)) ? 'Retirer des favoris' : 'Ajouter aux favoris'}
                onClick={(e) => { e.stopPropagation(); toggleFavGif(g); }}
              >
                <Ic n="star" />
              </button>
            </div>
          ))}
        </div>
      )}
      {!showFavs && <small className="hint pad">{`Propulsé par ${brand}`}</small>}
    </div>
  );
}

const PACKS: Record<string, string> = { lievre: 'Lapin animé', noel: 'Noël', halloween: 'Halloween', ete: 'Été' };

export function StickerPicker({ onPick, onClose, serverId }: { onPick: (s: any) => void; onClose: () => void; serverId?: number | null }) {
  const fitRef = useFitAbove();
  const servers = useStore((s) => s.servers);
  // Packs de la boutique possédés : utilisables partout.
  const [packs, setPacks] = useState<any[]>([]);
  const [own, setOwn] = useState<any>({ mine: [], packs: [], max: 30 });
  useEffect(() => void api('/me/sticker-packs').then(setPacks).catch(() => {}), []);
  useEffect(() => void api('/me/stickers').then(setOwn).catch(() => {}), []);
  const drop = async (s: any) => {
    if (await uiConfirm(`Supprimer l'autocollant « ${s.name} » ? Il disparaît aussi des messages déjà envoyés.`, { ok: 'Supprimer', danger: true })) void api(`/me/stickers/${s.id}`, { method: 'DELETE' }).then(setOwn).catch(() => {});
  };
  const groups = [
    { name: `Mes autocollants (${own.mine.length} sur ${own.max})`, mine: true, list: own.mine },
    ...own.packs.map((p: any) => ({ name: PACKS[p.id] ?? p.id, list: p.stickers })),
    ...packs.map((p) => ({ name: '🎁 ' + p.name, list: p.stickers })),
    ...Object.values(servers)
      .filter((sp) => sp.server.name !== 'Zouplin Boutique')
      .map((sp) => ({ name: sp.server.name, list: sp.emojis.filter((e: any) => e.kind === 'sticker') })),
  ].filter((g) => g.list.length) as { name: string; mine?: boolean; list: any[] }[];
  return (
    <div ref={fitRef} className="picker" onMouseDown={(e) => e.stopPropagation()}>
      <div className="picker-head">
        <b>Autocollants</b>
        <button className="small" onClick={() => { onClose(); openModal('stickerMaker', { serverId }); }}><Ic n="plus" /> Créer</button>
        <button className="icon-btn" onClick={onClose}><Ic n="x" /></button>
      </div>
      <div className="sticker-grid">
        {!groups.length && <p className="hint pad">Aucun autocollant. Les administrateurs peuvent en ajouter dans les paramètres du serveur.</p>}
        {groups.map((g) => (
          <div key={g.name}>
            <div className="picker-label">{g.name}</div>
            <div className="sticker-row">
              {g.list.map((s: any) => (
                <button key={s.id} onClick={() => onPick(s)} title={g.mine ? `${s.name} (clic droit : supprimer)` : s.name} onContextMenu={(e) => { if (g.mine) { e.preventDefault(); void drop(s); } }}>
                  <img src={mediaUrl(s.url)} alt={s.name} />
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
