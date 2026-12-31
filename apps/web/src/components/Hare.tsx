// Le lapin Zouplin et ses accessoires, dessinés avec la géométrie du logo. Utilisé pour l'avatar « Mon
// lapin », les flammes, les anniversaires et les badges de parrainage.
// Les mêmes codes existent côté serveur (server/core/social/hare.rs), qui vérifie ce que chacun possède.

const K = '#0D0D0F';
const BODY = 'M128 116 L178.23 29 A26 26 0 0 1 223.26 55 L184.14 122.76 A62 62 0 0 1 218 178 A62 62 0 0 1 156 240 H38 V178 A62 62 0 0 1 71.86 122.76 L32.74 55 A26 26 0 0 1 77.77 29 Z';
const NOSE = 'M114 206 L128 220 L142 206 Z';
const line = `stroke="${K}" stroke-width="8" stroke-linejoin="round" stroke-linecap="round"`;

export const HARE_COLORS = ['#C6F432', '#8AB4FF', '#FF8FB1', '#F5C542', '#B79CFF', '#7FE0C3', '#EDEDED', '#FF9B5E'];

export type HareSlot = 'eyes' | 'head' | 'neck' | 'face';
/** `how` : libre pour tous, à gagner, ou collection Zouplin+. */
export type HareItem = { code: string; name: string; slot: HareSlot; how?: string; plus?: boolean; art: string };

