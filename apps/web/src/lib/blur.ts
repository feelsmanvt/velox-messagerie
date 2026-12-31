// Arrière-plan de la caméra : flou ou image. Tout est calculé sur l'appareil avec MediaPipe
// (Apache-2.0), dont les fichiers viennent du site Zouplin : aucune image ne sort de l'appareil.
export type Bg = 'none' | 'light' | 'strong' | 'studio' | 'lake' | 'mine';
export const BACKGROUNDS: [Bg, string][] = [['none', 'Aucun'], ['light', 'Flou léger'], ['strong', 'Flou fort'], ['studio', 'Studio'], ['lake', 'Lac'], ['mine', 'Mon image']];

const KEY = 'velox.bg', IMG = 'velox.bg.image';
export const savedBg = (): Bg => { const v = localStorage.getItem(KEY) as Bg; return BACKGROUNDS.some(([k]) => k === v) && (v !== 'mine' || myImage()) ? v : 'none'; };
export const saveBg = (b: Bg) => localStorage.setItem(KEY, b);
export const myImage = () => localStorage.getItem(IMG);
/** Image choisie : réduite, puis gardée seulement sur cet appareil. */
export async function setMyImage(file: File) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  localStorage.setItem(IMG, c.toDataURL('image/jpeg', 0.82));
  scenes.delete('mine');
}

/** Le téléphone ou le navigateur sait-il le faire ? Les appareils trop lents ne voient pas le bouton. */
export const canBlur = () => typeof WebAssembly === 'object' && typeof HTMLCanvasElement.prototype.captureStream === 'function' && 'filter' in CanvasRenderingContext2D.prototype && (navigator.hardwareConcurrency ?? 4) >= 4;

type Segmenter = { setOptions(o: object): void; onResults(f: (r: { segmentationMask: CanvasImageSource }) => void): void; send(i: { image: HTMLVideoElement }): Promise<void>; initialize(): Promise<void>; close(): Promise<void> };
const BASE = import.meta.env.BASE_URL + 'mediapipe/';
let script: Promise<void> | null = null;
function load(): Promise<void> {
  return (script ??= new Promise<void>((ok, no) => {
    const s = document.createElement('script');
    s.src = BASE + 'selfie_segmentation.js';
    s.onload = () => ok();
    s.onerror = () => { script = null; s.remove(); no(new Error("L'arrière-plan n'est pas disponible dans cette version de Zouplin")); };
    document.head.append(s);
  }));
}

/** Décors dessinés ici : aucun fichier à télécharger. */
const scenes = new Map<string, Promise<CanvasImageSource & { width: number; height: number }>>();
export function scene(b: Bg) {
  let p = scenes.get(b);
  if (!p) {
    p = (async () => {
      if (b === 'mine') { const i = new Image(); i.src = myImage() ?? ''; await i.decode(); return i; }
      const c = document.createElement('canvas');
      c.width = 1280; c.height = 720;
      const x = c.getContext('2d')!;
      const box = (color: string, y: number, h: number) => { x.fillStyle = color; x.fillRect(0, y, 1280, h); };
      if (b === 'lake') {
        box('#0f4c5c', 0, 400); box('#0a2a3a', 400, 320);
        x.fillStyle = '#e9d8a6'; x.beginPath(); x.arc(930, 220, 62, 0, 7); x.fill();
        x.fillStyle = '#0b3440'; x.beginPath(); x.moveTo(0, 400); x.lineTo(260, 210); x.lineTo(470, 330); x.lineTo(690, 170); x.lineTo(1010, 340); x.lineTo(1280, 240); x.lineTo(1280, 400); x.fill();
      } else {
        box('#3a3a40', 0, 540); box('#2a2a2f', 540, 180);
        x.fillStyle = '#46464d'; x.beginPath(); x.ellipse(640, 300, 430, 260, 0, 0, 7); x.fill();
      }
      return c;
    })();
    p.catch(() => scenes.delete(b));
    scenes.set(b, p);
  }
  return p;
}

export type Dressed = { stream: MediaStream; set(b: Bg): Promise<void>; stop(): void };
/** Remplace l'arrière-plan d'une caméra. `onSlow` : l'appareil ralentit, passage au flou léger. */
export async function dressCamera(cam: MediaStream, bg: Bg, onSlow: () => void): Promise<Dressed> {
  await load();
  const seg: Segmenter = new (window as any).SelfieSegmentation({ locateFile: (f: string) => BASE + f });
  seg.setOptions({ modelSelection: 1, selfieMode: false });
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.srcObject = cam;
  const out = document.createElement('canvas');
  const x = out.getContext('2d')!;
  let mode = bg, back = null as Awaited<ReturnType<typeof scene>> | null, dead = false, gap = 33;
  const cover = () => {
    const k = Math.max(out.width / back!.width, out.height / back!.height);
    x.drawImage(back!, (out.width - back!.width * k) / 2, (out.height - back!.height * k) / 2, back!.width * k, back!.height * k);
  };
  seg.onResults((r) => {
    if (dead || !video.videoWidth) return;
    if (out.width !== video.videoWidth || out.height !== video.videoHeight) { out.width = video.videoWidth; out.height = video.videoHeight; }
    x.save();
    x.globalCompositeOperation = 'copy';
    x.filter = 'blur(3px)'; // contour adouci
    x.drawImage(r.segmentationMask, 0, 0, out.width, out.height);
    x.filter = 'none';
    x.globalCompositeOperation = 'source-in';
    x.drawImage(video, 0, 0, out.width, out.height);
    x.globalCompositeOperation = 'destination-over';
    if (back) cover();
    else {
      // Un peu plus grand que l'image : sinon le flou assombrit les bords.
      const b = Math.round(out.height * (mode === 'light' ? 0.012 : 0.04)), m = b * 2.5;
      x.filter = `blur(${b}px)`;
      x.drawImage(video, -m, -m, out.width + m * 2, out.height + m * 2);
    }
    x.restore();
  });
  const set = async (b: Bg) => { back = b === 'light' || b === 'strong' || b === 'none' ? null : await scene(b); mode = b; };
  const stop = () => { dead = true; video.srcObject = null; out.width = 1; void seg.close().catch(() => {}); };
  try {
    await Promise.all([set(bg), video.play(), seg.initialize()]);
    await seg.send({ image: video });
  } catch (e) { stop(); throw e; }
  let slow = 0, n = 0;
  const loop = async () => {
    if (dead) return;
    const t = performance.now();
    try { await seg.send({ image: video }); } catch { /* image perdue : la suivante la remplace */ }
    const ms = performance.now() - t;
    // Plus de 70 ms par image pendant deux secondes : flou léger et moins d'images.
    slow = ms > 70 ? slow + 1 : Math.max(0, slow - 1);
    if (++n > 30 && slow > 25 && gap === 33) { gap = 66; slow = 0; if (mode !== 'light') { void set('light'); onSlow(); } }
    setTimeout(loop, Math.max(4, gap - ms));
  };
  void loop();
  return { stream: out.captureStream(30), set, stop };
}
