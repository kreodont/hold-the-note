// Standard Web Crypto only (HKDF-SHA-256, AES-256-GCM). Used by the page, and by the server
// solely while it serves an assistant (MCP) that presented a token carrying the key.

type Bytes = Uint8Array<ArrayBuffer>;
const te = new TextEncoder(), td = new TextDecoder('utf-8', { fatal: true });
const subtle = globalThis.crypto?.subtle;

export function toB64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
export function fromB64(text: string): Bytes {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('bad encoding');
  return Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
}
export const randomToken = (bytes = 32): string => toB64(crypto.getRandomValues(new Uint8Array(bytes)));
export const newId = (): string => randomToken(16);

export async function sha256(text: string): Promise<string> {
  return toB64(new Uint8Array(await subtle.digest('SHA-256', te.encode(text))));
}

/** Independent keys from one random 256-bit secret; `purpose` keeps them apart. */
export async function derive(secret: string, purpose: string): Promise<string> {
  const base = await subtle.importKey('raw', fromB64(secret), 'HKDF', false, ['deriveBits']);
  const bits = await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: te.encode('hold-the-note/v1/' + purpose) }, base, 256);
  return toB64(new Uint8Array(bits));
}
const aes = (key: string, use: 'encrypt' | 'decrypt') => subtle.importKey('raw', fromB64(key), 'AES-GCM', false, [use]);

const PAD = 1024;
/** `context` is authenticated but not secret: a blob moved to another record will not open. */
export async function seal(key: string, context: string, value: unknown): Promise<string> {
  const json = te.encode(JSON.stringify(value));
  // Trailing spaces hide the exact size of the song and are ignored by JSON.parse.
  const plain = new Uint8Array(Math.ceil((json.length + 1) / PAD) * PAD).fill(32);
  plain.set(json);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(context) }, await aes(key, 'encrypt'), plain));
  const out = new Uint8Array(1 + iv.length + body.length);
  out[0] = 1; out.set(iv, 1); out.set(body, 13);
  return toB64(out);
}
export class CannotOpen extends Error { constructor() { super('cannot decrypt'); } }
export async function open<T>(key: string, context: string, blob: string): Promise<T> {
  // Never let the original error out: a JSON parse error quotes the text it failed on.
  try {
    const bytes = fromB64(blob);
    if (bytes[0] !== 1) throw 0;
    const plain = await subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(1, 13), additionalData: te.encode(context) }, await aes(key, 'decrypt'), bytes.slice(13));
    return JSON.parse(td.decode(plain)) as T;
  } catch { throw new CannotOpen(); }
}

export type Account = { secret: string; auth: string; vault: string };
/** The server only ever receives `auth` (and stores its hash); `vault` opens the songs. */
export const accountFrom = async (secret: string): Promise<Account> => ({
  secret, auth: await derive(secret, 'auth'), vault: await derive(secret, 'vault'),
});

export const context = {
  song: (id: string) => `song|${id}`,
  share: (id: string) => `share|${id}`,
  shareNote: (id: string) => `share-note|${id}`,
  groupKey: (id: string) => `group-key|${id}`,
  groupInfo: (id: string) => `group-info|${id}`,
  groupSong: (group: string, id: string) => `group-song|${group}|${id}`,
  member: (group: string, id: string) => `member|${group}|${id}`,
  grant: 'assistant-key',
  choir: 'choir-link',
};
export type ShareNote = { title: string; key: string };
export type GroupKey = { key: string; join: string };
export type StoredSong = { text: string };
export type GroupSong = StoredSong & { source: string };
