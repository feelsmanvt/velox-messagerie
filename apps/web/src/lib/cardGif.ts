// Zouplin Identity : carte en GIF animé. Seules la photo et la bannière bougent, le reste de la carte est fixe.
// La carte est dessinée une fois avec l'image en noir, une fois en blanc et une fois sans elle : on en déduit
// ce que chaque pixel montre de l'image, donc on peut y placer toutes les étapes de l'animation sans tout redessiner.
import { applyPalette, GIFEncoder, quantize } from 'gifenc';

const STEP = 80; // durée d'une étape, en ms
const MAX = 5000; // durée maximale de la boucle, en ms
const CLEAR = 255; // couleur réservée à la transparence

type Anim = { frames: ImageBitmap[]; ends: number[]; total: number };

/** Étapes d'une image animée (GIF, et WebP ou PNG animés si le navigateur sait les lire). `null` : image fixe. */
async function decode(url: string, side: number): Promise<Anim | null> {
  const r = await fetch(url);
  if (!r.ok) return null;
  const blob = await r.blob();
  const data = await blob.arrayBuffer();
  const a: Anim = { frames: [], ends: [], total: 0 };
  const push = async (src: ImageBitmapSource, w: number, h: number, ms: number) => {
    const k = Math.min(1, side / Math.max(w, h));
    a.frames.push(await createImageBitmap(src, { resizeWidth: Math.max(1, Math.round(w * k)), resizeHeight: Math.max(1, Math.round(h * k)), resizeQuality: 'medium' }));
    // Comme les navigateurs : une étape sans durée dure 100 ms.
    a.total += ms > 10 ? ms : 100;
    a.ends.push(a.total);
  };
  const Decoder = (window as any).ImageDecoder;
  if (Decoder && (await Decoder.isTypeSupported(blob.type))) {
    const d = new Decoder({ data, type: blob.type });
    await d.tracks.ready;
    await d.completed;
    const n = d.tracks.selectedTrack?.frameCount ?? 1;
    for (let i = 0; n > 1 && i < n && a.total < MAX; i++) {
      const { image } = await d.decode({ frameIndex: i });
      await push(image, image.displayWidth, image.displayHeight, (image.duration ?? 0) / 1000);
      image.close();
    }
    d.close();
  } else if (new TextDecoder('latin1').decode(data.slice(0, 4)) === 'GIF8') {
    const { decompressFrames, parseGIF } = await import('gifuct-js');
    const gif = parseGIF(data);
    const parts = decompressFrames(gif, true);
    const full = document.createElement('canvas');
    [full.width, full.height] = [gif.lsd.width, gif.lsd.height];
    const g = full.getContext('2d', { willReadFrequently: true })!;
    const part = document.createElement('canvas');
    for (let i = 0; parts.length > 1 && i < parts.length && a.total < MAX; i++) {
      const { dims: b, patch, delay, disposalType } = parts[i];
      const before = disposalType === 3 ? g.getImageData(0, 0, full.width, full.height) : null;
      [part.width, part.height] = [b.width, b.height];
      part.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(patch), b.width, b.height), 0, 0);
      g.drawImage(part, b.left, b.top);
      await push(full, full.width, full.height, delay);
      if (before) g.putImageData(before, 0, 0);
      else if (disposalType === 2) g.clearRect(b.left, b.top, b.width, b.height);
    }
  }
  return a.frames.length > 1 ? a : null;
}

const dot = (color: string | null) => {
  const c = document.createElement('canvas');
  c.width = c.height = 2;
  if (color) { const g = c.getContext('2d')!; g.fillStyle = color; g.fillRect(0, 0, 2, 2); }
  return c.toDataURL();
};

