"""velox.py — bibliothèque officielle des bots Zouplin pour Python 3.9+.

Dépendance unique : `pip install websockets` (la partie REST n'utilise que la bibliothèque standard).
Documentation : https://chat.velox-panel.org/docs/bots.html

    import os
    from velox import Bot

    bot = Bot(os.environ["VELOX_BOT_TOKEN"])

    @bot.command("ping", "Répond pong")
    async def ping(i):
        await i.reply("pong 🏓")

    @bot.on("MESSAGE_CREATE")
    async def message(m):
        if m["content"] == "!salut":
            await bot.send(m["channel_id"], "Salut !")

    bot.run()
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Awaitable, Callable, Optional

VERSION = "1.0.0"
Handler = Callable[..., Awaitable[Any]]


class VeloxError(Exception):
    def __init__(self, status: int, body: Any):
        super().__init__((body or {}).get("message") if isinstance(body, dict) else f"Erreur HTTP {status}")
        self.status = status
        self.body = body
        self.code = body.get("error") if isinstance(body, dict) else None


class Interaction(dict):
    """Interaction reçue (commande, clic, réaction, formulaire) avec ses raccourcis de réponse."""

    def __init__(self, bot: "Bot", d: dict):
        super().__init__(d)
        self.bot = bot

    def __getattr__(self, k):
        try:
            return self[k]
        except KeyError as e:
            raise AttributeError(k) from e

    async def reply(self, content: str = "", **opts):
        """opts : components, ephemeral, mention_user, update."""
        return await self.bot.api("POST", f"/interactions/{self['token']}/reply", {"content": content, **opts})

    async def ephemeral(self, content: str = "", **opts):
        return await self.reply(content, ephemeral=True, **opts)

    async def update(self, content: str = "", **opts):
        return await self.reply(content, update=True, **opts)

    async def modal(self, id: str, title: str, fields: list):
        """fields : [{"id", "label", "style": "short"|"paragraph", "required", "placeholder", "value", "min_length", "max_length"}]"""
        return await self.bot.api("POST", f"/interactions/{self['token']}/reply", {"modal": {"id": id, "title": title, "fields": fields}})


class Bot:
    def __init__(self, token: str, base: str = "https://chat.velox-panel.org", server_messages: bool = True):
        if not token:
            raise ValueError("Jeton du bot manquant")
        self.token = token
        self.base = base.rstrip("/")
        self.server_messages = server_messages
        self.user: Optional[dict] = None
        self.servers: list = []
        self.rate: dict = {}
        self._handlers: dict[str, list[Handler]] = {}
        self._commands: list[dict] = []
        self._server_commands: dict[int, list[dict]] = {}
        self._by_command: dict[str, Handler] = {}
        self._by_component: list[tuple[Any, Handler]] = []
        self._by_modal: dict[str, Handler] = {}

    @classmethod
    def from_env(cls, path: str = ".env", **opts) -> "Bot":
        """Lit VELOX_BOT_TOKEN (et VELOX_URL, facultatif) dans l'environnement, sinon dans le fichier .env."""
        import os

        env: dict[str, str] = {}
        try:
            with open(path, encoding="utf-8") as f:
                for line in f:
                    k, sep, v = line.strip().partition("=")
                    if sep and not k.startswith("#"):
                        env[k.strip()] = v.strip().strip("\"'")
        except OSError:
            pass
        get = lambda k: os.environ.get(k) or env.get(k) or ""
        if get("VELOX_URL"):
            opts.setdefault("base", get("VELOX_URL"))
        return cls(get("VELOX_BOT_TOKEN"), **opts)

    # ------------------------------------------------------------ REST

    def _request(self, method: str, path: str, body: Any = None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(f"{self.base}/api{path}", data=data, method=method)
        req.add_header("Authorization", f"Bot {self.token}")
        req.add_header("User-Agent", f"velox.py/{VERSION}")
        if data is not None:
            req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return r.status, dict(r.headers), r.read().decode()
        except urllib.error.HTTPError as e:
            return e.code, dict(e.headers), e.read().decode()

    async def api(self, method: str, path: str, body: Any = None, tries: int = 3):
        """Appel brut à l'API ; attend et réessaie tout seul en cas de 429 (Retry-After)."""
        status, headers, text = await asyncio.to_thread(self._request, method, path, body)
        h = {k.lower(): v for k, v in headers.items()}
        self.rate = {k: h.get(f"x-ratelimit-{k}") for k in ("limit", "remaining", "reset-after", "scope")}
        if status == 429 and tries > 0:
            await asyncio.sleep(min(float(h.get("retry-after", 2)), 60))
            return await self.api(method, path, body, tries - 1)
        data = json.loads(text) if text else None
        if status >= 400:
            raise VeloxError(status, data)
        return data

    async def send(self, channel_id: int, content: str = "", **opts):
        return await self.api("POST", f"/channels/{channel_id}/messages", {"content": content, **opts})

    async def edit(self, channel_id: int, message_id: int, content: str = "", **opts):
        return await self.api("PATCH", f"/channels/{channel_id}/messages/{message_id}", {"content": content, **opts})

    async def delete(self, channel_id: int, message_id: int):
        return await self.api("DELETE", f"/channels/{channel_id}/messages/{message_id}")

    async def react(self, channel_id: int, message_id: int, emoji: str):
        return await self.api("PUT", f"/channels/{channel_id}/messages/{message_id}/reactions/{urllib.parse.quote(emoji)}")

    async def dm(self, user_id: int, content: str = "", **opts):
        ch = await self.api("POST", "/channels/dm", {"user_id": user_id})
        return await self.send(ch["id"], content, **opts)

    async def play_audio(self, channel_id: int, url: str, **opts):
        """opts : title, volume (0 à 1), loop, live."""
        return await self.api("POST", f"/channels/{channel_id}/audio", {"url": url, **opts})

    async def stop_audio(self, channel_id: int):
        return await self.api("DELETE", f"/channels/{channel_id}/audio")

    # ------------------------------------------------------------ Commandes et événements

    def command(self, name: str, description: str = "", options: Optional[list] = None, type: str = "slash",
                permission: Optional[str] = None, server: Optional[int] = None):
        """Décorateur : déclare une commande (slash, message ou user) et son gestionnaire."""
        def deco(fn: Handler):
            cmd = {"name": name, "description": description, "options": options or [], "type": type}
            if permission:
                cmd["permission"] = permission
            (self._server_commands.setdefault(server, []) if server else self._commands).append(cmd)
            self._by_command[f"{type}:{name}"] = fn
            return fn
        return deco

    def component(self, custom_id):
        """Décorateur : bouton ou menu (chaîne exacte ou expression régulière compilée)."""
        def deco(fn: Handler):
            self._by_component.append((custom_id, fn))
            return fn
        return deco

    def modal_submit(self, modal_id: str):
        def deco(fn: Handler):
            self._by_modal[modal_id] = fn
            return fn
        return deco

    def on(self, event: str):
        """Décorateur : événement de la passerelle (READY, MESSAGE_CREATE…), « interaction » ou « reaction »."""
        def deco(fn: Handler):
            self._handlers.setdefault(event, []).append(fn)
            return fn
        return deco

    async def _emit(self, event: str, d: Any):
        for h in self._handlers.get(event, []):
            try:
                await h(d)
            except Exception as e:  # noqa: BLE001
                print(f"[velox] erreur dans {event} : {e!r}")

    async def _interaction(self, d: dict):
        i = Interaction(self, d)
        await self._emit("interaction", i)
        h = None
        if d.get("type") == "command":
            h = self._by_command.get(f"{d.get('command_type', 'slash')}:{d.get('command')}")
        elif d.get("type") == "component":
            cid = d.get("custom_id", "")
            h = next((fn for k, fn in self._by_component if (k.fullmatch(cid) if isinstance(k, re.Pattern) else k == cid)), None)
        elif d.get("type") == "modal":
            h = self._by_modal.get(d.get("custom_id"))
        elif d.get("type") == "reaction":
            return await self._emit("reaction", i)
        if h:
            try:
                await h(i)
            except Exception as e:  # noqa: BLE001
                print(f"[velox] erreur dans l'interaction {d.get('command') or d.get('custom_id')} : {e!r}")

    async def sync_commands(self):
        await self.api("PUT", "/bots/@me/commands", self._commands)
        for sid, cmds in self._server_commands.items():
            await self.api("PUT", f"/bots/@me/servers/{sid}/commands", cmds)

    # ------------------------------------------------------------ Passerelle

    async def start(self):
        import websockets  # pip install websockets

        if self._commands or self._server_commands:
            await self.sync_commands()
        url = re.sub(r"^http", "ws", self.base) + "/api/ws"
        delay = 1
        while True:
            try:
                async with websockets.connect(url, user_agent_header=f"velox.py/{VERSION}") as ws:
                    await ws.send(json.dumps({"op": "IDENTIFY", "d": {"token": self.token, "server_messages": self.server_messages}}))

                    async def pinger():
                        while True:
                            await asyncio.sleep(30)
                            await ws.send(json.dumps({"op": "PING", "d": {}}))

                    task = asyncio.create_task(pinger())
                    try:
                        async for raw in ws:
                            msg = json.loads(raw)
                            t, d = msg.get("t"), msg.get("d")
                            if not t:
                                continue
                            if t == "READY":
                                self.user, self.servers, delay = d.get("user"), d.get("servers", []), 1
                            if t == "INTERACTION_CREATE":
                                asyncio.create_task(self._interaction(d))
                            asyncio.create_task(self._emit(t, d))
                    finally:
                        task.cancel()
            except Exception as e:  # noqa: BLE001
                print(f"[velox] connexion perdue ({e!r}), nouvel essai dans {delay} s")
            await asyncio.sleep(delay)
            delay = min(delay * 2, 30)

    def run(self):
        asyncio.run(self.start())


def verify_signature(secret: str, timestamp: str, body: str, signature: str) -> bool:
    """Vérifie l'en-tête X-Velox-Signature d'une requête reçue sur l'adresse d'interactions."""
    if abs(time.time() - int(timestamp)) > 300:
        return False
    want = hmac.new(secret.encode(), f"{timestamp}.{body}".encode(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(want, signature.removeprefix("sha256="))
