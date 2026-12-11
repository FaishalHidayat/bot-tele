// Konfigurasi dan validasi. Semua nilai dibaca dari binding Worker:
// [vars] di wrangler.toml dan secret dari `wrangler secret put`.

export interface Env {
  DB: D1Database;
  AI?: Ai;

  // Secret
  BOTS_JSON: string;
  WEBHOOK_SECRET: string;
  ADMIN_KEY: string;
  GOOGLE_SERVICE_ACCOUNT_JSON?: string;

  // Vars
  CHAT_ID: string;
  ADMIN_USER_ID: string;
  MAX_PER_HOUR?: string;
  MAX_DEPTH?: string;
  MODE?: string;
  AI_MODEL?: string;
  LLM_TIMEOUT_MS?: string;
  MAX_AI_TOKENS_PER_DAY?: string;
  MAX_REPLY_CHARS?: string;
  SHEETS_SYNC?: string;
  SHEET_ID?: string;
  SHEET_TAB?: string;
  /** "min,max" jeda mengetik dalam milidetik. Default "1200,3000". Uji memakai "0,0". */
  TYPING_DELAY_MS?: string;
}

export interface Bot {
  name: string;
  /** Username tanpa @. Boleh kosong di BOTS_JSON: dicari otomatis lewat getMe. */
  username: string;
  token: string;
  /** ID pengguna bot = angka sebelum ':' di token. */
  id: number;
}

export type Mode = 'template' | 'llm';

export interface Config {
  bots: Bot[];
  chatId: string;
  adminUserId: string;
  maxPerHour: number;
  maxDepth: number;
  mode: Mode;
  aiModel: string;
  llmTimeoutMs: number;
  maxAiTokensPerDay: number;
  maxReplyChars: number;
  sheetsSync: boolean;
  sheetId: string;
  sheetTab: string;
  typingDelay: [number, number];
}

export const DEFAULT_AI_MODEL = '@cf/meta/llama-3.1-8b-instruct';

