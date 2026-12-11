// Sinkron log ke Google Sheets (opsional, SHEETS_SYNC=on).
// Autentikasi service account: JWT RS256 ditandatangani dengan WebCrypto, ditukar ke access token OAuth.
// Spreadsheet harus dibagikan (Editor) ke client_email service account.
import type { Config, Env } from './config';
import type { LogRow } from './db';
import { LOG_HEADER, logRowValues } from './export';

const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';

interface ServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export function parseServiceAccount(raw: string | undefined): ServiceAccount {
  if (!raw) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON kosong');
  let sa: Partial<ServiceAccount>;
  try {
    sa = JSON.parse(raw);
  } catch {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON bukan JSON valid');
  }
  if (!sa.client_email || !sa.private_key) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON tanpa client_email/private_key');
  return sa as ServiceAccount;
}

const b64url = (data: ArrayBuffer | Uint8Array | string) => {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

async function importKey(pem: string): Promise<CryptoKey> {
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\\n/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
}

export async function signJwt(sa: ServiceAccount, nowSec = Math.floor(Date.now() / 1000)): Promise<string> {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: SCOPE,
      aud: sa.token_uri || DEFAULT_TOKEN_URI,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const key = await importKey(sa.private_key);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${header}.${claims}`));
  return `${header}.${claims}.${b64url(sig)}`;
}

// Cache token per isolate (berlaku ~1 jam).
let cached: { email: string; token: string; exp: number } | null = null;

async function accessToken(sa: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cached && cached.email === sa.client_email && cached.exp - 60 > now) return cached.token;
  const res = await fetch(sa.token_uri || DEFAULT_TOKEN_URI, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: await signJwt(sa, now) }),
  });
  const data = (await res.json()) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!res.ok || !data.access_token) throw new Error(`token Google gagal: ${data.error ?? res.status} ${data.error_description ?? ''}`.trim());
  cached = { email: sa.client_email, token: data.access_token, exp: now + (data.expires_in ?? 3600) };
  return data.access_token;
}

export async function appendRows(env: Env, cfg: Config, rows: string[][]): Promise<void> {
  const sa = parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const token = await accessToken(sa);
  const range = encodeURIComponent(`${cfg.sheetTab}!A:H`);
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cfg.sheetId)}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ values: rows }),
  });
  if (!res.ok) throw new Error(`Sheets append gagal: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
}

/** Hook per baris log. Kegagalan hanya dicatat ke console, tidak mengganggu percakapan. */
export function sheetsHook(env: Env, cfg: Config) {
  return async (row: LogRow) => {
    try {
      await appendRows(env, cfg, [logRowValues(row)]);
    } catch (e) {
      console.error('sheets sync gagal', String((e as Error)?.message ?? e));
    }
  };
}

/** POST /sheets/init?key=... : tulis baris header ke sheet (sekali di awal) sebagai uji koneksi. */
export async function sheetsInit(req: Request, env: Env, cfg: Config): Promise<Response> {
  if (req.method !== 'POST') return new Response('gunakan POST', { status: 405 });
  if (!cfg.sheetsSync) return Response.json({ ok: false, error: 'SHEETS_SYNC=off' }, { status: 400 });
  try {
    await appendRows(env, cfg, [[...LOG_HEADER]]);
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ ok: false, error: String((e as Error)?.message ?? e) }, { status: 502 });
  }
}
