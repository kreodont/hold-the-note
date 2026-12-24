// Stands in for claude.ai or chatgpt.com: another origin that opens our sign-in page in a popup,
// receives the code and then talks to the MCP server.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomToken } from '../src/shared/crypto.ts';

export async function agentSite(origin: string) {
  let tokens: { access_token: string } | null = null, denied = '';
  const verifier = randomToken();
  const site = createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (url.pathname === '/callback') {
      void (async () => {
        denied = url.searchParams.get('error') ?? '';
        if (!denied) tokens = await (await fetch(origin + '/oauth/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code: url.searchParams.get('code')!, code_verifier: verifier, client_id: clientId, redirect_uri: redirect }) })).json() as typeof tokens;
        // Real assistants close the popup and tell the window that opened it.
        res.end('<script>if (window.opener) { opener.postMessage("connected", "*"); window.close(); } else document.body.append("opener lost")</script>');
      })();
    } else res.end(`<title>agent</title><button onclick="window.open('${authorize}')">Connect</button><p id=state>waiting</p><script>addEventListener('message', e => { document.getElementById('state').textContent = e.data })</script>`);
  });
  await new Promise<void>(done => site.listen(0, '127.0.0.1', done));
  const home = `http://127.0.0.1:${(site.address() as AddressInfo).port}`, redirect = home + '/callback';
  const { client_id: clientId } = await (await fetch(origin + '/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [redirect] }) })).json() as { client_id: string };
  const authorize = `${origin}/oauth/authorize?` + new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: 'st', resource: origin + '/mcp' });
  const tool = async (name: string, args: unknown = {}, key = tokens?.access_token) => {
    const res = await fetch(origin + '/mcp', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const r = await res.json() as any;
    return { ok: res.ok && !r.result?.isError, data: r.result?.structuredContent, text: r.result?.content?.[0]?.text as string };
  };
  return { home, tool, connected: () => !!tokens?.access_token, denied: () => denied, stop: () => site.close() };
}