export class ConfigError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`Konfigurasi tidak valid:\n- ${problems.join('\n- ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

const PLACEHOLDER = /^ISI_/;

function intVar(
  raw: string | undefined,
  name: string,
  def: number,
  min: number,
  max: number,
  problems: string[],
): number {
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    problems.push(`${name} harus bilangan bulat ${min}..${max} (sekarang: "${raw}")`);
    return def;
  }
  return n;
}

export function parseBots(raw: string | undefined, problems: string[]): Bot[] {
  if (!raw) {
    problems.push('BOTS_JSON belum diisi (wrangler secret put BOTS_JSON)');
    return [];
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    problems.push('BOTS_JSON bukan JSON yang valid');
    return [];
  }
  if (!Array.isArray(data)) {
    problems.push('BOTS_JSON harus berupa array: [{"name":..,"token":..,"username"(opsional):..}, ...]');
    return [];
  }
  const bots: Bot[] = [];
  data.forEach((b: unknown, i: number) => {
    const o = (b ?? {}) as Record<string, unknown>;
    const name = typeof o.name === 'string' ? o.name.trim() : '';
    const username = typeof o.username === 'string' ? o.username.trim().replace(/^@/, '') : '';
    const token = typeof o.token === 'string' ? o.token.trim() : '';
    if (!/^[a-z0-9_-]{1,32}$/i.test(name)) {
      problems.push(`BOTS_JSON[${i}].name wajib, hanya huruf/angka/_/- (dipakai di URL webhook)`);
    }
    if (username && (!/^[a-z0-9_]{5,32}$/i.test(username) || !/bot$/i.test(username))) {
      problems.push(`BOTS_JSON[${i}].username tidak valid (username bot Telegram selalu berakhiran "bot")`);
    }
    if (!/^\d+:[A-Za-z0-9_-]{30,}$/.test(token)) {
      problems.push(`BOTS_JSON[${i}].token tidak terlihat seperti token BotFather (format 123456:ABC...)`);
    }
    bots.push({ name, username, token, id: Number(token.split(':')[0]) || 0 });
  });
  if (bots.length < 2) problems.push(`Butuh minimal 2 bot di BOTS_JSON (sekarang ${bots.length})`);
  const dup = (key: 'name' | 'username' | 'token') => {
    const seen = new Set<string>();
    for (const b of bots) {
      const k = b[key].toLowerCase();
      if (k && seen.has(k)) problems.push(`BOTS_JSON: ${key} "${b[key]}" dipakai lebih dari sekali`);
      seen.add(k);
    }
  };
  dup('name');
  dup('username');
  dup('token');
  return bots;
}

/** Memvalidasi seluruh konfigurasi. Melempar ConfigError berisi daftar masalah. */
export function validateConfig(env: Env): Config {
  const problems: string[] = [];
  const bots = parseBots(env.BOTS_JSON, problems);

  const chatId = String(env.CHAT_ID ?? '').trim();
  if (!chatId || PLACEHOLDER.test(chatId)) problems.push('CHAT_ID belum diisi di wrangler.toml');
  else if (!/^-\d+$/.test(chatId)) problems.push(`CHAT_ID harus ID grup (angka negatif, mis. -1001234567890), sekarang "${chatId}"`);

  const adminUserId = String(env.ADMIN_USER_ID ?? '').trim();
  if (!adminUserId || PLACEHOLDER.test(adminUserId)) problems.push('ADMIN_USER_ID belum diisi di wrangler.toml');
  else if (!/^\d+$/.test(adminUserId)) problems.push(`ADMIN_USER_ID harus angka positif, sekarang "${adminUserId}"`);

  // Aturan Telegram untuk secret_token: 1-256 karakter A-Z a-z 0-9 _ -
  if (!env.WEBHOOK_SECRET) problems.push('WEBHOOK_SECRET belum diisi (wrangler secret put WEBHOOK_SECRET)');
  else if (!/^[A-Za-z0-9_-]{16,256}$/.test(env.WEBHOOK_SECRET)) {
    problems.push('WEBHOOK_SECRET harus 16-256 karakter dan hanya A-Z a-z 0-9 _ -');
  }
  if (!env.ADMIN_KEY) problems.push('ADMIN_KEY belum diisi (wrangler secret put ADMIN_KEY)');
  else if (env.ADMIN_KEY.length < 16) problems.push('ADMIN_KEY minimal 16 karakter');

  const maxPerHour = intVar(env.MAX_PER_HOUR, 'MAX_PER_HOUR', 20, 1, 1000, problems);
  const maxDepth = intVar(env.MAX_DEPTH, 'MAX_DEPTH', 6, 1, 50, problems);
  const llmTimeoutMs = intVar(env.LLM_TIMEOUT_MS, 'LLM_TIMEOUT_MS', 8000, 500, 60000, problems);
  const maxAiTokensPerDay = intVar(env.MAX_AI_TOKENS_PER_DAY, 'MAX_AI_TOKENS_PER_DAY', 20000, 0, 10_000_000, problems);
  const maxReplyChars = intVar(env.MAX_REPLY_CHARS, 'MAX_REPLY_CHARS', 280, 40, 2000, problems);

  const modeRaw = (env.MODE || 'template').trim().toLowerCase();
  let mode: Mode = 'template';
  if (modeRaw === 'llm' || modeRaw === 'template') mode = modeRaw;
  else problems.push(`MODE harus "template" atau "llm", sekarang "${env.MODE}"`);

  const sheetsRaw = (env.SHEETS_SYNC || 'off').trim().toLowerCase();
  if (sheetsRaw !== 'on' && sheetsRaw !== 'off') problems.push(`SHEETS_SYNC harus "on" atau "off", sekarang "${env.SHEETS_SYNC}"`);
  const sheetsSync = sheetsRaw === 'on';
  const sheetId = (env.SHEET_ID || '').trim();
  if (sheetsSync) {
    if (!sheetId || PLACEHOLDER.test(sheetId)) problems.push('SHEETS_SYNC=on tetapi SHEET_ID kosong');
    if (!env.GOOGLE_SERVICE_ACCOUNT_JSON) problems.push('SHEETS_SYNC=on tetapi secret GOOGLE_SERVICE_ACCOUNT_JSON belum diisi');
  }

  let typingDelay: [number, number] = [1200, 3000];
  if (env.TYPING_DELAY_MS) {
    const m = env.TYPING_DELAY_MS.match(/^\s*(\d+)\s*,\s*(\d+)\s*$/);
    if (m && Number(m[1]) <= Number(m[2]) && Number(m[2]) <= 4500) typingDelay = [Number(m[1]), Number(m[2])];
    else problems.push('TYPING_DELAY_MS harus "min,max" dengan max <= 4500 (status mengetik Telegram hanya bertahan ~5 detik)');
  }

  if (problems.length) throw new ConfigError(problems);
  return {
    bots,
    chatId,
    adminUserId,
    maxPerHour,
    maxDepth,
    mode,
    aiModel: (env.AI_MODEL || DEFAULT_AI_MODEL).trim(),
    llmTimeoutMs,
    maxAiTokensPerDay,
    maxReplyChars,
    sheetsSync,
    sheetId,
    sheetTab: (env.SHEET_TAB || 'Log').trim(),
    typingDelay,
  };
}

// Validasi sekali per objek env (per isolate) agar tidak mem-parse JSON di setiap request.
const cache = new WeakMap<object, Config>();
export function getConfig(env: Env): Config {
  const hit = cache.get(env);
  if (hit) return hit;
  const cfg = validateConfig(env);
  cache.set(env, cfg);
  return cfg;
}
