// Klien minimal Telegram Bot API (HTTPS, bot resmi). Tidak ada userbot/MTProto.
import type { Bot } from './config';
import { redact, sleep } from './util';

export const TELEGRAM_API = 'https://api.telegram.org';

export interface TgResponse<T = unknown> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number; migrate_to_chat_id?: number };
}

export interface TgUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  username?: string;
}

export interface TgChat {
  id: number;
  type: string;
  title?: string;
}

export interface TgMessage {
  message_id: number;
  date: number;
  chat: TgChat;
  from?: TgUser;
  sender_chat?: TgChat;
  text?: string;
  reply_to_message?: TgMessage;
}

export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
}

/** Retry 429 hanya bila jeda pendek, agar tidak menahan Worker terlalu lama. */
const MAX_RETRY_AFTER_S = 5;

export async function tg<T = unknown>(bot: Bot, method: string, payload: object): Promise<TgResponse<T>> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${TELEGRAM_API}/bot${bot.token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch (e) {
      return { ok: false, description: `network error: ${redact(String((e as Error)?.message ?? e))}` };
    }
    let data: TgResponse<T>;
    try {
      data = (await res.json()) as TgResponse<T>;
    } catch {
      return { ok: false, error_code: res.status, description: `HTTP ${res.status} (respons bukan JSON)` };
    }
    const wait = data.parameters?.retry_after;
    if (!data.ok && data.error_code === 429 && attempt === 0 && wait !== undefined && wait <= MAX_RETRY_AFTER_S) {
      await sleep(wait * 1000);
      continue;
    }
    if (!data.ok && data.description) data.description = redact(data.description);
    return data;
  }
  return { ok: false, description: 'unreachable' };
}

export async function sendDocument(
  bot: Bot,
  chatId: string,
  file: Blob,
  filename: string,
  caption?: string,
): Promise<TgResponse> {
  const form = new FormData();
  form.append('chat_id', chatId);
  form.append('document', file, filename);
  if (caption) form.append('caption', caption);
  try {
    const res = await fetch(`${TELEGRAM_API}/bot${bot.token}/sendDocument`, { method: 'POST', body: form });
    const data = (await res.json()) as TgResponse;
    if (!data.ok && data.description) data.description = redact(data.description);
    return data;
  } catch (e) {
    return { ok: false, description: `network error: ${redact(String((e as Error)?.message ?? e))}` };
  }
}

// Username bot dari getMe, di-cache per isolate. Dipakai bila BOTS_JSON tidak menyertakan username.
const usernameCache = new Map<number, string>();

export async function botUsername(bot: Bot): Promise<string | null> {
  if (bot.username) return bot.username;
  const hit = usernameCache.get(bot.id);
  if (hit) return hit;
  const r = await tg<TgUser>(bot, 'getMe', {});
  if (!r.ok || !r.result?.username) return null;
  usernameCache.set(bot.id, r.result.username);
  return r.result.username;
}
