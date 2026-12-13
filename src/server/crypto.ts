import { env } from 'cloudflare:workers';

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64(s: string): Uint8Array<ArrayBuffer> {
  const norm = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(norm + '='.repeat((4 - (norm.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function newId(): string {
  return randomToken(12);
}

export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(value));
  return b64url(new Uint8Array(digest));
}

let keyPromise: Promise<CryptoKey> | null = null;
function key(): Promise<CryptoKey> {
  keyPromise ??= (async () => {
    const raw = env.ENCRYPTION_KEY ? fromB64(env.ENCRYPTION_KEY) : null;
    if (raw?.length !== 32) throw new Error('ENCRYPTION_KEY must be a base64-encoded 32-byte key.');
    return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  })();
  return keyPromise;
}

/** AES-GCM encrypt. Output is "iv.ciphertext", both base64url. */
export async function encrypt(plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(), enc.encode(plain));
  return `${b64url(iv)}.${b64url(new Uint8Array(data))}`;
}

export async function decrypt(value: string): Promise<string> {
  const [iv, data] = value.split('.');
  if (!iv || !data) throw new Error('Malformed encrypted value.');
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, await key(), fromB64(data));
  return dec.decode(plain);
}