export const HARE_ITEMS: HareItem[] = [
  // Yeux
  { code: 'rondes', name: 'Lunettes rondes', slot: 'eyes', art: `<g fill="none" stroke="${K}" stroke-width="9"><circle cx="92" cy="182" r="27" fill="#fff" fill-opacity=".35"/><circle cx="164" cy="182" r="27" fill="#fff" fill-opacity=".35"/><path d="M119 180 H137"/></g>` },
  { code: 'soleil', name: 'Lunettes de soleil', slot: 'eyes', art: `<path fill="${K}" d="M60 162 H122 V184 A24 24 0 0 1 98 206 H84 A24 24 0 0 1 60 184 Z M134 162 H196 V184 A24 24 0 0 1 172 206 H158 A24 24 0 0 1 134 184 Z M118 162 H140 V171 H118 Z"/><path stroke="#fff" stroke-width="6" stroke-linecap="round" d="M74 174 L86 190 M148 174 L160 190"/>` },
  { code: 'carrees', name: 'Lunettes carrées', slot: 'eyes', art: `<g fill="#fff" fill-opacity=".35" stroke="${K}" stroke-width="9" stroke-linejoin="round"><rect x="64" y="158" width="54" height="46" rx="8"/><rect x="138" y="158" width="54" height="46" rx="8"/><path d="M118 178 H138"/></g>` },
  { code: 'pirate', name: 'Bandeau de pirate', slot: 'eyes', art: `<path fill="none" stroke="${K}" stroke-width="9" d="M44 158 L206 150"/><path fill="${K}" d="M64 158 H120 V182 A28 28 0 0 1 64 182 Z"/>` },
  { code: 'coeurs', name: 'Lunettes cœur', slot: 'eyes', how: 'Finir 5 quêtes', art: `<g fill="#E5484D" ${line}><path d="M92 208 L64 180 A16 16 0 0 1 92 166 A16 16 0 0 1 120 180 Z"/><path d="M164 208 L136 180 A16 16 0 0 1 164 166 A16 16 0 0 1 192 180 Z"/></g>` },
  // Tête
  { code: 'casquette', name: 'Casquette', slot: 'head', art: `<g ${line}><path fill="#ededed" d="M70 140 A58 46 0 0 1 186 140 Z"/><path fill="#ededed" d="M180 128 H232 A10 10 0 0 1 232 146 H66 V134 Z"/></g>` },
  { code: 'bonnet', name: 'Bonnet', slot: 'head', art: `<g ${line}><path fill="#4C82F7" d="M72 134 A56 54 0 0 1 184 134 Z"/><rect fill="#ededed" x="62" y="124" width="132" height="24" rx="12"/><circle fill="#ededed" cx="128" cy="76" r="14"/></g>` },
  { code: 'casque', name: 'Casque audio', slot: 'head', art: `<g stroke="${K}" stroke-linejoin="round"><path fill="none" stroke-width="24" d="M50 180 A78 78 0 0 1 206 180"/><path fill="none" stroke="#ededed" stroke-width="10" d="M50 180 A78 78 0 0 1 206 180"/><rect fill="#ededed" stroke-width="8" x="28" y="166" width="32" height="50" rx="13"/><rect fill="#ededed" stroke-width="8" x="196" y="166" width="32" height="50" rx="13"/></g>` },
  { code: 'fleur', name: 'Fleur', slot: 'head', art: `<g fill="#FF8FB1" ${line}><circle cx="176" cy="104" r="13"/><circle cx="198" cy="118" r="13"/><circle cx="190" cy="142" r="13"/><circle cx="164" cy="142" r="13"/><circle cx="155" cy="118" r="13"/><circle fill="#F5C542" cx="177" cy="125" r="12"/></g>` },
  { code: 'chapeau', name: 'Haut-de-forme', slot: 'head', art: `<g ${line}><path fill="#2b2b30" d="M86 138 L82 66 H174 L170 138 Z"/><path fill="#E5484D" d="M84 112 H172 L171 128 H85 Z"/><rect fill="#2b2b30" x="56" y="130" width="144" height="18" rx="9"/></g>` },
  { code: 'chef', name: 'Toque', slot: 'head', art: `<g fill="#fff" ${line}><path d="M84 130 V108 A24 24 0 0 1 92 62 A38 38 0 0 1 164 62 A24 24 0 0 1 172 108 V130 Z"/><rect x="78" y="124" width="100" height="22" rx="8"/></g>` },
  { code: 'fete', name: 'Chapeau de fête', slot: 'head', how: 'Parrainer un ami', art: `<g ${line}><path fill="#B79CFF" d="M84 140 L128 48 L172 140 Z"/><path stroke="#fff" d="M106 108 L150 108 M96 128 H160"/><circle fill="#F5C542" cx="128" cy="46" r="12"/></g>` },
  { code: 'noel', name: 'Bonnet de Noël', slot: 'head', how: 'Se connecter pendant Noël', art: `<g ${line}><path fill="#E5484D" d="M72 132 C84 78 128 62 170 84 L210 116 L182 120 L184 132 Z"/><rect fill="#fff" x="62" y="124" width="132" height="24" rx="12"/><circle fill="#fff" cx="212" cy="118" r="15"/></g>` },
  { code: 'sorcier', name: 'Chapeau pointu', slot: 'head', how: 'Se connecter pendant Halloween', art: `<g ${line}><path fill="#5B4B8A" d="M80 136 L112 56 L160 44 L146 72 L176 136 Z"/><path fill="#FF9B5E" d="M86 118 L170 118 L176 134 H80 Z"/><path fill="#5B4B8A" d="M44 144 Q128 116 212 144 Q128 160 44 144 Z"/></g>` },
  { code: 'paille', name: 'Chapeau de paille', slot: 'head', how: 'Se connecter pendant l’été', art: `<g ${line}><path fill="#F0CF7A" d="M78 134 A50 52 0 0 1 178 134 Z"/><path fill="#E5484D" d="M80 118 H176 L178 132 H78 Z"/><ellipse fill="#F0CF7A" cx="128" cy="140" rx="90" ry="12"/></g>` },
  { code: 'couronne', name: 'Couronne', slot: 'head', how: 'Garder une flamme 30 jours', art: `<path fill="#F5C542" ${line} d="M80 142 L74 92 L102 114 L128 80 L154 114 L182 92 L176 142 Z"/>` },
  // Cou
  { code: 'noeud', name: 'Nœud papillon', slot: 'neck', art: `<g ${line} fill="#ededed"><path d="M128 236 L92 214 V258 Z"/><path d="M128 236 L164 214 V258 Z"/><circle cx="128" cy="236" r="11"/></g>` },
  { code: 'echarpe', name: 'Écharpe', slot: 'neck', art: `<g ${line} fill="#ededed"><path d="M34 222 H194 A15 15 0 0 1 194 250 H34 Z"/><path d="M58 248 H92 V262 H58 Z"/></g>` },
  { code: 'cravate', name: 'Cravate', slot: 'neck', art: `<g ${line} fill="#4C82F7"><path d="M114 226 H142 L136 240 H120 Z"/><path d="M120 240 H136 L142 260 H114 Z"/></g>` },
  { code: 'medaille', name: 'Médaille', slot: 'neck', how: 'Garder une flamme 7 jours', art: `<g ${line}><path fill="none" stroke="#4C82F7" stroke-width="10" d="M86 226 L128 240 L170 226"/><circle fill="#F5C542" cx="128" cy="244" r="15"/></g>` },
  // Visage
  { code: 'joues', name: 'Joues roses', slot: 'face', art: '<g fill="#FF5C8A" fill-opacity=".55"><ellipse cx="66" cy="208" rx="14" ry="9"/><ellipse cx="190" cy="208" rx="14" ry="9"/></g>' },
  { code: 'moustache', name: 'Moustache', slot: 'face', art: `<path fill="${K}" d="M128 220 C116 212 100 214 92 228 C104 236 120 234 128 226 C136 234 152 236 164 228 C156 214 140 212 128 220 Z"/>` },
  // Collection Zouplin+
  { code: 'aureole', name: 'Auréole', slot: 'head', plus: true, art: `<ellipse cx="128" cy="78" rx="52" ry="15" fill="none" stroke="${K}" stroke-width="20"/><ellipse cx="128" cy="78" rx="52" ry="15" fill="none" stroke="#F5C542" stroke-width="9"/>` },
  { code: 'astronaute', name: 'Casque spatial', slot: 'head', plus: true, art: `<circle cx="128" cy="172" r="90" fill="#8AB4FF" fill-opacity=".25" stroke="${K}" stroke-width="20"/><circle cx="128" cy="172" r="90" fill="none" stroke="#ededed" stroke-width="9"/><path fill="none" stroke="#fff" stroke-width="8" stroke-linecap="round" d="M66 142 A70 70 0 0 1 96 110"/>` },
  { code: 'visiere', name: 'Visière holographique', slot: 'eyes', plus: true, art: `<path fill="#7FE0C3" ${line} d="M52 160 H204 V184 A20 20 0 0 1 184 204 H142 L128 192 L114 204 H72 A20 20 0 0 1 52 184 Z"/><path stroke="#fff" stroke-width="7" stroke-linecap="round" d="M70 174 H112 M150 174 H164"/>` },
  { code: 'diademe', name: 'Diadème de cristal', slot: 'head', plus: true, art: `<g ${line}><path fill="#ededed" d="M66 142 Q128 118 190 142 L184 128 Q128 102 72 128 Z"/><path fill="#8AB4FF" d="M128 66 L146 92 L128 116 L110 92 Z"/><path fill="#B79CFF" d="M86 92 L97 108 L86 122 L75 108 Z M170 92 L181 108 L170 122 L159 108 Z"/></g>` },
];

