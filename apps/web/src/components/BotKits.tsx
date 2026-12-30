// Kits Python et JavaScript pour créer un bot, et journal des webhooks sortants.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { toast } from '../lib/store';
import { Ic } from './Icon';
import { copy, Empty, fmtDate, fmtTime, Modal, Spinner } from './ui';

const CODE = {
  py: `# Dans le même dossier : velox.py et .env (VELOX_BOT_TOKEN=…)
# pip install websockets
from velox import Bot

bot = Bot.from_env()

@bot.command("bonjour", "Dit bonjour")
async def bonjour(ctx):
    await ctx.reply(f"Bonjour {ctx.user['username']}")

bot.run()`,
  js: `// Dans le même dossier : velox.js et .env (VELOX_BOT_TOKEN=…)
import { Bot } from './velox.js';

const bot = Bot.fromEnv();

bot.command({ name: 'bonjour', description: 'Dit bonjour' }, (ctx) =>
  ctx.reply(\`Bonjour \${ctx.user.username}\`));

bot.start();`,
};

export function BotKits() {
  const [lang, setLang] = useState<'py' | 'js'>('py');
  const save = (name: string, text: string) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
  return (
    <section className="col bot-kits"><h3>Kits pour créer un bot</h3>
      <div className="vx-tabs" role="tablist">{([['py', 'Python'], ['js', 'JavaScript']] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={lang === k} className={lang === k ? 'active' : ''} onClick={() => setLang(k)}>{l}</button>)}</div>
      <pre className="codeblock no-i18n"><code>{CODE[lang]}</code></pre>
      <div className="row wrap"><button className="primary" onClick={() => copy(CODE[lang])}><Ic n="copy" /> Copier</button><a className="btn" href={`/sdk/velox.${lang}`} download><Ic n="download" /> Télécharger velox.{lang}</a><button onClick={() => save(`mon-bot.${lang === 'js' ? 'mjs' : 'py'}`, CODE[lang] + '\n')}><Ic n="download" /> Télécharger l'exemple</button><a className="btn" href="/docs/bots.html" target="_blank" rel="noopener"><Ic n="fileText" /> Lire la documentation</a></div>
      <div className="vx-line"><Ic n="key" /><span><b>La clé reste hors du code</b><small>Le kit la lit dans le fichier .env, jamais dans votre programme.</small></span></div>
      <div className="vx-line"><Ic n="sync" /><span><b>Reconnexion automatique</b><small>Le kit respecte tout seul les limites d'envoi.</small></span></div>
    </section>
  );
}

export function HookLog({ serverId, hookId, name }: { serverId: number; hookId: number; name: string }) {
  const [list, setList] = useState<any[] | null>(null);
  const [only, setOnly] = useState('all');
  const [open, setOpen] = useState(0);
  const base = `/servers/${serverId}/hooks/${hookId}/deliveries`;
  const load = useCallback(() => void api(base).then(setList, (e: any) => toast(e.message, 'error')), [base]);
  useEffect(() => { load(); const t = setInterval(load, 15_000); return () => clearInterval(t); }, [load]);
  const good = (d: any) => d.status >= 200 && d.status < 300;
  const shown = (list ?? []).filter((d) => (only === 'all' ? true : only === 'ok' ? good(d) : !good(d)));
  const retry = (d: any) => void api(`${base}/${d.id}/retry`, { body: {} }).then((r) => { toast(r.ok ? 'Envoi reçu' : `Échec : ${r.error ?? 'HTTP ' + r.status}`, r.ok ? undefined : 'error'); load(); }, (e: any) => toast(e.message, 'error'));
  return (
    <Modal title={`Journal de ${name}`} wide>
      <select aria-label="Filtrer" value={only} onChange={(e) => setOnly(e.target.value)}><option value="all">Tous les envois</option><option value="ko">Échecs</option><option value="ok">Réussis</option></select>
      {!list ? <Spinner /> : !shown.length ? <Empty icon={<Ic n="plug" />} title="Aucun envoi" /> : shown.map((d) => (
        <div key={d.id} className="col hook-log"><div className="vx-line"><Ic n={good(d) ? 'check' : 'x'} /><button className="link-line" aria-expanded={open === d.id} onClick={() => setOpen(open === d.id ? 0 : d.id)}><b className="no-i18n">{d.event}</b><small>{fmtDate(d.at)} à {fmtTime(d.at)} · {d.next_at ? `nouvel essai à ${fmtTime(d.next_at)}` : good(d) ? `${d.ms} ms` : d.tries.length > 1 ? `${d.tries.length} essais, abandonné` : `${d.ms} ms`}</small></button>
          <span className="vx-tag">{d.status ?? 'Échec'}</span>{!good(d) && d.can_retry && <button className="small" onClick={() => retry(d)}><Ic n="sync" /> Renvoyer</button>}</div>
          {open === d.id && <div className="auto-test"><b>{d.error ?? `Réponse HTTP ${d.status}`}</b><small>Essais faits : {d.tries.map((t: string) => fmtTime(t)).join(', ')}</small></div>}</div>
      ))}
      <small className="hint">Gardé 7 jours. Le contenu des messages et les clés ne sont pas enregistrés. Un envoi raté peut être renvoyé pendant une heure.</small>
    </Modal>
  );
}
