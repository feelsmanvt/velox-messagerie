// Fenêtres de confirmation et de saisie Zouplin, centrées à l'écran : remplacent confirm() et
// prompt() du navigateur (bandeau « … indique » en haut de la fenêtre, différent selon l'appareil).
// Construites en DOM pur pour s'ouvrir par-dessus n'importe quelle modale React.

type Opts = { ok?: string; cancel?: string; danger?: boolean; title?: string; /** Textes tout prêts : un clic remplit le champ. */ chips?: { label: string; text: string }[] };

function open(message: string, opts: Opts, input?: { value: string; placeholder?: string }): Promise<string | null> {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-backdrop ui-dialog-backdrop';
    const box = document.createElement('div');
    box.className = 'modal ui-dialog';
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-modal', 'true');
    if (opts.title) {
      const h = document.createElement('h2');
      h.textContent = opts.title;
      box.appendChild(h);
    }
    const p = document.createElement('p');
    p.textContent = message;
    box.appendChild(p);
    let field: HTMLInputElement | null = null;
    if (input) {
      field = document.createElement('input');
      field.value = input.value;
      field.placeholder = input.placeholder ?? '';
      field.maxLength = 500;
      if (opts.chips?.length) {
        const chips = document.createElement('div');
        chips.className = 'vx-chips';
        for (const c of opts.chips) {
          const b = document.createElement('button');
          b.type = 'button';
          b.translate = false;
          b.textContent = c.label;
          b.onclick = () => {
            chips.querySelectorAll('.on').forEach((x) => x.classList.remove('on'));
            b.classList.add('on');
            field!.value = c.text;
            field!.focus();
          };
          chips.appendChild(b);
        }
        box.appendChild(chips);
      }
      box.appendChild(field);
    }
    const row = document.createElement('div');
    row.className = 'ui-dialog-actions';
    const cancel = document.createElement('button');
    cancel.textContent = opts.cancel ?? 'Annuler';
    const ok = document.createElement('button');
    ok.className = opts.danger ? 'danger' : 'primary';
    ok.textContent = opts.ok ?? 'Confirmer';
    row.append(cancel, ok);
    box.appendChild(row);
    back.appendChild(box);
    document.body.appendChild(back);

    const done = (v: string | null) => {
      document.removeEventListener('keydown', key, true);
      back.remove();
      resolve(v);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        done(null);
      } else if (e.key === 'Enter' && !(document.activeElement as HTMLElement)?.closest('.ui-dialog .vx-chips')) {
        e.preventDefault();
        e.stopPropagation();
        done(field ? field.value : '');
      }
    };
    document.addEventListener('keydown', key, true);
    cancel.onclick = () => done(null);
    ok.onclick = () => done(field ? field.value : '');
    back.onmousedown = (e) => e.target === back && done(null);
    (field ?? ok).focus();
  });
}

/** Demande une confirmation. Vrai si l'utilisateur valide. */
export async function uiConfirm(message: string, opts: Opts = {}): Promise<boolean> {
  const danger = opts.danger ?? /supprim|bann|expuls|bloqu|quitter|retirer|déconnect|irréversible|fermer/i.test(message);
  return (await open(message, { ...opts, danger })) !== null;
}

/** Demande un texte. Null si l'utilisateur annule. */
export function uiPrompt(message: string, value = '', opts: Opts = {}): Promise<string | null> {
  return open(message, { ok: 'Valider', ...opts }, { value });
}