export type HareLook = { color?: string; eyes?: string | null; head?: string | null; neck?: string | null; face?: string | null };

const EYES = {
  open: `<path fill="${K}" d="M77 175 V189 A15 15 0 0 0 107 189 V175 A15 15 0 0 0 77 175 Z M149 175 V189 A15 15 0 0 0 179 189 V175 A15 15 0 0 0 149 175 Z ${NOSE}"/>`,
  asleep: `<g fill="none" stroke="${K}" stroke-width="9" stroke-linecap="round"><path d="M77 184 Q92 198 107 184 M149 184 Q164 198 179 184"/></g><path fill="${K}" d="${NOSE}"/>`,
};

export const hareItem = (code?: string | null) => HARE_ITEMS.find((i) => i.code === code);

/** Dessin complet en SVG : tout vient de ce fichier, sauf la couleur, vérifiée. */
export function hareSvg(look: HareLook, asleep = false, attrs = ''): string {
  const color = /^#[0-9a-f]{6}$/i.test(look.color ?? '') ? look.color : HARE_COLORS[0];
  const art = (['face', 'eyes', 'neck', 'head'] as const).map((s) => { const i = hareItem(look[s]); return i?.slot === s ? i.art : ''; }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="2 2 252 264" ${attrs}><path fill="${K}" stroke="${K}" stroke-width="16" stroke-linejoin="round" d="${BODY}"/><path fill="${color}" d="${BODY}"/>${EYES[asleep ? 'asleep' : 'open']}${art}</svg>`;
}

export function Hare({ size = 64, asleep, label, ...look }: HareLook & { size?: number; asleep?: boolean; label?: string }) {
  return <span className={`hare ${asleep ? 'asleep' : ''}`} style={{ width: size, height: size }} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}
    dangerouslySetInnerHTML={{ __html: hareSvg(look, asleep, 'width="100%" height="100%"') }} />;
}
