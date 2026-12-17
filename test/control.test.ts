import { createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { Harness, TEST_BOTS, conversations, logRows, resetDb } from './harness';

beforeEach(() => resetDb());
afterEach(() => vi.restoreAllMocks());

async function command(h: Harness, text: string, fromId?: number) {
  const msg = h.humanMessage(text, fromId);
  for (const b of TEST_BOTS) await h.webhook(b.name, h.nextUpdate(msg));
}

async function runCron(h: Harness) {
  const ctx = createExecutionContext();
  await worker.scheduled!(createScheduledController(), h.env, ctx);
  await waitOnExecutionContext(ctx);
}

const lastReply = (h: Harness) => String((h.sent().at(-1)!.body as Record<string, unknown>).text);

describe('/stop, /pause, /resume', () => {
  it('/stop menghentikan percakapan yang sedang berjalan', async () => {
    const h = new Harness();
    await h.get('/demo?scenario=cs_komplain');
    // Antar 1 pesan saja: percakapan masih di tengah jalan.
    const opening = h.outbox[h.delivered++];
    const receiver = TEST_BOTS.find((b) => b.username !== opening.from?.username)!;
    await h.webhook(receiver.name, h.nextUpdate(opening));
    expect(h.sent()).toHaveLength(2);

    await command(h, '/stop');
    expect(lastReply(h)).toBe('Dihentikan: 1 percakapan.');
    // Lewati balasan /stop itu sendiri (pesan bot tanpa tag #c, tidak memicu apa pun).
    await h.pump();
    const rows = await logRows();
    expect(rows).toHaveLength(2);
    expect((await conversations())[0].status).toBe('stopped');

    await command(h, '/stop');
    expect(lastReply(h)).toBe('Tidak ada percakapan yang sedang berjalan.');
  });

  it('/pause menahan Cron, /resume menyalakannya lagi; /demo manual tetap jalan saat dijeda', async () => {
    const h = new Harness();
    await command(h, '/pause');
    expect(lastReply(h)).toMatch(/DIJEDA/);

    await runCron(h);
    expect(await conversations()).toHaveLength(0);

    await command(h, '/help');
    expect(lastReply(h)).toMatch(/Jadwal otomatis: DIJEDA/);

    await command(h, '/demo cs_komplain');
    expect(await conversations()).toHaveLength(1);

    await command(h, '/resume');
    expect(lastReply(h)).toMatch(/AKTIF/);
    await runCron(h);
    expect(await conversations()).toHaveLength(2);
  });

  it('hanya admin yang bisa memakai perintah ini', async () => {
    const h = new Harness();
    await h.get('/demo?scenario=cs_komplain');
    await command(h, '/stop', 7777);
    await command(h, '/pause', 7777);
    expect(h.sent()).toHaveLength(1); // hanya pesan pembuka
    expect((await conversations())[0].status).toBe('active');
    await runCron(h);
    expect(await conversations()).toHaveLength(2);
  });
});
