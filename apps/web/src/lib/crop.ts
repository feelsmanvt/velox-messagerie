// Recadrage d'image avant envoi (photo de profil, bannière, icône de serveur).
// Fenêtre en DOM pur (comme lib/dialog.ts) : glisser pour déplacer, molette / curseur / pincement pour zoomer.
// Les GIF animés peuvent être gardés tels quels (le recadrage les rendrait fixes).

export type CropKind = 'avatar' | 'icon' | 'banner' | 'server-banner' | 'role';

const SHAPES: Record<CropKind, { w: number; h: number; round: boolean; title: string }> = {
  avatar: { w: 512, h: 512, round: true, title: 'Recadrer la photo de profil' },
  icon: { w: 512, h: 512, round: true, title: "Recadrer l'icône" },
  role: { w: 128, h: 128, round: false, title: "Recadrer l'icône du rôle" },
  banner: { w: 1500, h: 500, round: false, title: 'Recadrer la bannière' },
  'server-banner': { w: 1500, h: 500, round: false, title: 'Recadrer la bannière du serveur' },
};

/** Ouvre la fenêtre de recadrage. Renvoie le fichier recadré, le fichier d'origine (« Garder tel quel ») ou null (annulé). */
export function cropImage(file: File, kind: CropKind): Promise<File | null> {
  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') return Promise.resolve(file);
  const shape = SHAPES[kind];
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
    img.onload = () => build();
    img.src = url;

    function build() {
      const back = document.createElement('div');
      back.className = 'modal-backdrop ui-dialog-backdrop';
      const box = document.createElement('div');
      box.className = 'modal ui-dialog crop-dialog';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      const h = document.createElement('h2');
      h.textContent = shape.title;
      box.appendChild(h);

      // Zone d'aperçu : la fenêtre de recadrage garde les proportions finales.
      const viewW = Math.min(440, window.innerWidth - 64);
      const viewH = Math.round(viewW * (shape.h / shape.w));
      const stage = document.createElement('div');
      stage.className = 'crop-stage' + (shape.round ? ' round' : '');
      stage.style.width = viewW + 'px';
      stage.style.height = viewH + 'px';
      const pic = document.createElement('img');
      pic.src = url;
      pic.draggable = false;
      pic.alt = '';
      stage.appendChild(pic);
      const mask = document.createElement('div');
      mask.className = 'crop-mask';
      stage.appendChild(mask);
      box.appendChild(stage);

      const zoomRow = document.createElement('div');
      zoomRow.className = 'crop-zoom';
      zoomRow.textContent = 'Zoom';
      const zoom = document.createElement('input');
      zoom.type = 'range';
      zoom.min = '1';
      zoom.max = '4';
      zoom.step = '0.01';
      zoom.value = '1';
      zoom.setAttribute('aria-label', 'Zoom');
      zoomRow.appendChild(zoom);
      box.appendChild(zoomRow);

      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = file.type === 'image/gif'
        ? 'Glissez pour cadrer. Recadrer un GIF le rend fixe : gardez-le tel quel pour conserver l’animation.'
        : 'Glissez l’image pour la cadrer, zoomez avec le curseur ou la molette.';
      box.appendChild(hint);

      const row = document.createElement('div');
      row.className = 'row ui-dialog-actions';
      const keep = document.createElement('button');
      keep.textContent = 'Garder tel quel';
      const cancel = document.createElement('button');
      cancel.textContent = 'Annuler';
      const ok = document.createElement('button');
      ok.className = 'primary';
      ok.textContent = 'Recadrer';
      row.append(cancel, keep, ok);
      box.appendChild(row);
      back.appendChild(box);
      document.body.appendChild(back);

      // Échelle de base : l'image couvre toute la zone (comme background-size: cover).
      const base = Math.max(viewW / img.naturalWidth, viewH / img.naturalHeight);
      let scale = base;
      let x = (viewW - img.naturalWidth * scale) / 2;
      let y = (viewH - img.naturalHeight * scale) / 2;
      const clamp = () => {
        const w = img.naturalWidth * scale, hh = img.naturalHeight * scale;
        x = Math.min(0, Math.max(viewW - w, x));
        y = Math.min(0, Math.max(viewH - hh, y));
      };
      const draw = () => {
        clamp();
        pic.style.width = img.naturalWidth * scale + 'px';
        pic.style.height = img.naturalHeight * scale + 'px';
        pic.style.transform = `translate(${x}px, ${y}px)`;
      };
      const setZoom = (z: number, cx = viewW / 2, cy = viewH / 2) => {
        z = Math.min(4, Math.max(1, z));
        const next = base * z;
        // Zoom centré sur le point visé.
        x = cx - ((cx - x) * next) / scale;
        y = cy - ((cy - y) * next) / scale;
        scale = next;
        zoom.value = String(z);
        draw();
      };
      draw();

      const pointers = new Map<number, { x: number; y: number }>();
      let pinch = 0;
      stage.addEventListener('pointerdown', (e) => {
        stage.setPointerCapture(e.pointerId);
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pointers.size === 2) {
          const [a, b] = [...pointers.values()];
          pinch = Math.hypot(a.x - b.x, a.y - b.y);
        }
      });
      stage.addEventListener('pointermove', (e) => {
        const prev = pointers.get(e.pointerId);
        if (!prev) return;
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pointers.size === 2) {
          const [a, b] = [...pointers.values()];
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (pinch) setZoom((scale / base) * (d / pinch));
          pinch = d;
          return;
        }
        x += e.clientX - prev.x;
        y += e.clientY - prev.y;
        draw();
      });
      const up = (e: PointerEvent) => { pointers.delete(e.pointerId); if (pointers.size < 2) pinch = 0; };
      stage.addEventListener('pointerup', up);
      stage.addEventListener('pointercancel', up);
      stage.addEventListener('wheel', (e) => {
        e.preventDefault();
        const r = stage.getBoundingClientRect();
        setZoom((scale / base) * (e.deltaY < 0 ? 1.1 : 1 / 1.1), e.clientX - r.left, e.clientY - r.top);
      }, { passive: false });
      zoom.addEventListener('input', () => setZoom(Number(zoom.value)));

      const close = (v: File | null) => {
        back.remove();
        document.removeEventListener('keydown', onKey, true);
        URL.revokeObjectURL(url);
        resolve(v);
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') { e.stopPropagation(); close(null); }
        if (e.key === 'Enter') { e.preventDefault(); ok.click(); }
      };
      document.addEventListener('keydown', onKey, true);
      cancel.onclick = () => close(null);
      keep.onclick = () => close(file);
      back.addEventListener('mousedown', (e) => { if (e.target === back) close(null); });
      ok.onclick = () => {
        const c = document.createElement('canvas');
        c.width = shape.w;
        c.height = shape.h;
        const ctx = c.getContext('2d');
        if (!ctx) return close(file);
        ctx.imageSmoothingQuality = 'high';
        // Zone visible (en pixels de l'image d'origine).
        const sx = -x / scale, sy = -y / scale, sw = viewW / scale, sh = viewH / scale;
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, shape.w, shape.h);
        const type = file.type === 'image/png' ? 'image/png' : 'image/webp';
        c.toBlob((blob) => {
          if (!blob) return close(file);
          const name = file.name.replace(/\.[^.]+$/, '') + (type === 'image/png' ? '.png' : '.webp');
          close(new File([blob], name, { type }));
        }, type, 0.92);
      };
      ok.focus();
    }
  });
}

/** Choisit une image, la recadre puis renvoie le fichier prêt à envoyer (null si annulé). */
export function pickAndCrop(kind: CropKind, accept = 'image/png,image/jpeg,image/gif,image/webp'): Promise<File | null> {
  return new Promise((resolve) => {
    const i = document.createElement('input');
    i.type = 'file';
    i.accept = accept;
    i.onchange = async () => {
      const f = i.files?.[0];
      resolve(f ? await cropImage(f, kind) : null);
    };
    i.click();
  });
}
