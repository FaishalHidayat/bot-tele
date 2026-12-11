import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getConfig } from '../src/config';
import { startConversation, composeTemplate } from '../src/conversation';
import { SCENARIOS } from '../src/scenarios';
import { CHAT_ID, Harness, conversations, logRows, resetDb, TEST_BOTS } from './harness';

beforeEach(() => resetDb());
afterEach(() => vi.restoreAllMocks());

async function start(h: Harness, scenario: string) {
  const res = await h.get(`/demo?scenario=${scenario}`);
  return { res, body: (await res.json()) as { ok: boolean; conv_id: number; from: string; to: string; error?: string } };
}

describe('alur percakapan template', () => {
  it('menjalankan satu skenario penuh sampai tertutup otomatis', async () => {
    const h = new Harness();
    const { res, body } = await start(h, 'cs_komplain');
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);

    await h.pump();

    const steps = SCENARIOS.cs_komplain.steps;
    const sent = h.sent();
    expect(sent).toHaveLength(steps.length);

    // Pengirim bergantian sesuai peran A/B, teks sesuai template, mention lawan, tag percakapan.
    const byName = Object.fromEntries(TEST_BOTS.map((b) => [b.name, b]));
    sent.forEach((c, i) => {
      const expected = steps[i].from === 'A' ? body.from : body.to;
      const other = steps[i].from === 'A' ? body.to : body.from;
      expect(c.bot).toBe(expected);
      const p = c.body as Record<string, unknown>;
      expect(p.chat_id).toBe(String(CHAT_ID));
      expect(p.text).toBe(`@${byName[other].username} ${steps[i].text}\n#c${body.conv_id}`);
      if (i === 0) expect(p.reply_parameters).toBeUndefined();
      else expect(p.reply_parameters).toMatchObject({ allow_sending_without_reply: true });
    });

    const [conv] = await conversations();
    expect(conv.status).toBe('done');
    expect(conv.step).toBe(steps.length);

    const rows = await logRows();
    expect(rows).toHaveLength(steps.length);
    expect(rows.map((r) => r.template)).toEqual(steps.map((_, i) => `cs_komplain#${i + 1}`));
    expect(rows.every((r) => r.status === 'sent' && r.mode === 'template')).toBe(true);
    expect(rows[0].date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(rows[0].time).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  it('update ganda tidak membalas dua kali', async () => {
    const h = new Harness();
    await start(h, 'penawaran_paket');
    const opening = h.outbox[0];
    const receiver = TEST_BOTS.find((b) => b.username !== opening.from?.username)!;

    const update = h.nextUpdate(opening);
    await h.webhook(receiver.name, update);
    await h.webhook(receiver.name, update); // Telegram mengulang update yang sama
    expect(h.sent()).toHaveLength(2);

    // Perintah manusia yang diulang Telegram hanya bisa dicegah oleh deduplikasi update.
    const help = h.nextUpdate(h.humanMessage('/help'));
    await h.webhook('alpha', help);
    await h.webhook('alpha', help);
    expect(h.sent()).toHaveLength(3);
  });

  it('pesan yang sama dengan update_id berbeda tetap hanya dibalas sekali (klaim atomik)', async () => {
    const h = new Harness();
    await start(h, 'penawaran_paket');
    const opening = h.outbox[0];
    const receiver = TEST_BOTS.find((b) => b.username !== opening.from?.username)!;
    await Promise.all([
      h.webhook(receiver.name, h.nextUpdate(opening)),
      h.webhook(receiver.name, h.nextUpdate(opening)),
    ]);
    expect(h.sent()).toHaveLength(2);
  });

  it('bot yang bukan gilirannya diam', async () => {
    const h = new Harness();
    const { body } = await start(h, 'penawaran_paket');
    const opening = h.outbox[0];
    // Bot pembuka menerima pesan lawan yang palsu (seolah dari lawan) di langkah yang bukan gilirannya:
    // giliran saat ini (step 1) adalah B, jadi bot A harus diam.
    const other = TEST_BOTS.find((b) => b.name === body.to)!;
    const fake = { ...opening, from: { ...opening.from!, id: Number(other.token.split(':')[0]), username: other.username } };
    await h.webhook(body.from, h.nextUpdate(fake));
    expect(h.sent()).toHaveLength(1);
  });

  it('mengabaikan grup lain, pesan tanpa tag, dan bot asing', async () => {
    const h = new Harness();
    await start(h, 'penawaran_paket');
    const opening = h.outbox[0];
    const receiver = TEST_BOTS.find((b) => b.username !== opening.from?.username)!;
    await h.webhook(receiver.name, h.nextUpdate({ ...opening, chat: { id: -100999, type: 'supergroup' } }));
    await h.webhook(receiver.name, h.nextUpdate({ ...opening, text: 'tanpa tag' }));
    await h.webhook(receiver.name, h.nextUpdate({ ...opening, from: { id: 99, is_bot: true, first_name: 'x', username: 'asing_bot' } }));
    await h.webhook(receiver.name, h.nextUpdate({ ...opening, from: undefined }));
    expect(h.sent()).toHaveLength(1);
    // Grup lain hanya dicatat untuk diagnostik, tidak dibalas.
    const chats = (await (await h.get('/chats')).json()) as { other_groups_seen: { chat_id: string }[] };
    expect(chats.other_groups_seen.map((c) => c.chat_id)).toEqual(['-100999']);
  });

  it('batas kedalaman menutup percakapan', async () => {
    const h = new Harness({ MAX_DEPTH: '2' });
    await start(h, 'cs_komplain');
    await h.pump();
    expect(h.sent()).toHaveLength(2);
    const [conv] = await conversations(h.env);
    expect(conv.status).toBe('done');
  });

  it('batas pesan per jam menghentikan percakapan dan menolak percakapan baru', async () => {
    const h = new Harness({ MAX_PER_HOUR: '3' });
    await start(h, 'cs_komplain');
    await h.pump();
    expect(h.sent()).toHaveLength(3);
    const [conv] = await conversations(h.env);
    expect(conv.status).toBe('rate_limited');

    const { res, body } = await start(h, 'cs_komplain');
    expect(res.status).toBe(429);
    expect(body.error).toMatch(/per jam/);
  });

  it('gagal kirim menandai percakapan failed dan dicatat di Status', async () => {
    const h = new Harness();
    h.failures.push({ method: 'sendMessage', description: 'Forbidden: bot is not a member of the supergroup chat', error_code: 403 });
    const { res, body } = await start(h, 'cs_komplain');
    expect(res.status).toBe(502);
    expect(body.ok).toBe(false);
    const rows = await logRows();
    expect(rows[0].status).toBe('failed: Forbidden: bot is not a member of the supergroup chat');
    const [conv] = await conversations();
    expect(conv.status).toBe('failed');
  });

  it('balasan yang gagal di tengah jalan menutup percakapan', async () => {
    const h = new Harness();
    const { body } = await start(h, 'cs_komplain');
    h.failures.push({ method: 'sendMessage', bot: body.to, description: 'Bad Request: chat not found' });
    await h.pump();
    const rows = await logRows();
    expect(rows).toHaveLength(2);
    expect(rows[1].status).toMatch(/^failed/);
    expect((await conversations())[0].status).toBe('failed');
  });

  it('skenario tidak dikenal ditolak', async () => {
    const h = new Harness();
    const res = await h.get('/demo?scenario=tidak_ada');
    expect(res.status).toBe(400);
    const cfg = getConfig(h.env);
    const r = await startConversation(h.env, cfg, { compose: composeTemplate }, 'tidak_ada');
    expect(r.ok).toBe(false);
  });
});

describe('BOTS_JSON tanpa username', () => {
  it('username dicari lewat getMe dan percakapan tetap berjalan penuh', async () => {
    const noUser = TEST_BOTS.map(({ name, token }) => ({ name, token }));
    const h = new Harness({ BOTS_JSON: JSON.stringify(noUser) });
    const { body } = await start(h, 'penawaran_paket');
    expect(body.ok).toBe(true);
    await h.pump();
    expect(h.sent()).toHaveLength(SCENARIOS.penawaran_paket.steps.length);
    const first = h.sent()[0].body as Record<string, unknown>;
    const to = TEST_BOTS.find((b) => b.name === body.to)!;
    expect(String(first.text).startsWith(`@${to.username} `)).toBe(true);
    expect((await conversations())[0].status).toBe('done');
  });
});

describe('cron', () => {
  it('menandai percakapan macet dan memulai percakapan baru', async () => {
    const h = new Harness();
    await h.env.DB.prepare(
      "INSERT INTO conversations (scenario, bot_a, bot_b, step, status, mode, updated_at) VALUES ('cs_komplain','alpha','beta',2,'active','template',datetime('now','-1 hour'))",
    ).run();
    const { createExecutionContext, createScheduledController, waitOnExecutionContext } = await import('cloudflare:test');
    const worker = (await import('../src/index')).default;
    const ctx = createExecutionContext();
    await worker.scheduled!(createScheduledController(), h.env, ctx);
    await waitOnExecutionContext(ctx);
    const convs = await conversations();
    expect(convs[0].status).toBe('stalled');
    expect(convs).toHaveLength(2);
    expect(h.sent()).toHaveLength(1);
  });
});
