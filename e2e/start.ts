// The built server on a free port, with a fresh database and the owner's first invitation.
import { execFileSync, spawn } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { accountFrom, randomToken } from '../src/shared/crypto.ts';

/** The owner's account without going through the screens: a script for the context, so that pages open signed in. */
export async function enter(origin: string, invite: string) {
  const secret = randomToken(), { auth } = await accountFrom(secret);
  const r = await fetch(origin + '/api/claim', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ invite: invite.split('=')[1], auth }) });
  if (!r.ok) throw new Error('claim ' + r.status);
  return [(s: string) => { try { localStorage.setItem('htn-secret', s); } catch { /* about:blank */ } }, secret] as const;
}

export async function startApp(dist: string, db: string) {
  const port = await new Promise<number>(done => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => done(port)); }); });
  const origin = `http://localhost:${port}`, env = { ...process.env, HTN_DB: db, HTN_PORT: String(port), HTN_ORIGIN: origin };
  const invite = execFileSync('node', [join(dist, 'server.mjs'), 'invite-owner', 'Владелец'], { env, encoding: 'utf8' }).trim();
  const server = spawn('node', [join(dist, 'server.mjs')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((ok, no) => { server.stdout.once('data', () => ok()); server.once('exit', code => no(new Error(`the server stopped with ${code}`))); });
  return { server, origin, invite };
}
