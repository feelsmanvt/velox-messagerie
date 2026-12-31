// Service worker Zouplin : notifications Web Push quand aucun onglet n'est ouvert.
// Le serveur n'envoie jamais le contenu chiffré : seulement un titre et un aperçu
// (uniquement si l'utilisateur a activé les aperçus).

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// ------------------------------------------------------------------ Hors ligne
// Le réseau passe toujours en premier : ces copies (préparées par lib/offline.ts) ne servent que s'il
// ne répond pas. Rien n'est jamais gardé ici pour /api.

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api')) return;
  const page = req.mode === 'navigate' && (url.pathname === '/' || url.pathname.startsWith('/invite/'));
  const file = url.pathname.startsWith('/assets/') || url.pathname === '/logo.svg' || url.pathname === '/favicon.svg';
  const image = url.pathname.startsWith('/media/') && !req.headers.has('range') && (req.destination === 'image' || req.destination === '');
  if (!page && !file && !image) return;
  e.respondWith(
    fetch(req).catch(async (err) => {
      const name = image ? 'velox-offline-img' : 'velox-shell';
      const hit = (await caches.has(name)) && (await (await caches.open(name)).match(page ? '/' : url.pathname));
      if (hit) return hit;
      throw err;
    }),
  );
});

// ------------------------------------------------------------------ Déchiffrement local
// Le serveur joint l'enveloppe chiffrée du message (illisible pour lui). Le service worker la
// déchiffre avec la clé privée de l'appareil, conservée dans IndexedDB (non extractible).

const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function identity() {
  return new Promise((resolve) => {
    const req = indexedDB.open('velox-keys', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('keys');
    req.onerror = () => resolve(null);
    req.onsuccess = () => {
      try {
        const r = req.result.transaction('keys').objectStore('keys').get('identity');
        r.onsuccess = () => resolve(r.result || null);
        r.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    };
  });
}

function plain(text) {
  return String(text)
    .replace(/<@!?(\d+)>/g, '@$1')
    .replace(/<a?:(\w+):\d+>/g, ':$1:')
    .replace(/\|\|[\s\S]*?\|\|/g, '▒▒▒')
    .replace(/[*_~`>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

async function decryptPreview(e) {
  const id = await identity();
  if (!id || !id.privateKey || id.userId !== e.recipient || !e.key) return null;
  const subtle = crypto.subtle;
  const pub = await subtle.importKey('jwk', JSON.parse(e.sender_jwk), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await subtle.deriveKey({ name: 'ECDH', public: pub }, id.privateKey, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const raw = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(e.key.iv) }, shared, unb64(e.key.k));
  const msgKey = await subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(e.iv) }, msgKey, unb64(e.ct));
  const payload = JSON.parse(new TextDecoder().decode(pt));
  if (payload.text && payload.text.trim()) return plain(payload.text);
  if (payload.attachments && payload.attachments.length) return '📎 Pièce jointe';
  return null;
}

self.addEventListener('push', (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch {
    d = { title: 'Zouplin', body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    (async () => {
      // Un onglet Zouplin visible gère déjà ses propres notifications.
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (!d.force && wins.some((w) => w.visibilityState === 'visible' && w.focused)) return;
      let body = d.body || '';
      if (d.e2ee) {
        try {
          body = (await decryptPreview(d.e2ee)) || body;
        } catch {
          /* clé absente ou verrouillée : on garde « Nouveau message privé » */
        }
      }
      await self.registration.showNotification(d.title || 'Zouplin', {
        body,
        tag: d.tag || undefined,
        renotify: !!d.tag,
        icon: d.icon || '/icon-192.png',
        badge: '/icon-192.png',
        requireInteraction: !!d.require_interaction,
        data: { channel_id: d.channel_id || 0, server_id: d.server_id || 0, kind: d.kind || '' },
      });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const win = wins[0];
      if (win) {
        await win.focus();
        win.postMessage({ type: 'velox-open', channel_id: data.channel_id, server_id: data.server_id });
      } else {
        const q = data.channel_id ? `/?open=${data.channel_id}&server=${data.server_id || 0}` : '/';
        await self.clients.openWindow(q);
      }
    })(),
  );
});
