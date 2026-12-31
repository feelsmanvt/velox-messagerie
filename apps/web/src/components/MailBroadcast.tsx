// E-mail d'information du fondateur : objet + message mis en forme avec des boutons
// (gras, italique, taille, alignement, listes, lien), envoyé à toutes les personnes qui l'ont accepté.
import { useEffect, useRef, useState } from 'react';
import { api, uploadFile } from '../lib/api';
import { uiConfirm, uiPrompt } from '../lib/dialog';
import { toast, useStore } from '../lib/store';
import { Ic, type IconName } from './Icon';

type Cmd = { icon: IconName; title: string; run: () => void; state?: string };

// Tailles en boutons (une liste déroulante prendrait le curseur et ferait perdre le gras ou le centrage choisis).
const SIZES: [string, string, string][] = [
  ['2', 'A', 'Petit'],
  ['3', 'A', 'Normal'],
  ['5', 'A', 'Grand'],
  ['6', 'A', 'Très grand'],
];

export default function MailBroadcast() {
  const ed = useRef<HTMLDivElement>(null);
  const [subject, setSubject] = useState('');
  const [audience, setAudience] = useState<{ count: number; enabled: boolean } | null>(null);
  const [active, setActive] = useState<Record<string, boolean>>({});
  const [empty, setEmpty] = useState(true);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const [html, setHtml] = useState('');
  const [size, setSize] = useState('3');
  // Dernière position du curseur dans le message, pour la retrouver si le focus est parti ailleurs.
  const saved = useRef<Range | null>(null);
  const site = (useStore((s) => s.config)?.public_url as string | undefined)?.replace(/\/$/, '') || window.location.origin;
  // Panneau d'insertion d'image : fichier envoyé sur Zouplin ou adresse, et lien facultatif au clic.
  const [img, setImg] = useState<{ src: string; link: string; width: string; busy: boolean } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api<{ count: number; enabled: boolean }>('/admin/mail/audience').then(setAudience).catch((e) => toast(e.message, 'error'));
  }, []);

  // Met en surbrillance les boutons actifs (gras, centré…) selon la position du curseur.
  const refresh = () => {
    const q = (c: string) => {
      try {
        return document.queryCommandState(c);
      } catch {
        return false;
      }
    };
    setActive({
      bold: q('bold'), italic: q('italic'), underline: q('underline'), strikeThrough: q('strikeThrough'),
      justifyLeft: q('justifyLeft'), justifyCenter: q('justifyCenter'), justifyRight: q('justifyRight'),
      insertUnorderedList: q('insertUnorderedList'), insertOrderedList: q('insertOrderedList'),
    });
    const sel = window.getSelection();
    if (sel && sel.rangeCount && ed.current?.contains(sel.anchorNode)) {
      saved.current = sel.getRangeAt(0).cloneRange();
      let n: Node | null = sel.anchorNode;
      let found = '3';
      while (n && n !== ed.current) {
        if (n instanceof HTMLFontElement && n.size) { found = n.size; break; }
        n = n.parentNode;
      }
      setSize(found);
    }
    setEmpty(!(ed.current?.innerText.trim()));
    setHtml(ed.current?.innerHTML ?? '');
  };

  useEffect(() => {
    document.addEventListener('selectionchange', refresh);
    return () => document.removeEventListener('selectionchange', refresh);
  }, []);

  // Le message commence par un paragraphe : sans lui, « Centrer » ne fait rien sur la première ligne.
  const ensureBlock = () => {
    const el = ed.current;
    if (el && !el.innerHTML.trim()) {
      el.innerHTML = '<div><br></div>';
      const r = document.createRange();
      r.setStart(el.firstChild!, 0);
      r.collapse(true);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(r);
    }
  };

  const exec = (cmd: string, value?: string) => {
    const el = ed.current;
    if (!el) return;
    if (document.activeElement !== el) {
      el.focus();
      // Le curseur n'est revenu à sa place que si le focus était parti : sinon on garderait
      // le style en attente (gras coupé, taille…) que le navigateur applique à la frappe suivante.
      if (saved.current) {
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(saved.current);
      }
    }
    ensureBlock();
    document.execCommand('styleWithCSS', false, 'false');
    document.execCommand(cmd, false, value);
    refresh();
  };

  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const okUrl = (u: string) => /^https?:\/\/\S+$/i.test(u.trim());

  // Remet le curseur là où il était dans le message (une fenêtre ou un champ l'a pris entre-temps).
  const restore = () => {
    const el = ed.current;
    if (!el) return;
    el.focus();
    if (saved.current) {
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(saved.current);
    }
  };

  /** Lien : sur le texte (ou l'image) sélectionné, sinon demande aussi le texte à afficher. */
  const link = async () => {
    const sel = window.getSelection();
    const range = sel && sel.rangeCount && ed.current?.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : saved.current;
    let node: Node | null = range?.startContainer ?? null;
    let current: HTMLAnchorElement | null = null;
    while (node && node !== ed.current) {
      if (node instanceof HTMLAnchorElement) { current = node; break; }
      node = node.parentNode;
    }
    const url = await uiPrompt(
      current ? 'Adresse du lien (laisser vide pour retirer le lien) :' : 'Adresse du lien (https://…) :',
      current?.getAttribute('href') ?? 'https://',
    );
    if (url === null) return;
    if (current && !url.trim()) {
      current.replaceWith(...Array.from(current.childNodes));
      refresh();
      return;
    }
    if (!okUrl(url)) return toast('Le lien doit commencer par https://', 'error');
    if (current) {
      current.setAttribute('href', url.trim());
      refresh();
      return;
    }
    let label: string | null = null;
    if (!range || range.collapsed) {
      label = await uiPrompt('Texte du lien (ce qui sera cliquable) :', '');
      if (label === null) return;
    }
    saved.current = range ?? null;
    restore();
    if (label !== null) document.execCommand('insertHTML', false, `<a href="${esc(url.trim())}">${esc(label.trim() || url.trim())}</a>`);
    else document.execCommand('createLink', false, url.trim());
    refresh();
  };

  const pickFile = async (f: File | undefined) => {
    if (!f) return;
    if (!/^image\/(png|jpe?g|gif|webp)$/.test(f.type)) return toast('Image PNG, JPEG, GIF ou WebP uniquement', 'error');
    setImg((i) => (i ? { ...i, busy: true } : i));
    try {
      const r = await uploadFile(f, f.name);
      setImg((i) => (i ? { ...i, src: site + r.url, busy: false } : i));
    } catch (e: any) {
      toast(e.message, 'error');
      setImg((i) => (i ? { ...i, busy: false } : i));
    }
  };

  const insertImage = () => {
    if (!img) return;
    if (!okUrl(img.src)) return toast("Choisissez une image ou collez son adresse (https://…)", 'error');
    if (img.link.trim() && img.link.trim() !== 'https://' && !okUrl(img.link)) return toast('Le lien doit commencer par https://', 'error');
    const w = img.width === 'full' ? '100%' : `${img.width}px`;
    // Attribut width en plus du style : Gmail (surtout sur téléphone) ignore la largeur du style.
    const attr = img.width === 'full' ? '100%' : img.width;
    const tag = `<img src="${esc(img.src.trim())}" alt="" width="${attr}" style="max-width: 100%; width: ${w}; height: auto; border-radius: 8px">`;
    const withLink = img.link.trim() && img.link.trim() !== 'https://' ? `<a href="${esc(img.link.trim())}">${tag}</a>` : tag;
    restore();
    ensureBlock();
    document.execCommand('insertHTML', false, withLink);
    setImg(null);
    refresh();
  };

  const groups: Cmd[][] = [
    [
      { icon: 'bold', title: 'Gras', run: () => exec('bold'), state: 'bold' },
      { icon: 'italic', title: 'Italique', run: () => exec('italic'), state: 'italic' },
      { icon: 'underline', title: 'Souligné', run: () => exec('underline'), state: 'underline' },
      { icon: 'strike', title: 'Barré', run: () => exec('strikeThrough'), state: 'strikeThrough' },
    ],
    [
      { icon: 'alignLeft', title: 'Aligner à gauche', run: () => exec('justifyLeft'), state: 'justifyLeft' },
      { icon: 'alignCenter', title: 'Centrer', run: () => exec('justifyCenter'), state: 'justifyCenter' },
      { icon: 'alignRight', title: 'Aligner à droite', run: () => exec('justifyRight'), state: 'justifyRight' },
    ],
    [
      { icon: 'list', title: 'Liste à puces', run: () => exec('insertUnorderedList'), state: 'insertUnorderedList' },
      { icon: 'listOrdered', title: 'Liste numérotée', run: () => exec('insertOrderedList'), state: 'insertOrderedList' },
      { icon: 'link', title: 'Lien sur le texte sélectionné', run: () => void link() },
      { icon: 'image', title: 'Ajouter une image', run: () => setImg({ src: '', link: 'https://', width: 'full', busy: false }) },
      { icon: 'clearFormat', title: 'Retirer la mise en forme', run: () => exec('removeFormat') },
    ],
  ];

  const send = async () => {
    if (!audience?.count) return;
    const ok = await uiConfirm(`Envoyer « ${subject.trim()} » à ${audience.count} personne(s) ? L'envoi ne peut pas être annulé.`);
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api<{ sent: number; failed: number; error?: string }>('/admin/mail/broadcast', { body: { subject: subject.trim(), html: ed.current?.innerHTML ?? '' } });
      if (r.failed) toast(`${r.sent} envoyé(s), ${r.failed} en échec${r.error ? ` : ${r.error}` : ''}`, 'error');
      else {
        toast(`E-mail envoyé à ${r.sent} personne(s)`);
        setSubject('');
        if (ed.current) ed.current.innerHTML = '';
        refresh();
      }
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h2>E-mails d'information</h2>
      <p className="hint">
        Envoyé seulement aux personnes qui ont vérifié leur adresse et accepté les e-mails dans Paramètres, Compte.
        Chaque e-mail contient un lien de désinscription.
      </p>
      <div className="row mail-audience">
        <Ic n="users" />
        {audience ? <b>{audience.count} destinataire(s)</b> : <span className="hint">Chargement…</span>}
        {audience && !audience.enabled && <span className="field-error">L'envoi d'e-mails n'est pas configuré sur le serveur</span>}
      </div>

      <div className="col card mail-compose">
        <label className="field-label" htmlFor="mail-subject">Objet</label>
        <input id="mail-subject" maxLength={150} placeholder="Ex. : Nouveautés de Zouplin" value={subject} onChange={(e) => setSubject(e.target.value)} />

        <span className="field-label">Message</span>
        <div className="mail-toolbar" role="toolbar" aria-label="Mise en forme">
          <div className="mail-tool-group sizes" aria-label="Taille du texte">
            {SIZES.map(([v, l, t]) => (
              <button
                key={v}
                type="button"
                title={t}
                aria-label={t}
                aria-pressed={size === v}
                className={`size-${v}${size === v ? ' on' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => exec('fontSize', v)}
              >
                {l}
              </button>
            ))}
          </div>
          {groups.map((g, i) => (
            <div key={i} className="mail-tool-group">
              {g.map((c) => (
                <button
                  key={c.title}
                  type="button"
                  title={c.title}
                  aria-label={c.title}
                  aria-pressed={c.state ? !!active[c.state] : undefined}
                  className={c.state && active[c.state] ? 'on' : ''}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={c.run}
                >
                  <Ic n={c.icon} />
                </button>
              ))}
            </div>
          ))}
        </div>
        {img && (
          <div className="mail-image-panel">
            <b><Ic n="image" /> Ajouter une image</b>
            <div className="row">
              <button type="button" disabled={img.busy} onClick={() => fileRef.current?.click()}>
                <Ic n="upload" /> {img.busy ? 'Envoi…' : 'Depuis mon appareil'}
              </button>
              <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={(e) => { void pickFile(e.target.files?.[0]); e.target.value = ''; }} />
              <span className="hint">ou</span>
              <input className="grow" placeholder="Adresse de l'image (https://…)" value={img.src} onChange={(e) => setImg({ ...img, src: e.target.value })} />
            </div>
            {okUrl(img.src) && <img className="mail-image-thumb" src={img.src} alt="" />}
            <label className="col">
              <span className="field-label"><Ic n="link" /> Lien quand on clique sur l'image (facultatif)</span>
              <input value={img.link} onChange={(e) => setImg({ ...img, link: e.target.value })} />
            </label>
            <div className="row">
              <span className="field-label">Largeur</span>
              {[['200', 'Petite'], ['360', 'Moyenne'], ['full', 'Toute la largeur']].map(([v, l]) => (
                <button key={v} type="button" className={img.width === v ? 'on' : ''} aria-pressed={img.width === v} onClick={() => setImg({ ...img, width: v })}>{l}</button>
              ))}
              <span className="grow" />
              <button type="button" onClick={() => setImg(null)}>Annuler</button>
              <button type="button" className="primary" disabled={img.busy || !okUrl(img.src)} onClick={insertImage}>Insérer</button>
            </div>
          </div>
        )}
        <p className="hint mail-hint">Pour un lien : sélectionnez le texte (ou l'image) puis appuyez sur le bouton lien.</p>
        <div
          ref={ed}
          className={`mail-editor${empty ? ' is-empty' : ''}`}
          contentEditable
          suppressContentEditableWarning
          data-placeholder="Écrivez votre message…"
          onFocus={ensureBlock}
          onInput={refresh}
          onKeyUp={refresh}
          onMouseUp={refresh}
        />

        <div className="row">
          <button type="button" onClick={() => setPreview((p) => !p)}><Ic n="eye" /> {preview ? "Masquer l'aperçu" : 'Aperçu'}</button>
          <span className="grow" />
          <button className="primary" disabled={busy || !subject.trim() || empty || !audience?.count || !audience.enabled} onClick={() => void send()}>
            <Ic n="send" /> {busy ? 'Envoi…' : `Envoyer${audience?.count ? ` à ${audience.count}` : ''}`}
          </button>
        </div>
      </div>

      {preview && (
        <div className="mail-preview">
          <div className="mail-preview-card">
            <div className="mail-preview-brand">Zouplin</div>
            <div className="mail-preview-subject">{subject || 'Objet'}</div>
            {/* Aperçu local du contenu écrit par le fondateur lui-même ; le serveur le nettoie avant l'envoi. */}
            <div className="mail-preview-body" dangerouslySetInnerHTML={{ __html: html }} />
            <div className="mail-preview-foot">
              <span className="mail-preview-btn">Ouvrir Zouplin</span>
              <small>Se désinscrire</small>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
