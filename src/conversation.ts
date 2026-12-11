// Inti alur percakapan antar bot.
import type { Bot, Config, Env } from './config';
import {
  claimStep,
  countLastHour,
  createConversation,
  getConversation,
  insertLog,
  insertMessage,
  setStatus,
  type Conversation,
  type LogRow,
} from './db';
import { SCENARIOS, roleForStep, scenarioNames, type Role } from './scenarios';
import { botUsername, tg, type TgMessage } from './telegram';
import { rand, sleep } from './util';

/** Hook opsional dipanggil setiap baris log tercatat (dipakai sinkron Google Sheets). */
export type LogHook = (row: LogRow) => Promise<void>;

export interface Composed {
  text: string;
  /** true bila langkah ini menutup percakapan. */
  end: boolean;
  /** Catatan tambahan untuk kolom Status, mis. alasan fallback. */
  note?: string;
}

/** Penyusun isi pesan. Mode template di sini; mode llm disuntikkan dari llm.ts. */
export type Composer = (env: Env, cfg: Config, conv: Conversation, step: number) => Promise<Composed>;

export function composeTemplate(_env: Env, _cfg: Config, conv: Conversation, step: number): Promise<Composed> {
  const scenario = SCENARIOS[conv.scenario];
  const s = scenario.steps[step];
  return Promise.resolve({ text: s.text, end: step + 1 >= scenario.steps.length });
}

export interface Deps {
  compose: Composer;
  onLog?: LogHook;
}

function botByName(cfg: Config, name: string): Bot | undefined {
  return cfg.bots.find((b) => b.name === name);
}

export function tagFor(convId: number): string {
  return `#c${convId}`;
}

/** Mengirim satu langkah. Langkah sudah diklaim oleh pemanggil. */
async function sendStep(
  env: Env,
  cfg: Config,
  deps: Deps,
  conv: Conversation,
  step: number,
  from: Bot,
  to: Bot,
  replyTo: number | null,
): Promise<{ ok: boolean; end: boolean }> {
  const composed = await deps.compose(env, cfg, conv, step);
  // Batas kedalaman berlaku di semua mode.
  const end = composed.end || step + 1 >= cfg.maxDepth;

  const toUsername = await botUsername(to);

  // Tandai selesai SEBELUM mengirim: balasan bot lawan bisa datang lebih cepat dari UPDATE berikutnya.
  if (end) await setStatus(env, conv.id, 'done');

  const [dmin, dmax] = cfg.typingDelay;
  if (dmax > 0) {
    await tg(from, 'sendChatAction', { chat_id: cfg.chatId, action: 'typing' });
    await sleep(rand(dmin, dmax));
  }

  const payload: Record<string, unknown> = {
    chat_id: cfg.chatId,
    text: `@${toUsername} ${composed.text}\n${tagFor(conv.id)}`,
    link_preview_options: { is_disabled: true },
  };
  // allow_sending_without_reply: tetap terkirim walau pesan yang dibalas sudah dihapus.
  if (replyTo) payload.reply_parameters = { message_id: replyTo, allow_sending_without_reply: true };
  // Tanpa username lawan, mention tidak bisa dibuat dan bot lawan mungkin tidak menerima pesan.
  const res = toUsername
    ? await tg<TgMessage>(from, 'sendMessage', payload)
    : { ok: false, description: `username bot ${to.name} tidak diketahui (getMe gagal)` };

  let status = res.ok ? 'sent' : `failed: ${res.description || 'unknown'}`;
  if (res.ok && composed.note) status = `sent (${composed.note})`;
  const row = await insertLog(env, {
    template: `${conv.scenario}#${step + 1}`,
    message: composed.text,
    sender: from.name,
    destination: to.name,
    convId: conv.id,
    step: step + 1,
    status,
    mode: conv.mode,
    scenario: conv.scenario,
  });
  if (deps.onLog) {
    try {
      await deps.onLog(row);
    } catch (e) {
      console.error('onLog error', e);
    }
  }
  if (res.ok) {
    // Riwayat untuk konteks LLM.
    await insertMessage(env, conv.id, step + 1, from.name, roleForStep(SCENARIOS[conv.scenario], step), composed.text);
  } else {
    await setStatus(env, conv.id, 'failed');
  }
  return { ok: res.ok, end };
}

