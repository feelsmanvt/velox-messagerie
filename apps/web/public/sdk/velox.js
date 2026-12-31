// velox.js — bibliothèque officielle des bots Zouplin (Node 22+, navigateur, Deno, Bun).
// Aucune dépendance. Documentation : https://chat.velox-panel.org/docs/bots.html
//
//   import { Bot } from './velox.js';
//   const bot = new Bot(process.env.VELOX_BOT_TOKEN);
//   bot.command({ name: 'ping', description: 'Répond pong' }, (i) => i.reply('pong 🏓'));
//   bot.on('MESSAGE_CREATE', (m) => { if (m.content === '!salut') bot.send(m.channel_id, 'Salut !'); });
//   bot.start();

export const VERSION = '1.0.0';

export class VeloxError extends Error {
  constructor(status, body) {
    super(body?.message || `Erreur HTTP ${status}`);
    this.status = status;
    this.code = body?.error;
    this.body = body;
  }
}

/** Une interaction reçue (commande, clic, réaction, formulaire), avec ses raccourcis de réponse. */
export class Interaction {
  constructor(bot, d) {
    Object.assign(this, d);
    this.bot = bot;
  }
  /** Répond dans le salon. `opts` : { components, ephemeral, mention_user }. */
  reply(content, opts = {}) {
    return this.bot.api('POST', `/interactions/${this.token}/reply`, { content, ...opts });
  }
  /** Répond en privé (seule la personne voit le message ; les boutons restent utilisables). */
  ephemeral(content, opts = {}) {
    return this.reply(content, { ...opts, ephemeral: true });
  }
  /** Modifie le message (ou le message éphémère) qui portait le bouton. */
  update(content, opts = {}) {
    return this.reply(content, { ...opts, update: true });
  }
  /** Ouvre une fenêtre de saisie : { id, title, fields: [{ id, label, style?, required?, placeholder?, value?, min_length?, max_length? }] }. */
  modal(modal) {
    return this.bot.api('POST', `/interactions/${this.token}/reply`, { modal });
  }
}

export class Bot {
  constructor(token, { base = 'https://chat.velox-panel.org', intents = { server_messages: true }, log = console } = {}) {
    if (!token) throw new Error('Jeton du bot manquant');
    this.token = token;
    this.base = base.replace(/\/$/, '');
    this.intents = intents;
    this.log = log;
    this.handlers = new Map();
    this.commands = [];
    this.serverCommands = new Map();
    this.handlersByCommand = new Map();
    this.handlersByComponent = [];
    this.handlersByModal = new Map();
    this.user = null;
    this.servers = [];
    this.ws = null;
    this.stopped = false;
    this.rate = null;
  }

  /** Node, Deno et Bun : lit VELOX_BOT_TOKEN (et VELOX_URL, facultatif) dans l'environnement, sinon dans le fichier .env. */
  static fromEnv(opts = {}) {
    const p = globalThis.process;
    try { p?.loadEnvFile?.('.env'); } catch { /* pas de fichier .env : variables déjà définies */ }
    const env = p?.env ?? {};
    return new Bot(env.VELOX_BOT_TOKEN, { ...(env.VELOX_URL ? { base: env.VELOX_URL } : {}), ...opts });
  }

  // ------------------------------------------------------------------ REST

