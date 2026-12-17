// Harness uji: mock Telegram Bot API + simulasi pengiriman update ke webhook tiap bot.
// Meniru perilaku grup Telegram dengan Bot-to-Bot Communication aktif:
// setiap pesan bot dikirimkan sebagai update ke semua bot lain di grup.
import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { vi } from 'vitest';
import type { Env } from '../src/config';
import worker from '../src/index';
import type { TgMessage, TgUpdate } from '../src/telegram';
import { TEST_BOTS } from './fixtures.ts';

export const CHAT_ID = -1001234567890;
export const ADMIN_ID = 424242;
export const SECRET = 'test_webhook_secret_123456';
export const ADMIN_KEY = 'test-admin-key-1234567890';

export type Bots = typeof TEST_BOTS;
export { TEST_BOTS };

export interface ApiCall {
  bot: string;
  method: string;
  body: Record<string, unknown> | FormData;
}

export class Harness {
  calls: ApiCall[] = [];
  outbox: TgMessage[] = [];
  delivered = 0;
  private msgId = 100;
  private updateId = 1000;
  /** Antrian kegagalan: method -> deskripsi error untuk panggilan berikutnya. */
  failures: { method: string; bot?: string; description: string; error_code?: number }[] = [];
  env: Env;

  constructor(overrides: Partial<Env> = {}) {
    this.env = { ...(env as unknown as Env), ...overrides };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => this.handle(input, init));
  }

  private botByToken(token: string) {
    return TEST_BOTS.find((b) => b.token === token);
  }

  private async handle(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== 'api.telegram.org') throw new Error(`fetch tak terduga ke ${url.hostname}`);
    const m = url.pathname.match(/^\/bot([^/]+)\/(\w+)$/);
    const bot = m && this.botByToken(m[1]);
    if (!m || !bot) return Response.json({ ok: false, error_code: 401, description: 'Unauthorized' }, { status: 401 });
    const method = m[2];
    const body = init?.body instanceof FormData ? init.body : (JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    this.calls.push({ bot: bot.name, method, body });

    const fi = this.failures.findIndex((f) => f.method === method && (!f.bot || f.bot === bot.name));
    if (fi >= 0) {
      const f = this.failures.splice(fi, 1)[0];
      return Response.json({ ok: false, error_code: f.error_code ?? 400, description: f.description }, { status: f.error_code ?? 400 });
    }

    if (method === 'sendMessage') {
      const b = body as Record<string, unknown>;
      const reply = b.reply_parameters as { message_id: number } | undefined;
      const msg: TgMessage = {
        message_id: ++this.msgId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: Number(b.chat_id), type: 'supergroup' },
        from: { id: Number(bot.token.split(':')[0]), is_bot: true, first_name: bot.name, username: bot.username },
        text: String(b.text),
        reply_to_message: reply ? ({ message_id: reply.message_id } as TgMessage) : undefined,
      };
      this.outbox.push(msg);
      return Response.json({ ok: true, result: msg });
    }
    if (method === 'getMe') {
      return Response.json({
        ok: true,
        result: { id: Number(bot.token.split(':')[0]), is_bot: true, first_name: bot.name, username: bot.username, can_read_all_group_messages: true },
      });
    }
    return Response.json({ ok: true, result: true });
  }

  /** Kirim satu update ke webhook bot tertentu. */
  async webhook(botName: string, update: TgUpdate | string, secret: string | null = SECRET): Promise<Response> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (secret !== null) headers['X-Telegram-Bot-Api-Secret-Token'] = secret;
    const req = new Request(`https://worker.test/webhook/${botName}`, {
      method: 'POST',
      headers,
      body: typeof update === 'string' ? update : JSON.stringify(update),
    });
    return this.fetch(req);
  }

  async fetch(req: Request): Promise<Response> {
    const ctx = createExecutionContext();
    const res = await worker.fetch!(req as Request<unknown, IncomingRequestCfProperties>, this.env, ctx);
    await waitOnExecutionContext(ctx);
    return res;
  }

  async get(path: string, withKey = true): Promise<Response> {
    const headers: Record<string, string> = withKey ? { authorization: `Bearer ${ADMIN_KEY}` } : {};
    return this.fetch(new Request(`https://worker.test${path}`, { headers }));
  }

  nextUpdate(message: TgMessage): TgUpdate {
    return { update_id: ++this.updateId, message };
  }

  /** Pesan dari manusia (mis. admin) di grup. */
  humanMessage(text: string, fromId = ADMIN_ID): TgMessage {
    return {
      message_id: ++this.msgId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: CHAT_ID, type: 'supergroup' },
      from: { id: fromId, is_bot: false, first_name: 'Admin' },
      text,
    };
  }

  /**
   * Antar semua pesan bot yang belum terkirim ke bot lain (seperti Telegram),
   * berulang sampai tidak ada pesan baru. Mengembalikan jumlah pesan yang diantar.
   */
  async pump(maxRounds = 50): Promise<number> {
    let n = 0;
    for (let round = 0; round < maxRounds && this.delivered < this.outbox.length; round++) {
      const msg = this.outbox[this.delivered++];
      for (const b of TEST_BOTS) {
        if (b.username === msg.from?.username) continue; // Telegram tidak mengirim pesan bot ke dirinya sendiri
        await this.webhook(b.name, this.nextUpdate(msg));
      }
      n++;
    }
    return n;
  }

  sent(): ApiCall[] {
    return this.calls.filter((c) => c.method === 'sendMessage');
  }
}

export async function resetDb(e: Env = env as unknown as Env) {
  await e.DB.batch(
    ['conversations', 'seen_updates', 'log', 'messages', 'ai_usage', 'seen_chats', 'settings'].map((t) => e.DB.prepare(`DELETE FROM ${t}`)),
  );
}

export async function logRows(e: Env = env as unknown as Env) {
  const { results } = await e.DB.prepare('SELECT * FROM log ORDER BY id').all<Record<string, string | number>>();
  return results;
}

export async function conversations(e: Env = env as unknown as Env) {
  const { results } = await e.DB.prepare('SELECT * FROM conversations ORDER BY id').all<Record<string, string | number>>();
  return results;
}
