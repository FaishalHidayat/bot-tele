import { unzipSync, strFromU8 } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Harness, SECRET, logRows, resetDb, TEST_BOTS, ADMIN_ID } from './harness';

beforeEach(() => resetDb());
afterEach(() => vi.restoreAllMocks());

describe('webhook', () => {
  it('menolak secret salah atau kosong', async () => {
    const h = new Harness();
    const upd = h.nextUpdate(h.humanMessage('/help'));
    expect((await h.webhook('alpha', upd, 'salah')).status).toBe(403);
    expect((await h.webhook('alpha', upd, null)).status).toBe(403);
    expect((await h.webhook('alpha', upd, SECRET)).status).toBe(200);
  });

  it('bot tidak dikenal 404, JSON rusak 400, GET 405', async () => {
    const h = new Harness();
    expect((await h.webhook('gamma', h.nextUpdate(h.humanMessage('x')))).status).toBe(404);
    expect((await h.webhook('alpha', '{rusak')).status).toBe(400);
    expect((await h.fetch(new Request('https://worker.test/webhook/alpha'))).status).toBe(405);
  });
});

describe('perintah grup', () => {
  it('/demo dari admin memulai percakapan, hanya satu bot yang menjawab', async () => {
    const h = new Harness();
    const msg = h.humanMessage('/demo cs_komplain');
    for (const b of TEST_BOTS) await h.webhook(b.name, h.nextUpdate(msg));
    expect(h.sent()).toHaveLength(1);
    expect(String((h.sent()[0].body as Record<string, unknown>).text)).toContain('Customer Service');
  });

  it('/demo dari non-admin diabaikan; /demonstrate bukan perintah', async () => {
    const h = new Harness();
    await h.webhook('alpha', h.nextUpdate(h.humanMessage('/demo', 7777)));
    await h.webhook('alpha', h.nextUpdate(h.humanMessage('/demonstrate')));
    expect(h.calls).toHaveLength(0);
  });

  it('/demo@bot_lain hanya dijawab bot yang disebut', async () => {
    const h = new Harness();
    const msg = h.humanMessage(`/help@${TEST_BOTS[1].username}`);
    for (const b of TEST_BOTS) await h.webhook(b.name, h.nextUpdate(msg));
    expect(h.sent()).toHaveLength(1);
    expect(h.sent()[0].bot).toBe('beta');
  });

  it('/report mengirim berkas xlsx; /report csv mengirim CSV', async () => {
    const h = new Harness();
    await h.webhook('alpha', h.nextUpdate(h.humanMessage('/report')));
    await h.webhook('alpha', h.nextUpdate(h.humanMessage('/report csv 2026-01-01 2026-12-31')));
    const docs = h.calls.filter((c) => c.method === 'sendDocument');
    expect(docs).toHaveLength(2);
    const f1 = (docs[0].body as FormData).get('document') as File;
    const f2 = (docs[1].body as FormData).get('document') as File;
    expect(f1.name).toBe('laporan-bot.xlsx');
    expect(f2.name).toBe('laporan-bot-2026-01-01_2026-12-31.csv');
    expect(new Uint8Array(await f1.arrayBuffer()).slice(0, 2)).toEqual(new Uint8Array([0x50, 0x4b])); // "PK" zip
  });

  it('/report dengan argumen salah membalas pesan bantuan', async () => {
    const h = new Harness();
    await h.webhook('alpha', h.nextUpdate(h.humanMessage('/report kemarin', ADMIN_ID)));
    expect(String((h.sent()[0].body as Record<string, unknown>).text)).toMatch(/Argumen tidak dikenal/);
  });
});