  /** Appel brut à l'API. Attend et réessaie tout seul en cas de 429 (Retry-After). */
  async api(method, path, body, tries = 3) {
    const r = await fetch(`${this.base}/api${path}`, {
      method,
      headers: { Authorization: `Bot ${this.token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    this.rate = { limit: +r.headers.get('x-ratelimit-limit') || null, remaining: +r.headers.get('x-ratelimit-remaining'), resetAfter: +r.headers.get('x-ratelimit-reset-after') };
    if (r.status === 429 && tries > 0) {
      const wait = Number(r.headers.get('retry-after') || 2);
      await new Promise((ok) => setTimeout(ok, Math.min(wait, 60) * 1000));
      return this.api(method, path, body, tries - 1);
    }
    const text = await r.text();
    const data = text ? JSON.parse(text) : null;
    if (!r.ok) throw new VeloxError(r.status, data);
    return data;
  }

  send(channelId, content, opts = {}) {
    return this.api('POST', `/channels/${channelId}/messages`, { content, ...opts });
  }
  edit(channelId, messageId, content, opts = {}) {
    return this.api('PATCH', `/channels/${channelId}/messages/${messageId}`, { content, ...opts });
  }
  delete(channelId, messageId) {
    return this.api('DELETE', `/channels/${channelId}/messages/${messageId}`);
  }
  react(channelId, messageId, emoji) {
    return this.api('PUT', `/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`);
  }
  /** Message privé à une personne qui partage un serveur avec le bot. */
  async dm(userId, content, opts = {}) {
    const ch = await this.api('POST', '/channels/dm', { user_id: userId });
    return this.send(ch.id, content, opts);
  }
  /** Diffuse un son dans un salon vocal : { title, volume, loop, live }. */
  playAudio(channelId, url, opts = {}) {
    return this.api('POST', `/channels/${channelId}/audio`, { url, ...opts });
  }
  stopAudio(channelId) {
    return this.api('DELETE', `/channels/${channelId}/audio`);
  }

  // ------------------------------------------------------------------ Commandes et interactions

  /**
   * Déclare une commande et son gestionnaire.
   * def : { name, description, options?, type?: 'slash'|'message'|'user', permission?, server? }
   */
  command(def, handler) {
    const { server, ...cmd } = def;
    if (server) {
      if (!this.serverCommands.has(server)) this.serverCommands.set(server, []);
      this.serverCommands.get(server).push(cmd);
    } else this.commands.push(cmd);
    this.handlersByCommand.set(`${cmd.type ?? 'slash'}:${cmd.name}`, handler);
    return this;
  }
  /** Gestionnaire de bouton ou de menu : `id` est une chaîne ou une RegExp. */
  component(id, handler) {
    this.handlersByComponent.push([id, handler]);
    return this;
  }
  /** Gestionnaire de fenêtre de saisie (id de la fenêtre). */
  modalSubmit(id, handler) {
    this.handlersByModal.set(id, handler);
    return this;
  }
  /** Événement de la passerelle (READY, MESSAGE_CREATE, REACTION_ADD…), ou 'interaction' pour toutes les interactions. */
  on(event, handler) {
    if (!this.handlers.has(event)) this.handlers.set(event, []);
    this.handlers.get(event).push(handler);
    return this;
  }

  async syncCommands() {
    await this.api('PUT', '/bots/@me/commands', this.commands);
    for (const [sid, list] of this.serverCommands) await this.api('PUT', `/bots/@me/servers/${sid}/commands`, list);
  }

  async dispatchInteraction(d) {
    const i = new Interaction(this, d);
    await this.emit('interaction', i);
    let h;
    if (d.type === 'command') h = this.handlersByCommand.get(`${d.command_type ?? 'slash'}:${d.command}`);
    else if (d.type === 'component') h = this.handlersByComponent.find(([id]) => (id instanceof RegExp ? id.test(d.custom_id) : id === d.custom_id))?.[1];
    else if (d.type === 'modal') h = this.handlersByModal.get(d.custom_id);
    else if (d.type === 'reaction') return this.emit('reaction', i);
    if (h) await h(i);
  }

  async emit(event, d) {
    for (const h of this.handlers.get(event) ?? []) {
      try {
        await h(d);
      } catch (e) {
        this.log?.error?.(`[velox] erreur dans ${event} :`, e);
      }
    }
  }

  // ------------------------------------------------------------------ Passerelle

  /** Déclare les commandes puis se connecte (reconnexion automatique). */
  async start() {
    this.stopped = false;
    if (this.commands.length || this.serverCommands.size) await this.syncCommands();
    this.connect();
    return this;
  }
  stop() {
    this.stopped = true;
    this.ws?.close();
  }

  connect(delay = 1000) {
    const ws = new WebSocket(`${this.base.replace(/^http/, 'ws')}/api/ws`);
    this.ws = ws;
    let ping;
    ws.onopen = () => {
      ws.send(JSON.stringify({ op: 'IDENTIFY', d: { token: this.token, ...this.intents } }));
      ping = setInterval(() => ws.readyState === 1 && ws.send(JSON.stringify({ op: 'PING', d: {} })), 30_000);
    };
    ws.onmessage = async (e) => {
      const { t, d } = JSON.parse(typeof e.data === 'string' ? e.data : e.data.toString());
      if (!t) return;
      if (t === 'READY') {
        this.user = d.user;
        this.servers = d.servers ?? [];
        delay = 1000;
      }
      if (t === 'INTERACTION_CREATE') await this.dispatchInteraction(d);
      await this.emit(t, d);
    };
    ws.onclose = () => {
      clearInterval(ping);
      if (!this.stopped) setTimeout(() => this.connect(Math.min(delay * 2, 30_000)), delay);
    };
    ws.onerror = () => {};
  }
}

// ------------------------------------------------------------------ Bot sans connexion : adresse d'interactions

/** Vérifie la signature X-Velox-Signature d'une requête reçue (Node). */
export async function verifySignature(secret, timestamp, body, signature) {
  const { createHmac, timingSafeEqual } = await import('node:crypto');
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const want = Buffer.from(createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex'));
  const got = Buffer.from(String(signature).replace(/^sha256=/, ''));
  return want.length === got.length && timingSafeEqual(want, got);
}

export default Bot;
