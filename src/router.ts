// HTTP router, webhook, perintah grup, dan Cron.
import { ConfigError, getConfig, type Bot, type Config, type Env } from './config';
import { handleBotMessage, startConversation, type Deps } from './conversation';
import {
  isPaused,
  listForeignChats,
  maintenance,
  markSeen,
  queryLog,
  recordForeignChat,
  setPaused,
  stopActiveConversations,
} from './db';
import { buildCsv, buildReportXlsx } from './export';
import { SCENARIOS, scenarioNames } from './scenarios';
import { botUsername, sendDocument, tg, type TgMessage, type TgUpdate } from './telegram';
import { isIsoDate, safeEqual, wibNow } from './util';

export type DepsFactory = (env: Env, cfg: Config) => Deps;

export interface Report {
  filename: string;
  contentType: string;
  body: string | Uint8Array<ArrayBuffer>;
}
export type ReportBuilder = (env: Env, cfg: Config, from?: string, to?: string) => Promise<Report>;

export interface AppOptions {
  deps: DepsFactory;
  /** Builder laporan per format. `csv` wajib; `xlsx` ditambahkan di Tahap 2. */
  reports: Record<string, ReportBuilder>;
  /** Route tambahan yang butuh ADMIN_KEY (mis. Google Sheets). */
  extraRoutes?: Record<string, (req: Request, env: Env, cfg: Config) => Promise<Response>>;
}

const json = (data: unknown, status = 200) => Response.json(data, { status });

export const csvReport: ReportBuilder = async (env, _cfg, from, to) => ({
  filename: reportName('csv', from, to),
  contentType: 'text/csv; charset=utf-8',
  body: buildCsv(await queryLog(env, from, to)),
});

export function reportName(ext: string, from?: string, to?: string): string {
  const range = from || to ? `-${from ?? 'awal'}_${to ?? wibNow().date}` : '';
  return `laporan-bot${range}.${ext}`;
}

function isAuthed(req: Request, url: URL, env: Env): boolean {
  const auth = req.headers.get('authorization');
  const bearer = auth?.startsWith('Bearer ') ? auth.slice(7) : null;
  return safeEqual(bearer ?? url.searchParams.get('key'), env.ADMIN_KEY);
}

/** Validasi ?from=&to= (YYYY-MM-DD). */
function dateRange(url: URL): { from?: string; to?: string; error?: string } {
  const from = url.searchParams.get('from') || undefined;
  const to = url.searchParams.get('to') || undefined;
  if (from && !isIsoDate(from)) return { error: 'from harus YYYY-MM-DD' };
  if (to && !isIsoDate(to)) return { error: 'to harus YYYY-MM-DD' };
  if (from && to && from > to) return { error: 'from tidak boleh setelah to' };
  return { from, to };
}

// ---------------------------------------------------------------
// Perintah manusia di grup (admin saja)
// ---------------------------------------------------------------
const COMMAND = /^\/(demo|report|help|stop|pause|resume)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/;