/** `render` dessine la carte en remplaçant certaines images (par leur rang) ; `sources` : les images de la carte. */
export async function buildGif(render: (swap: Record<number, string>) => Promise<HTMLCanvasElement>, sources: string[], side: number, progress?: (p: number) => void): Promise<{ blob: Blob; animated: boolean }> {
  const found: { at: number; anim: Anim }[] = [];
  for (const [at, src] of sources.entries()) {
    const anim = await decode(src, side).catch(() => null);
    if (anim) found.push({ at, anim });
  }
  const swap = (color: (i: number) => string | null) => Object.fromEntries(found.map((f, i) => [f.at, dot(color(i))]));
  const base = await render(swap(() => null));
  const { width: w, height: h } = base;
  const read = (c: HTMLCanvasElement) => c.getContext('2d')!.getImageData(0, 0, w, h).data;
  const still = read(base);
  const black = found.length ? read(await render(swap(() => '#000'))) : still;

  // Pour chaque image animée : ses pixels visibles, leur force, et le rectangle qu'elle occupe.
  type Part = { anim: Anim; px: number[]; force: number[]; x0: number; y0: number; c: HTMLCanvasElement; g: CanvasRenderingContext2D };
  const parts: Part[] = [];
  for (const [i, f] of found.entries()) {
    const white = read(await render(swap((j) => (j === i ? '#fff' : '#000'))));
    const px: number[] = [], force: number[] = [];
    let [x0, y0, x1, y1] = [w, h, -1, -1];
    for (let p = 0; p < w * h; p++) {
      const m = (white[p * 4 + 1] - black[p * 4 + 1]) / 255;
      if (m <= 0.01) continue;
      px.push(p); force.push(m);
      const x = p % w, y = (p / w) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (!px.length) continue;
    const c = document.createElement('canvas');
    [c.width, c.height] = [x1 - x0 + 1, y1 - y0 + 1];
    parts.push({ anim: f.anim, px, force, x0, y0, c, g: c.getContext('2d', { willReadFrequently: true })! });
  }

  /** Étape à l'instant `t` : les pixels animés posés sur la carte fixe. */
  const out = new Uint8ClampedArray(still);
  const frame = (t: number) => {
    out.set(still);
    for (const s of parts) {
      const at = t % s.anim.total;
      const img = s.anim.frames[Math.max(0, s.anim.ends.findIndex((e) => at < e))];
      const [cw, ch] = [s.c.width, s.c.height];
      const k = Math.max(cw / img.width, ch / img.height);
      s.g.clearRect(0, 0, cw, ch);
      s.g.drawImage(img, (cw - img.width * k) / 2, (ch - img.height * k) / 2, img.width * k, img.height * k);
      const d = s.g.getImageData(0, 0, cw, ch).data;
      for (let n = 0; n < s.px.length; n++) {
        const p = s.px[n];
        const q = ((((p / w) | 0) - s.y0) * cw + (p % w) - s.x0) * 4;
        const a = d[q + 3] / 255;
        // Image transparente par endroits : la carte sans l'image se voit au travers.
        for (let e = 0; e < 3; e++) out[p * 4 + e] = still[p * 4 + e] * (1 - a) + a * (black[p * 4 + e] + s.force[n] * d[q + e]);
      }
    }
  };

  const total = parts.length ? Math.min(MAX, Math.max(...parts.map((s) => s.anim.total))) : STEP;
  const count = Math.max(1, Math.round(total / STEP));

  // Une seule palette pour toute l'image, tirée de quelques étapes : les couleurs fixes ne scintillent pas.
  const samples = [0, 0.25, 0.5, 0.75].slice(0, parts.length ? 4 : 1);
  const mix = new Uint8ClampedArray(Math.ceil(w * h / 2) * 4 * samples.length);
  let o = 0;
  for (const s of samples) {
    frame(s * total);
    for (let p = 0; p < w * h; p += 2) if (still[p * 4 + 3] > 127) { mix.set(out.subarray(p * 4, p * 4 + 3), o); mix[o + 3] = 255; o += 4; }
  }
  const palette = quantize(mix.slice(0, o), 255, { format: 'rgb565' });
  while (palette.length < 256) palette.push([0, 0, 0]);
  const colors = palette.slice(0, 255);

  const gif = GIFEncoder();
  let last: Uint8Array | null = null;
  for (let i = 0; i < count; i++) {
    frame(i * STEP);
    const now = applyPalette(out, colors, 'rgb565');
    const index = new Uint8Array(now.length);
    // Seuls les pixels qui changent sont écrits : le fichier est bien plus léger.
    for (let p = 0; p < now.length; p++) index[p] = still[p * 4 + 3] <= 127 || (last && last[p] === now[p]) ? CLEAR : now[p];
    gif.writeFrame(index, w, h, { ...(i ? {} : { palette, repeat: 0 }), delay: STEP, transparent: true, transparentIndex: CLEAR, dispose: 1 });
    last = now;
    progress?.((i + 1) / count);
    await new Promise((r) => setTimeout(r));
  }
  gif.finish();
  found.forEach((f) => f.anim.frames.forEach((b) => b.close()));
  return { blob: new Blob([gif.bytes()], { type: 'image/gif' }), animated: parts.length > 0 };
}
