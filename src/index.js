// Demo agentic AI: bot Telegram saling berkirim pesan template di grup milik sendiri.
// Semua bot berlabel bot (bukan menyamar sebagai manusia). Log disimpan di D1 dan bisa diunduh sebagai CSV/Excel.

// ---------------------------------------------------------------
// 1. TEMPLATE SKENARIO
//    from: 'A' = bot pembuka, 'B' = bot penjawab. Tambah/ubah sesuka Anda.
// ---------------------------------------------------------------
const SCENARIOS = {
  penawaran_paket: {
    steps: [
      { from: 'A', text: 'Halo, ini simulasi telesales. Kami punya paket internet rumah baru. Apakah Anda berminat?' },
      { from: 'B', text: 'Tertarik. Bisa dikirim detail kecepatan dan harganya?' },
      { from: 'A', text: 'Paket 50 Mbps, Rp250.000 per bulan, gratis pemasangan. Mau dilanjutkan?' },
      { from: 'B', text: 'Terima kasih, saya pertimbangkan dulu. Simulasi selesai.' },
    ],
  },
  cs_komplain: {
    steps: [
      { from: 'A', text: 'Halo Customer Service, pesanan saya belum sampai sejak 3 hari lalu.' },
      { from: 'B', text: 'Mohon maaf atas ketidaknyamanannya. Boleh sebutkan nomor pesanannya?' },
      { from: 'A', text: 'Nomor pesanan TEST-1024.' },
      { from: 'B', text: 'Pesanan TEST-1024 sedang dalam pengiriman, estimasi tiba besok. Ada lagi yang bisa dibantu?' },
      { from: 'A', text: 'Cukup, terima kasih. Simulasi selesai.' },
    ],
  },
  followup_demo: {
    steps: [
      { from: 'A', text: 'Selamat siang, kami follow-up demo produk kemarin. Ada pertanyaan tambahan?' },
      { from: 'B', text: 'Ada. Apakah bisa diintegrasikan dengan sistem CRM kami?' },
      { from: 'A', text: 'Bisa, lewat API dan webhook. Kami jadwalkan sesi teknis minggu depan?' },
      { from: 'B', text: 'Baik, tolong kirim opsi jadwalnya. Simulasi selesai.' },
    ],
  },
};

// ---------------------------------------------------------------
// 2. HELPER
// ---------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

function getBots(env) {
  // BOTS_JSON: [{"name":"alpha","username":"alpha_test_bot","token":"123:ABC"}, ...]
  return JSON.parse(env.BOTS_JSON);
}

function wibNow(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const g = (t) => parts.find((p) => p.type === t).value;
  return { date: `${g('year')}-${g('month')}-${g('day')}`, time: `${g('hour')}:${g('minute')}:${g('second')}` };
}