async function handleCommand(env: Env, cfg: Config, deps: Deps, me: Bot, msg: TgMessage, opts: AppOptions) {
  const m = (msg.text || '').trim().match(COMMAND);
  if (!m) return;
  const [, cmd, target, argStr = ''] = m;

  // Satu bot saja yang menjawab: bot yang disebut (@nama_bot) atau bot pertama.
  let addressed: Bot | undefined = cfg.bots[0];
  if (target) {
    // Perintah ditujukan ke @bot tertentu: hanya bot itu yang menjawab (bila memang bot kita).
    const mine = (await botUsername(me))?.toLowerCase() === target.toLowerCase();
    addressed = mine ? me : undefined;
  }
  if (!addressed || addressed.name !== me.name) return;
  if (String(msg.from?.id) !== cfg.adminUserId) return;

  const reply = (text: string) =>
    tg(me, 'sendMessage', {
      chat_id: cfg.chatId,
      text,
      reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
    });
  const args = argStr.trim().split(/\s+/).filter(Boolean);

  if (cmd === 'help') {
    await reply(
      [
        'Perintah (khusus admin):',
        '/demo [skenario] - mulai satu percakapan uji',
        '/stop - hentikan percakapan yang sedang berjalan',
        '/pause - jeda percakapan otomatis terjadwal',
        '/resume - lanjutkan percakapan otomatis terjadwal',
        '/report [csv|xlsx] [dari YYYY-MM-DD] [sampai YYYY-MM-DD] - kirim laporan',
        `Skenario: ${scenarioNames().join(', ')}`,
        `Mode: ${cfg.mode}`,
        `Jadwal otomatis: ${(await isPaused(env)) ? 'DIJEDA' : 'aktif'}`,
      ].join('\n'),
    );
    return;
  }

  if (cmd === 'stop') {
    const n = await stopActiveConversations(env);
    await reply(n ? `Dihentikan: ${n} percakapan.` : 'Tidak ada percakapan yang sedang berjalan.');
    return;
  }

  if (cmd === 'pause') {
    await setPaused(env, true);
    await reply('Percakapan otomatis terjadwal DIJEDA. /demo manual tetap bisa dipakai. Ketik /resume untuk melanjutkan.');
    return;
  }

  if (cmd === 'resume') {
    await setPaused(env, false);
    await reply('Percakapan otomatis terjadwal AKTIF lagi.');
    return;
  }

  if (cmd === 'demo') {
    const r = await startConversation(env, cfg, deps, args[0] || null);
    if (!r.ok) await reply(`Gagal: ${r.error || 'lihat log'}`);
    return;
  }

  // /report
  const formats = Object.keys(opts.reports);
  let format = formats.includes('xlsx') ? 'xlsx' : 'csv';
  const dates: string[] = [];
  for (const a of args) {
    if (formats.includes(a.toLowerCase())) format = a.toLowerCase();
    else if (isIsoDate(a)) dates.push(a);
    else {
      await reply(`Argumen tidak dikenal: ${a}. Contoh: /report xlsx 2026-12-01 2026-12-31`);
      return;
    }
  }
  const [from, to] = dates;
  if (from && to && from > to) {
    await reply('Tanggal awal tidak boleh setelah tanggal akhir.');
    return;
  }
  const rep = await opts.reports[format](env, cfg, from, to);
  const blob = new Blob([rep.body], { type: rep.contentType });
  const res = await sendDocument(me, cfg.chatId, blob, rep.filename, 'Laporan bot');
  if (!res.ok) await reply(`Gagal mengirim laporan: ${res.description}`);
}

export async function handleUpdate(
  env: Env,
  cfg: Config,
  deps: Deps,
  bot: Bot,
  update: TgUpdate,
  opts: AppOptions,
): Promise<void> {
  const msg = update.message;
  if (!msg?.chat) return;
  // Hanya grup uji milik sendiri; pesan dari grup/chat lain tidak dibalas, hanya dicatat
  // (ID + judul) agar CHAT_ID yang benar bisa dilihat di /chats.
  if (String(msg.chat.id) !== cfg.chatId) {
    if (msg.chat.type === 'group' || msg.chat.type === 'supergroup') {
      await recordForeignChat(env, String(msg.chat.id), msg.chat.type, msg.chat.title ?? '', bot.name);
    }
    return;
  }
  if (!msg.from) return;
  if (typeof update.update_id !== 'number') return;

  // Deduplikasi (Telegram mengulang webhook bila respons lambat/gagal).
  if (!(await markSeen(env, bot.name, update.update_id))) return;

  if (msg.from.is_bot) return handleBotMessage(env, cfg, deps, bot, msg);
  return handleCommand(env, cfg, deps, bot, msg, opts);
}

// ---------------------------------------------------------------
// /setup: daftarkan webhook dan periksa kesiapan tiap bot
// ---------------------------------------------------------------
async function setup(url: URL, env: Env, cfg: Config) {
  const out = [];
  for (const bot of cfg.bots) {
    const webhook = await tg(bot, 'setWebhook', {
      url: `${url.origin}/webhook/${bot.name}`,
      secret_token: env.WEBHOOK_SECRET,
      allowed_updates: ['message'],
      drop_pending_updates: true,
      max_connections: 10,
    });
    // Bot API 10.x: aktifkan komunikasi antar bot & matikan privacy mode lewat API.
    // Bila server menolak (versi lama), aktifkan manual di @BotFather.
    const settings = await tg(bot, 'setMySettings', {
      can_communicate_with_bots: true,
      can_read_all_group_messages: true,
    });
    const me = await tg<{ id: number; username?: string; can_read_all_group_messages?: boolean }>(bot, 'getMe', {});
    let member: { status?: string } | undefined;
    if (me.ok && me.result) {
      const r = await tg<{ status: string }>(bot, 'getChatMember', { chat_id: cfg.chatId, user_id: me.result.id });
      member = r.ok ? r.result : { status: `error: ${r.description}` };
    }
    const usernameMatches = !bot.username || me.result?.username?.toLowerCase() === bot.username.toLowerCase();
    out.push({
      bot: bot.name,
      webhook: { ok: webhook.ok, description: webhook.description },
      bot_to_bot_settings: { ok: settings.ok, description: settings.description },
      username: me.result?.username ?? null,
      token_valid: me.ok,
      username_matches: me.ok ? usernameMatches : null,
      privacy_mode_off: me.result?.can_read_all_group_messages ?? null,
      chat_member_status: member?.status ?? null,
    });
  }
  return out;
}

