import type { IncomingMessage, ServerResponse } from 'node:http';

/** `message` goes to the client and the code to the log, so neither may ever quote the request. */
export class Refusal extends Error {
  readonly status: number; readonly code: string;
  constructor(status: number, code: string, message = code) { super(message); this.status = status; this.code = code; }
}

export async function readBody(req: IncomingMessage, limit: number): Promise<string> {
  if (Number(req.headers['content-length'] ?? 0) > limit) throw new Refusal(413, 'too_large');
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    if ((size += (part as Buffer).length) > limit) throw new Refusal(413, 'too_large');
    parts.push(part as Buffer);
  }
  return Buffer.concat(parts).toString('utf8');
}
export async function readJson(req: IncomingMessage, limit: number): Promise<Record<string, unknown>> {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new Refusal(415, 'json_expected');
  const text = await readBody(req, limit);
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Refusal(400, 'bad_json'); }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Refusal(400, 'bad_json');
  return value as Record<string, unknown>;
}
export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const data = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { ...(data ? { 'content-type': 'application/json; charset=utf-8' } : {}), 'content-length': Buffer.byteLength(data), 'cache-control': 'no-store', ...headers });
  res.end(data);
}

/** Token bucket per key, in memory: `burst` at once, then `perMinute`. Tokens are 256-bit, so this is about load, not guessing. */
export class Limiter {
  #buckets = new Map<string, { left: number; at: number }>();
  readonly #perMinute: number; readonly #burst: number;
  constructor(perMinute: number, burst = perMinute) { this.#perMinute = perMinute; this.#burst = burst; }
  take(key: string, now = Date.now()) {
    if (this.#buckets.size > 5000) for (const [k, b] of this.#buckets) if (now - b.at > this.#burst / this.#perMinute * 60_000) this.#buckets.delete(k);
    if (this.#buckets.size > 20000) this.#buckets.clear();
    const b = this.#buckets.get(key) ?? { left: this.#burst, at: now };
    b.left = Math.min(this.#burst, b.left + (now - b.at) / 60_000 * this.#perMinute);
    b.at = now;
    this.#buckets.set(key, b);
    if (b.left < 1) throw new Refusal(429, 'too_many_requests');
    b.left--;
  }
}

const ID = /^[A-Za-z0-9_-]{22}$/, TOKEN = /^[A-Za-z0-9_-]{43}$/, B64 = /^[A-Za-z0-9_-]+$/;
export const field = {
  id(v: unknown): string { if (typeof v !== 'string' || !ID.test(v)) throw new Refusal(400, 'bad_id'); return v; },
  token(v: unknown): string { if (typeof v !== 'string' || !TOKEN.test(v)) throw new Refusal(400, 'bad_token'); return v; },
  blob(v: unknown, limit = 256 * 1024): string {
    // 1 version byte + 12 IV + at least 1024 padded + 16 tag: anything shorter was never sealed.
    if (typeof v !== 'string' || v.length < 1404 || !B64.test(v) || !/^A[Q-Za-f]/.test(v)) throw new Refusal(400, 'not_encrypted');
    if (v.length > limit) throw new Refusal(413, 'too_large');
    return v;
  },
  label(v: unknown): string {
    if (typeof v !== 'string') throw new Refusal(400, 'bad_label');
    const s = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    if (!s || s.length > 60) throw new Refusal(400, 'bad_label');
    return s;
  },
  integer(v: unknown): number { if (!Number.isInteger(v) || (v as number) < 0) throw new Refusal(400, 'bad_number'); return v as number; },
  list(v: unknown, max: number): Record<string, unknown>[] {
    if (!Array.isArray(v) || v.length > max || v.some(x => typeof x !== 'object' || x === null)) throw new Refusal(400, 'bad_list');
    return v as Record<string, unknown>[];
  },
};