describe('export', () => {
  async function seed(h: Harness) {
    await h.get('/demo?scenario=followup_demo');
    await h.pump();
    // Tambah baris tanggal lama untuk uji filter.
    await h.env.DB.prepare(
      "INSERT INTO log (date,time,template,message,sender,destination,conv_id,step,status,mode,scenario) VALUES ('2025-01-01','08:00:00','cs_komplain#1','lama','alpha','beta',0,1,'failed: x','template','cs_komplain')",
    ).run();
  }

  it('butuh ADMIN_KEY', async () => {
    const h = new Harness();
    expect((await h.get('/export', false)).status).toBe(403);
    expect((await h.get('/export.xlsx', false)).status).toBe(403);
    expect((await h.fetch(new Request('https://worker.test/export?key=test-admin-key-1234567890'))).status).toBe(200);
  });

  it('CSV memiliki kolom yang benar dan filter tanggal', async () => {
    const h = new Harness();
    await seed(h);
    const csv = await (await h.get('/export')).text();
    const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
    expect(lines[0]).toBe('Date,Time,Template,Message,Sender,Destination,Status,Mode');
    expect(lines).toHaveLength(1 + 4 + 1);

    const filtered = await (await h.get('/export?from=2025-01-01&to=2025-01-31')).text();
    expect(filtered.split('\r\n')).toHaveLength(2);
    expect((await h.get('/export?from=2025-13-01')).status).toBe(400);
    expect((await h.get('/export?from=2025-02-01&to=2025-01-01')).status).toBe(400);
  });

  it('XLSX berisi sheet Log (kolom benar, freeze, autofilter) dan Ringkasan', async () => {
    const h = new Harness();
    await seed(h);
    const res = await h.get('/export.xlsx');
    expect(res.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(res.headers.get('content-disposition')).toContain('laporan-bot.xlsx');
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const wb = strFromU8(files['xl/workbook.xml']);
    expect(wb).toContain('name="Log"');
    expect(wb).toContain('name="Ringkasan"');

    const log = strFromU8(files['xl/worksheets/sheet1.xml']);
    const header = [...log.matchAll(/<row r="1">(.*?)<\/row>/g)][0][1];
    const headerTexts = [...header.matchAll(/<t xml:space="preserve">(.*?)<\/t>/g)].map((m) => m[1]);
    expect(headerTexts).toEqual(['Date', 'Time', 'Template', 'Message', 'Sender', 'Destination', 'Status', 'Mode']);
    expect(header).toContain('s="1"'); // gaya header tebal
    expect(log).toContain('state="frozen"');
    expect(log).toContain('<autoFilter ref="A1:H6"/>');

    const sum = strFromU8(files['xl/worksheets/sheet2.xml']);
    for (const t of ['Per hari', 'Per pasangan bot', 'Per skenario', '% Gagal', 'alpha ↔ beta', 'followup_demo']) expect(sum).toContain(t);
    // 5 baris, 1 gagal -> 0.2
    expect(sum).toMatch(/<c r="E5" s="3"><v>0.2<\/v><\/c>/);
  });

  it('format tidak dikenal 404', async () => {
    const h = new Harness();
    expect((await h.get('/export.pdf')).status).toBe(404);
  });
});

describe('health & konfigurasi', () => {
  it('health tidak membocorkan secret', async () => {
    const h = new Harness();
    const body = await (await h.get('/', false)).text();
    expect(body).toContain('"bots":2');
    for (const b of TEST_BOTS) expect(body).not.toContain(b.token);
  });

  it('konfigurasi salah: 500 dengan detail hanya untuk admin', async () => {
    const h = new Harness({ BOTS_JSON: '[{"name":"solo","username":"solo_bot","token":"1:x"}]' });
    const anon = (await (await h.get('/', false)).json()) as { problems?: string[] };
    expect(anon.problems).toBeUndefined();
    const res = await h.get('/');
    expect(res.status).toBe(500);
    const admin = (await res.json()) as { problems: string[] };
    expect(admin.problems.join('\n')).toMatch(/minimal 2 bot/);
  });

  it('/setup mendaftarkan webhook dan pengaturan bot-to-bot untuk tiap bot', async () => {
    const h = new Harness();
    const out = (await (await h.get('/setup')).json()) as { bot: string; webhook: { ok: boolean } }[];
    expect(out.map((o) => o.bot)).toEqual(['alpha', 'beta']);
    const hooks = h.calls.filter((c) => c.method === 'setWebhook');
    expect(hooks).toHaveLength(2);
    expect(hooks[0].body).toMatchObject({ url: 'https://worker.test/webhook/alpha', secret_token: SECRET, allowed_updates: ['message'] });
    const settings = h.calls.filter((c) => c.method === 'setMySettings');
    expect(settings[0].body).toMatchObject({ can_communicate_with_bots: true, can_read_all_group_messages: true });
  });

  it('log tidak menyimpan token', async () => {
    const h = new Harness();
    h.failures.push({ method: 'sendMessage', description: `Unauthorized bot${TEST_BOTS[0].token}` });
    await h.get('/demo');
    const rows = await logRows();
    for (const b of TEST_BOTS) expect(JSON.stringify(rows)).not.toContain(b.token);
  });
});