async function tg(bot, method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${bot.token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json();
}

async function writeLog(env, row) {
  const { date, time } = wibNow();
  await env.DB.prepare(
    'INSERT INTO log (date, time, template, message, sender, destination, conv_id, step, status) VALUES (?,?,?,?,?,?,?,?,?)'
  ).bind(date, time, row.template, row.message, row.sender, row.destination, row.convId, row.step, row.status).run();
}

// ---------------------------------------------------------------
// 3. KIRIM SATU LANGKAH PERCAKAPAN
// ---------------------------------------------------------------
async function sendStep(env, conv, fromBot, toBot, replyToMessageId) {
  const scenario = SCENARIOS[conv.scenario];
  const step = scenario.steps[conv.step];
  const text = `@${toBot.username} ${step.text}\n#c${conv.id}`;

  await tg(fromBot, 'sendChatAction', { chat_id: env.CHAT_ID, action: 'typing' });
  await sleep(rand(1200, 3000));

  const payload = { chat_id: env.CHAT_ID, text };
  if (replyToMessageId) payload.reply_parameters = { message_id: replyToMessageId };
  const res = await tg(fromBot, 'sendMessage', payload);

  await writeLog(env, {
    template: `${conv.scenario}#${conv.step + 1}`,
    message: step.text,
    sender: fromBot.name,
    destination: toBot.name,
    convId: conv.id,
    step: conv.step + 1,
    status: res.ok ? 'sent' : `failed: ${res.description || 'unknown'}`,
  });
  return res;
}

// ---------------------------------------------------------------
// 4. MULAI PERCAKAPAN BARU (dipanggil Cron atau /demo)
// ---------------------------------------------------------------
async function startConversation(env, scenarioName) {
  const bots = getBots(env);
  if (bots.length < 2) return { ok: false, error: 'Butuh minimal 2 bot di BOTS_JSON' };

  const maxPerHour = Number(env.MAX_PER_HOUR || 20);
  const cnt = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM log WHERE created_at > datetime('now','-1 hour')"
  ).first();
  if (cnt.n >= maxPerHour) return { ok: false, error: 'Batas pesan per jam tercapai' };

  const names = Object.keys(SCENARIOS);
  const scenario = scenarioName && SCENARIOS[scenarioName] ? scenarioName : names[rand(0, names.length - 1)];

  const i = rand(0, bots.length - 1);
  let j = rand(0, bots.length - 1);
  while (j === i) j = rand(0, bots.length - 1);
  const botA = bots[i];
  const botB = bots[j];

  const ins = await env.DB.prepare(
    'INSERT INTO conversations (scenario, bot_a, bot_b, step) VALUES (?,?,?,0)'
  ).bind(scenario, botA.name, botB.name).run();
  const conv = { id: ins.meta.last_row_id, scenario, bot_a: botA.name, bot_b: botB.name, step: 0 };

  const res = await sendStep(env, conv, botA, botB, null);
  if (res.ok) {
    await env.DB.prepare('UPDATE conversations SET step = 1 WHERE id = ? AND step = 0').bind(conv.id).run();
  } else {
    await env.DB.prepare("UPDATE conversations SET status = 'failed' WHERE id = ?").bind(conv.id).run();
  }
  return { ok: !!res.ok, conv_id: conv.id, scenario, from: botA.name, to: botB.name };
}

