import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Db } from './db.ts';
import { ASSISTANT_HOSTS, createApp, createInvite, type Asset } from './app.ts';

const here = dirname(fileURLToPath(import.meta.url));
const env = process.env;
const dbPath = env.HTN_DB ?? join(here, '../data/hold-the-note.db');
const port = Number(env.HTN_PORT ?? 8793);
const origin = (env.HTN_ORIGIN ?? `http://localhost:${port}`).replace(/\/$/, '');
process.umask(0o077);
mkdirSync(dirname(dbPath), { recursive: true });
const db = new Db(dbPath);

const [command, ...rest] = process.argv.slice(2);
if (command === 'invite-owner') {
  // The first person, or the owner who lost everything: a one-time link printed in the terminal.
  const { token } = await createInvite(db, rest.join(' ') || 'Владелец', true);
  console.log(`${origin}/#i=${token}`);
  db.close();
} else if (command === 'backup') {
  if (!rest[0]) throw new Error('usage: backup FILE');
  db.run('VACUUM INTO ?', rest[0]);
  db.close();
} else if (command) {
  console.error('commands: invite-owner [name], backup FILE; without a command the server starts');
  process.exit(2);
} else {
  const types: Record<string, string> = { 'index.html': 'text/html; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8', 'app.css': 'text/css; charset=utf-8', 'icon.png': 'image/png', 'icon.svg': 'image/svg+xml', 'sounds/piano.mp3': 'audio/mpeg', 'sounds/choir.mp3': 'audio/mpeg', 'sounds/LICENSE.txt': 'text/plain; charset=utf-8' };
  const assets: Record<string, Asset> = {};
  for (const [name, type] of Object.entries(types)) {
    const file = join(here, 'public', name);
    if (existsSync(file)) assets[name] = { type, body: readFileSync(file) };
  }
  const hosts = env.HTN_ASSISTANT_HOSTS ? env.HTN_ASSISTANT_HOSTS.split(',').map(s => s.trim()).filter(Boolean) : ASSISTANT_HOSTS;
  const server = createApp({ db, origin, assets, assistantHosts: hosts, log: line => console.log(line) });
  server.listen(port, env.HTN_HOST ?? '127.0.0.1', () => console.log(JSON.stringify({ at: new Date().toISOString(), started: origin })));
  const stop = () => { server.close(() => { db.close(); process.exit(0); }); server.closeIdleConnections(); setTimeout(() => process.exit(0), 5000).unref(); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
  process.on('uncaughtException', e => { console.error(JSON.stringify({ at: new Date().toISOString(), failure: `fatal:${(e as { code?: string }).code ?? e.name}` })); process.exit(1); });
}
