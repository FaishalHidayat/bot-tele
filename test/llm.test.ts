import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sanitize, contentProblem, END_TOKEN } from '../src/llm';
import { Harness, conversations, logRows, resetDb } from './harness';

beforeEach(() => resetDb());
afterEach(() => vi.restoreAllMocks());

type Run = (model: string, input: { messages: { role: string; content: string }[] }) => Promise<unknown>;
const ai = (run: Run) => ({ run: vi.fn(run) }) as unknown as Ai & { run: ReturnType<typeof vi.fn> };

describe('mode llm', () => {
  it('membuat balasan dinamis dengan persona dan riwayat, lalu ditutup oleh token akhir', async () => {
    let turn = 0;
    const AI = ai(async (_m, input) => {
      turn++;
      const text = turn < 4 ? `Balasan LLM ke-${turn}. Kalimat kedua. Kalimat ketiga dibuang.` : `Terima kasih, sampai jumpa. ${END_TOKEN}`;
      return { response: text, usage: { total_tokens: 100 + input.messages.length } };
    });
    const h = new Harness({ MODE: 'llm', AI });
    await h.get('/demo?scenario=penawaran_paket');
    await h.pump();

    const rows = await logRows(h.env);
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.mode === 'llm' && r.status === 'sent')).toBe(true);
    expect(rows[0].message).toBe('Balasan LLM ke-1. Kalimat kedua.');
    expect(rows[3].message).toBe('Terima kasih, sampai jumpa.');
    expect((await conversations(h.env))[0].status).toBe('done');

    // Prompt: persona di system, riwayat ikut terkirim.
    const calls = AI.run.mock.calls as [string, { messages: { role: string; content: string }[] }][];
    expect(calls[0][0]).toBe('@cf/meta/llama-3.1-8b-instruct');
    expect(calls[0][1].messages[0].content).toMatch(/sales internet rumah/);
    expect(calls[1][1].messages[0].content).toMatch(/calon pelanggan ragu-ragu/);
    expect(calls[2][1].messages.slice(1).map((m) => m.role)).toEqual(['assistant', 'user']);

    const usage = await h.env.DB.prepare('SELECT tokens, calls FROM ai_usage').first<{ tokens: number; calls: number }>();
    expect(usage?.calls).toBe(4);
  });

  it('fallback ke template saat LLM error dan dicatat di Status', async () => {
    const h = new Harness({ MODE: 'llm', AI: ai(async () => Promise.reject(new Error('boom'))) });
    await h.get('/demo?scenario=cs_komplain');
    await h.pump();
    const rows = await logRows(h.env);
    expect(rows).toHaveLength(5);
    expect(rows[0].message).toBe('Halo Customer Service, pesanan saya belum sampai sejak 3 hari lalu.');
    expect(rows.every((r) => r.status === 'sent (fallback template: error LLM)' && r.mode === 'llm')).toBe(true);
    expect((await conversations(h.env))[0].status).toBe('done');
  });

  it('fallback saat timeout', async () => {
    const h = new Harness({ MODE: 'llm', LLM_TIMEOUT_MS: '500', MAX_DEPTH: '1', AI: ai(() => new Promise(() => {})) });
    await h.get('/demo?scenario=cs_komplain');
    const rows = await logRows(h.env);
    expect(rows[0].status).toBe('sent (fallback template: timeout)');
  });

  it('fallback saat binding AI tidak ada atau kuota token habis', async () => {
    const h1 = new Harness({ MODE: 'llm', MAX_DEPTH: '1' });
    await h1.get('/demo?scenario=cs_komplain');
    expect((await logRows(h1.env))[0].status).toBe('sent (fallback template: binding AI tidak ada)');
    vi.restoreAllMocks();

    await resetDb();
    const AI = ai(async () => ({ response: 'Halo.' }));
    const h2 = new Harness({ MODE: 'llm', MAX_DEPTH: '1', MAX_AI_TOKENS_PER_DAY: '10', AI });
    await h2.env.DB.prepare("INSERT INTO ai_usage (date, tokens, calls) VALUES (?, 50, 1)")
      .bind(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date()))
      .run();
    await h2.get('/demo?scenario=cs_komplain');
    expect((await logRows(h2.env))[0].status).toBe('sent (fallback template: kuota token harian habis)');
    expect(AI.run).not.toHaveBeenCalled();
  });

  it('fallback saat konten tidak lolos filter', async () => {
    const h = new Harness({ MODE: 'llm', MAX_DEPTH: '1', AI: ai(async () => ({ response: 'Cek promo di https://contoh.com ya.' })) });
    await h.get('/demo?scenario=penawaran_paket');
    expect((await logRows(h.env))[0].status).toBe('sent (fallback template: filter konten)');
  });

  it('melewati panjang template: fallback memakai kalimat penutup dan menutup percakapan', async () => {
    let n = 0;
    const AI = ai(async () => (++n <= 4 ? { response: `Pesan ${n}.` } : Promise.reject(new Error('x'))));
    const h = new Harness({ MODE: 'llm', MAX_DEPTH: '10', AI });
    await h.get('/demo?scenario=penawaran_paket'); // template 4 langkah
    await h.pump();
    const rows = await logRows(h.env);
    expect(rows).toHaveLength(5);
    expect(rows[4].message).toBe('Terima kasih atas waktunya. Simulasi selesai.');
    expect((await conversations(h.env))[0].status).toBe('done');
  });
});

describe('sanitize & filter', () => {
  it('membatasi 2 kalimat dan panjang, membuang mention/tag/label, tidak memotong angka', () => {
    expect(sanitize('Sales: Paket Rp250.000 per bulan. Gratis pasang! Kalimat 3.', 280)).toEqual({
      text: 'Paket Rp250.000 per bulan. Gratis pasang!',
      end: false,
    });
    expect(sanitize('@beta_bot halo #c12 [SELESAI]', 280)).toEqual({ text: 'halo', end: true });
    const long = sanitize('a '.repeat(300), 50).text;
    expect(long.length).toBeLessThanOrEqual(50);
  });

  it('menolak tautan, kontak, kata kasar, dan klaim sebagai manusia', () => {
    expect(contentProblem('hubungi 081234567890')).toBe('filter konten');
    expect(contentProblem('email ke a@b.com')).toBe('filter konten');
    expect(contentProblem('Saya manusia asli kok')).toBe('filter konten');
    expect(contentProblem('Baik, terima kasih.')).toBeNull();
    expect(contentProblem('')).toBe('balasan kosong');
  });
});