// ---------------------------------------------------------------
// 5. TERIMA PESAN DARI BOT LAIN -> BALAS SESUAI SKENARIO
// ---------------------------------------------------------------
async function handleBotMessage(env, bot, msg) {
  if (msg.from.username === bot.username) return;
  const m = (msg.text || '').match(/#c(\d+)\b/);
  if (!m) return;

  const conv = await env.DB.prepare('SELECT * FROM conversations WHERE id = ?').bind(Number(m[1])).first();
  if (!conv || conv.status !== 'active') return;

  const scenario = SCENARIOS[conv.scenario];
  const maxDepth = Number(env.MAX_DEPTH || 6);
  const next = scenario.steps[conv.step];

  // Pengaman loop: habis skenario atau melewati kedalaman maksimum -> tutup.
  if (!next || conv.step >= maxDepth) {
    await env.DB.prepare("UPDATE conversations SET status = 'done' WHERE id = ?").bind(conv.id).run();
    return;
  }

  // Hanya bot yang gilirannya yang membalas.
  const expectedName = next.from === 'A' ? conv.bot_a : conv.bot_b;
  if (expectedName !== bot.name) return;

  const bots = getBots(env);
  const otherName = expectedName === conv.bot_a ? conv.bot_b : conv.bot_a;
  const other = bots.find((b) => b.name === otherName);
  if (!other || msg.from.username !== other.username) return;

  // Klaim langkah secara atomik supaya tidak terbalas dua kali.
  const claim = await env.DB.prepare(
    'UPDATE conversations SET step = step + 1 WHERE id = ? AND step = ?'
  ).bind(conv.id, conv.step).run();
  if (!claim.meta.changes) return;

  const res = await sendStep(env, conv, bot, other, msg.message_id);
  if (!res.ok) {
    await env.DB.prepare("UPDATE conversations SET status = 'failed' WHERE id = ?").bind(conv.id).run();
    return;
  }
  if (conv.step + 1 >= scenario.steps.length) {
    await env.DB.prepare("UPDATE conversations SET status = 'done' WHERE id = ?").bind(conv.id).run();
  }
}

// ---------------------------------------------------------------
// 6. WEBHOOK
// ---------------------------------------------------------------
async function handleUpdate(env, bot, update) {
  const msg = update.message;
  if (!msg || String(msg.chat.id) !== String(env.CHAT_ID)) return;

  // Deduplikasi update.
  const seen = await env.DB.prepare(
    'INSERT OR IGNORE INTO seen_updates (bot, update_id) VALUES (?,?)'
  ).bind(bot.name, update.update_id).run();
  if (!seen.meta.changes) return;

  if (msg.from.is_bot) return handleBotMessage(env, bot, msg);

  // Perintah manusia (admin saja), dijawab bot pertama agar tidak dobel.
  const bots = getBots(env);
  if (bot.name !== bots[0].name) return;
  if (String(msg.from.id) !== String(env.ADMIN_USER_ID)) return;

  const text = msg.text || '';
  if (/^\/demo(@\w+)?/.test(text)) {
    const name = (text.split(/\s+/)[1] || '').trim();
    const r = await startConversation(env, name);
    if (!r.ok) await tg(bot, 'sendMessage', { chat_id: env.CHAT_ID, text: `Gagal: ${r.error || 'lihat log'}` });
  } else if (/^\/report(@\w+)?/.test(text)) {
    const csv = await buildCsv(env);
    const form = new FormData();
    form.append('chat_id', env.CHAT_ID);
    form.append('document', new Blob([csv], { type: 'text/csv' }), 'laporan-bot.csv');
    await fetch(`https://api.telegram.org/bot${bot.token}/sendDocument`, { method: 'POST', body: form });
  }
}

// ---------------------------------------------------------------
// 7. EXPORT (kolom: Date | Time | Template | Message | Sender | Destination | Status)
// ---------------------------------------------------------------
async function buildCsv(env) {
  const { results } = await env.DB.prepare(
    'SELECT date, time, template, message, sender, destination, status FROM log ORDER BY id'
  ).all();
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = ['Date', 'Time', 'Template', 'Message', 'Sender', 'Destination', 'Status'];
  const lines = results.map((r) =>
    [r.date, r.time, r.template, r.message, r.sender, r.destination, r.status].map(esc).join(',')
  );
  return '\uFEFF' + [header.join(','), ...lines].join('\r\n'); // BOM agar Excel membaca UTF-8
}

// ---------------------------------------------------------------
// 8. ROUTER
// ---------------------------------------------------------------
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const authed = url.searchParams.get('key') === env.ADMIN_KEY;

    // Webhook per bot: /webhook/<nama-bot>
    if (url.pathname.startsWith('/webhook/') && request.method === 'POST') {
      if (request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.WEBHOOK_SECRET) {
        return new Response('forbidden', { status: 403 });
      }
      const bot = getBots(env).find((b) => b.name === url.pathname.split('/')[2]);
      if (!bot) return new Response('unknown bot', { status: 404 });
      const update = await request.json();
      ctx.waitUntil(handleUpdate(env, bot, update).catch((e) => console.error('update error', e)));
      return new Response('ok');
    }

    if (!authed) return new Response('forbidden', { status: 403 });

    // Daftarkan webhook semua bot (jalankan sekali setelah deploy)
    if (url.pathname === '/setup') {
      const out = [];
      for (const bot of getBots(env)) {
        const r = await tg(bot, 'setWebhook', {
          url: `${url.origin}/webhook/${bot.name}`,
          secret_token: env.WEBHOOK_SECRET,
          allowed_updates: ['message'],
          drop_pending_updates: true,
        });
        out.push({ bot: bot.name, ok: r.ok, description: r.description });
      }
      return Response.json(out);
    }

    // Mulai satu percakapan uji manual: /demo?key=...&scenario=cs_komplain
    if (url.pathname === '/demo') {
      return Response.json(await startConversation(env, url.searchParams.get('scenario')));
    }

    // Unduh laporan: /export?key=...
    if (url.pathname === '/export') {
      return new Response(await buildCsv(env), {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': 'attachment; filename="laporan-bot.csv"',
        },
      });
    }

    return new Response('tg-bot-demo aktif');
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(startConversation(env, null));
  },
};