export function createApp(opts: AppOptions): ExportedHandler<Env> {
  return {
    async fetch(request, env, ctx) {
      const url = new URL(request.url);

      let cfg: Config;
      try {
        cfg = getConfig(env);
      } catch (e) {
        if (!(e instanceof ConfigError)) throw e;
        console.error(e.message);
        // Detail hanya untuk admin; tanpa ADMIN_KEY yang valid cukup status umum.
        const detail = env.ADMIN_KEY && isAuthed(request, url, env) ? e.problems : undefined;
        return json({ ok: false, error: 'Konfigurasi tidak valid', problems: detail }, 500);
      }

      // Webhook per bot: POST /webhook/<nama-bot>
      if (url.pathname.startsWith('/webhook/')) {
        if (request.method !== 'POST') return new Response('method not allowed', { status: 405 });
        if (!safeEqual(request.headers.get('X-Telegram-Bot-Api-Secret-Token'), env.WEBHOOK_SECRET)) {
          return new Response('forbidden', { status: 403 });
        }
        const bot = cfg.bots.find((b) => b.name === url.pathname.split('/')[2]);
        if (!bot) return new Response('unknown bot', { status: 404 });
        let update: TgUpdate;
        try {
          update = (await request.json()) as TgUpdate;
        } catch {
          return new Response('bad request', { status: 400 });
        }
        const deps = opts.deps(env, cfg);
        ctx.waitUntil(handleUpdate(env, cfg, deps, bot, update, opts).catch((e) => console.error('update error', e)));
        return new Response('ok');
      }

      if (url.pathname === '/' || url.pathname === '/health') {
        return json({ ok: true, service: 'tg-bot-demo', bots: cfg.bots.length, mode: cfg.mode });
      }

      if (!isAuthed(request, url, env)) return new Response('forbidden', { status: 403 });

      if (url.pathname === '/setup') return json(await setup(url, env, cfg));

      // Grup lain yang pernah mengirim update ke bot (bantu cari CHAT_ID yang benar).
      if (url.pathname === '/chats') return json({ configured_chat_id: cfg.chatId, other_groups_seen: await listForeignChats(env) });

      // Mulai satu percakapan uji manual: /demo?scenario=cs_komplain
      if (url.pathname === '/demo') {
        const name = url.searchParams.get('scenario');
        if (name && !SCENARIOS[name]) return json({ ok: false, error: `Skenario tidak ada. Pilihan: ${scenarioNames().join(', ')}` }, 400);
        const r = await startConversation(env, cfg, opts.deps(env, cfg), name);
        const status = r.ok ? 200 : r.error === 'Batas pesan per jam tercapai' ? 429 : 502;
        return json(r, status);
      }

      // Laporan: /export (CSV) atau /export.<format>
      const ex = url.pathname.match(/^\/export(?:\.([a-z]+))?$/);
      if (ex) {
        const builder = opts.reports[ex[1] ?? 'csv'];
        if (!builder) return new Response('format tidak didukung', { status: 404 });
        const range = dateRange(url);
        if (range.error) return json({ ok: false, error: range.error }, 400);
        const rep = await builder(env, cfg, range.from, range.to);
        return new Response(rep.body, {
          headers: {
            'content-type': rep.contentType,
            'content-disposition': `attachment; filename="${rep.filename}"`,
            'cache-control': 'no-store',
          },
        });
      }

      const extra = opts.extraRoutes?.[url.pathname];
      if (extra) return extra(request, env, cfg);

      return new Response('not found', { status: 404 });
    },

    async scheduled(_event, env, ctx) {
      let cfg: Config;
      try {
        cfg = getConfig(env);
      } catch (e) {
        console.error('cron: konfigurasi tidak valid', e);
        return;
      }
      ctx.waitUntil(
        (async () => {
          const m = await maintenance(env);
          if (m.stalled || m.purged) console.log('maintenance', m);
          if (await isPaused(env)) {
            console.log('cron: jadwal otomatis dijeda (/pause), percakapan tidak dimulai');
            return;
          }
          const r = await startConversation(env, cfg, opts.deps(env, cfg), null);
          if (!r.ok) console.warn('cron: percakapan tidak dimulai', r.error);
        })(),
      );
    },
  };
}

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export const xlsxReport: ReportBuilder = async (env, _cfg, from, to) => ({
  filename: reportName('xlsx', from, to),
  contentType: XLSX_TYPE,
  body: buildReportXlsx(await queryLog(env, from, to), { from, to }),
});
