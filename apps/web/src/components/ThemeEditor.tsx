// Éditeur de thème sans code : couleurs, arrondi, texte et espacement, puis thème selon l'heure.
// Le CSS est écrit derrière ; on peut le voir et le copier.
import { useState } from 'react';
import { contrast, FONTS, mixHex, THEMES, themeCss, updateSettings, useSettings, type MyTheme } from '../lib/settings';
import { uiConfirm } from '../lib/dialog';
import { toast } from '../lib/store';
import { Ic } from './Icon';
import { copy, Toggle } from './ui';

const blank = (from = THEMES['Zouplin Sombre']): MyTheme => ({ id: '', name: 'Mon thème', bg: from.bg, bg2: from.bg2, text: from.text, accent: from.accent, radius: 6, gap: 3, size: 15, font: 'Système' });

export function ThemeEditor() {
  const s = useSettings();
  const mine = s.myThemes ?? [];
  const [d, setD] = useState<MyTheme>(() => mine.find((t) => s.theme === 'mine:' + t.id) ?? blank(THEMES[s.theme]));
  const [css, setCss] = useState(false);
  const set = (p: Partial<MyTheme>) => setD({ ...d, ...p });
  const fg = contrast(d.accent, '#000000') > contrast(d.accent, '#ffffff') ? '#000000' : '#ffffff';
  const weak = Math.min(contrast(d.text, d.bg), contrast(d.text, d.bg2), contrast(d.text, mixHex(d.bg2, d.text, 0.07))) < 4.5;
  const save = () => {
    if (!d.id && mine.length >= 10) return toast('10 thèmes au maximum : supprimez-en un', 'error');
    const t = { ...d, id: d.id || Math.random().toString(36).slice(2, 8), name: d.name.trim() || 'Mon thème' };
    setD(t);
    void updateSettings({ myThemes: d.id ? mine.map((x) => (x.id === t.id ? t : x)) : [...mine, t], theme: 'mine:' + t.id, themeHours: s.themeHours ? { ...s.themeHours, on: false } : undefined });
    toast('Thème enregistré et appliqué');
  };
  const color = (k: 'bg' | 'bg2' | 'text' | 'accent', label: string) => <label className="theme-color"><span>{label}</span><small>{d[k]}</small><input type="color" value={d[k]} onChange={(e) => set({ [k]: e.target.value })} /></label>;
  const range = (k: 'radius' | 'size' | 'gap', label: string, min: number, max: number) => <label className="theme-range"><span>{label}<small>{d[k]} px</small></span><input type="range" min={min} max={max} value={d[k]} onChange={(e) => set({ [k]: Number(e.target.value) })} /></label>;
  return (
    <section className="col theme-editor">
      <div className="row"><h3 className="grow">Créer un thème</h3><button aria-expanded={css} onClick={() => setCss(!css)}><Ic n="code" /> Voir le CSS</button></div>
      {mine.length > 0 && <div className="vx-chips" role="group" aria-label="Mes thèmes">
        {mine.map((t) => <button key={t.id} className={d.id === t.id ? 'on' : ''} aria-pressed={d.id === t.id} onClick={() => setD(t)}><span className="theme-dot" style={{ background: t.accent }} /> {t.name}</button>)}
        <button onClick={() => setD(blank(THEMES[s.theme]))}><Ic n="plus" /> Nouveau</button></div>}
      <div className="theme-split">
        <div className="col">
          <label>Nom<input maxLength={24} value={d.name} onChange={(e) => set({ name: e.target.value })} /></label>
          {color('bg', 'Fond')}{color('bg2', 'Panneaux')}{color('text', 'Texte')}{color('accent', 'Couleur principale')}
          {range('radius', 'Arrondi', 0, 20)}{range('size', 'Taille du texte', 13, 20)}{range('gap', 'Espace entre les messages', 0, 16)}
          <label>Police<select value={d.font} onChange={(e) => set({ font: e.target.value })}>{Object.keys(FONTS).map((f) => <option key={f}>{f}</option>)}</select></label>
        </div>
        <div className="theme-preview" style={{ background: d.bg, color: d.text, fontFamily: FONTS[d.font], fontSize: d.size, gap: 10 + d.gap }} aria-label="Aperçu">
          <small style={{ opacity: 0.65 }}>Aperçu</small>
          <div style={{ background: d.bg2, borderRadius: d.radius, padding: 10 }}># général</div>
          <div><b>Lina</b><br />Le thème change tout de suite</div>
          <div><b>Noé</b><br />Et les messages s'espacent ici</div>
          <span style={{ background: d.accent, color: fg, borderRadius: d.radius, padding: 9, textAlign: 'center', fontWeight: 600 }}>Bouton</span>
          <small className="row"><Ic n={weak ? 'alert' : 'check'} /> {weak ? 'Texte difficile à lire : éclaircissez ou assombrissez le texte' : 'Texte lisible sur tous les fonds'}</small>
        </div>
      </div>
      {css && <div className="theme-css"><pre className="mono">{themeCss(d)}</pre><button onClick={() => copy(themeCss(d))}><Ic n="copy" /> Copier</button></div>}
      <div className="row theme-actions">
        {d.id && <button className="danger" onClick={async () => { if (await uiConfirm(`Supprimer le thème « ${d.name} » ?`, { ok: 'Supprimer', danger: true })) { void updateSettings({ myThemes: mine.filter((t) => t.id !== d.id), ...(s.theme === 'mine:' + d.id ? { theme: 'Zouplin Sombre' } : {}) }); setD(blank()); } }}>Supprimer</button>}
        <span className="grow" /><button onClick={() => setD({ ...blank(), id: d.id, name: d.name })}>Réinitialiser</button><button className="primary" onClick={save}>Enregistrer</button>
      </div>
      <ThemeHours />
    </section>
  );
}

function ThemeHours() {
  const s = useSettings();
  const h = s.themeHours ?? { on: false, from: '07:00', to: '20:00', day: 'Clair', night: 'Zouplin Sombre' };
  const set = (p: Partial<typeof h>) => void updateSettings({ themeHours: { ...h, ...p } });
  const names: [string, string][] = [...Object.keys(THEMES).map((n) => [n, n] as [string, string]), ...(s.customTheme ? [['Personnalisé', 'Personnalisé'] as [string, string]] : []), ...(s.myThemes ?? []).map((t) => ['mine:' + t.id, t.name] as [string, string])];
  const pick = (k: 'day' | 'night', label: string) => <label>{label}<select value={h[k]} onChange={(e) => set({ [k]: e.target.value })}>{names.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>;
  return (
    <>
      <h3>Selon l'heure</h3>
      <Toggle checked={h.on} onChange={(on) => set({ on })} label="Changer de thème tout seul" hint="Suit l'heure de cet appareil." />
      {h.on && <><div className="vx-two"><label>Le jour commence à<input type="time" value={h.from} onChange={(e) => e.target.value && set({ from: e.target.value })} /></label><label>La nuit commence à<input type="time" value={h.to} onChange={(e) => e.target.value && set({ to: e.target.value })} /></label></div>
        <div className="vx-two">{pick('day', 'Thème de jour')}{pick('night', 'Thème de nuit')}</div></>}
    </>
  );
}