export interface StartResult {
  ok: boolean;
  error?: string;
  conv_id?: number;
  scenario?: string;
  from?: string;
  to?: string;
}

/** Memulai percakapan baru (dari Cron, /demo, atau endpoint /demo). */
export async function startConversation(
  env: Env,
  cfg: Config,
  deps: Deps,
  scenarioName?: string | null,
): Promise<StartResult> {
  const names = scenarioNames();
  if (scenarioName && !SCENARIOS[scenarioName]) {
    return { ok: false, error: `Skenario "${scenarioName}" tidak ada. Pilihan: ${names.join(', ')}` };
  }
  if ((await countLastHour(env)) >= cfg.maxPerHour) return { ok: false, error: 'Batas pesan per jam tercapai' };

  const scenario = scenarioName || names[rand(0, names.length - 1)];
  const i = rand(0, cfg.bots.length - 1);
  let j = rand(0, cfg.bots.length - 2);
  if (j >= i) j++;
  const botA = cfg.bots[i];
  const botB = cfg.bots[j];

  const conv = await createConversation(env, scenario, botA.name, botB.name, cfg.mode);
  const r = await sendStep(env, cfg, deps, conv, 0, botA, botB, null);
  return { ok: r.ok, error: r.ok ? undefined : 'Gagal mengirim pesan pertama, lihat log', conv_id: conv.id, scenario, from: botA.name, to: botB.name };
}

/** Bot `me` menerima pesan dari bot lain di grup. Balas bila memang gilirannya. */
export async function handleBotMessage(env: Env, cfg: Config, deps: Deps, me: Bot, msg: TgMessage): Promise<void> {
  // Kenali pengirim dari ID pengguna (angka di token), tidak bergantung pada username.
  const fromId = msg.from?.id;
  if (!fromId || fromId === me.id) return;
  const sender = cfg.bots.find((b) => b.id === fromId);
  if (!sender) return; // bot asing di grup: abaikan

  const m = (msg.text || '').match(/#c(\d+)\b/);
  if (!m) return;
  const conv = await getConversation(env, Number(m[1]));
  if (!conv || conv.status !== 'active') return;
  const scenario = SCENARIOS[conv.scenario];
  if (!scenario) {
    await setStatus(env, conv.id, 'failed');
    return;
  }

  const step = conv.step;
  // Pengaman loop: kedalaman maksimum atau template habis (mode template) -> tutup.
  if (step >= cfg.maxDepth || (conv.mode === 'template' && step >= scenario.steps.length)) {
    await setStatus(env, conv.id, 'done', true);
    return;
  }

  // Hanya bot yang gilirannya yang membalas, dan hanya kepada lawan bicaranya.
  const role: Role = roleForStep(scenario, step);
  const expected = role === 'A' ? conv.bot_a : conv.bot_b;
  if (expected !== me.name) return;
  const otherName = role === 'A' ? conv.bot_b : conv.bot_a;
  if (sender.name !== otherName) return;
  const other = botByName(cfg, otherName);
  if (!other) {
    await setStatus(env, conv.id, 'failed');
    return;
  }

  if ((await countLastHour(env)) >= cfg.maxPerHour) {
    await setStatus(env, conv.id, 'rate_limited', true);
    return;
  }

  // Klaim langkah secara atomik supaya tidak terbalas dua kali.
  if (!(await claimStep(env, conv.id, step))) return;

  await sendStep(env, cfg, deps, conv, step, me, other, msg.message_id);
}
