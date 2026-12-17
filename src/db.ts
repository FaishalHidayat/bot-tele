// Akses D1. Semua query di satu tempat.
import type { Env, Mode } from './config';
import { wibNow } from './util';

export type ConvStatus = 'active' | 'done' | 'failed' | 'stalled' | 'rate_limited' | 'stopped';

export interface Conversation {
  id: number;
  scenario: string;
  bot_a: string;
  bot_b: string;
  step: number;
  status: ConvStatus;
  mode: Mode;
  started_at: string;
  updated_at: string | null;
}

export interface LogRow {
  date: string;
  time: string;
  template: string;
  message: string;
  sender: string;
  destination: string;
  status: string;
  mode: string;
  scenario: string;
}

export interface LogInput {
  template: string;
  message: string;
  sender: string;
  destination: string;
  convId: number;
  step: number;
  status: string;
  mode: Mode;
  scenario: string;
}

/** Jumlah percobaan kirim (berhasil maupun gagal) dalam 1 jam terakhir. */
export async function countLastHour(env: Env): Promise<number> {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM log WHERE created_at > datetime('now','-1 hour')").first<{
    n: number;
  }>();
  return r?.n ?? 0;
}

export async function createConversation(
  env: Env,
  scenario: string,
  botA: string,
  botB: string,
  mode: Mode,
): Promise<Conversation> {
  // step langsung 1 = langkah pertama sudah "diklaim" oleh pembuka sebelum pesan dikirim,
  // sehingga balasan yang datang sangat cepat tidak melihat step 0 lalu diam.
  const row = await env.DB.prepare(
    "INSERT INTO conversations (scenario, bot_a, bot_b, step, status, mode, updated_at) VALUES (?,?,?,1,'active',?,datetime('now')) RETURNING *",
  )
    .bind(scenario, botA, botB, mode)
    .first<Conversation>();
  if (!row) throw new Error('gagal membuat percakapan');
  return row;
}

export async function getConversation(env: Env, id: number): Promise<Conversation | null> {
  return env.DB.prepare('SELECT * FROM conversations WHERE id = ?').bind(id).first<Conversation>();
}

/** Klaim langkah secara atomik. Hanya satu pemanggil yang berhasil untuk (id, step). */
export async function claimStep(env: Env, id: number, step: number): Promise<boolean> {
  const r = await env.DB.prepare(
    "UPDATE conversations SET step = step + 1, updated_at = datetime('now') WHERE id = ? AND step = ? AND status = 'active'",
  )
    .bind(id, step)
    .run();
  return (r.meta.changes ?? 0) > 0;
}

export async function setStatus(env: Env, id: number, status: ConvStatus, onlyIfActive = false): Promise<void> {
  await env.DB.prepare(
    `UPDATE conversations SET status = ?, updated_at = datetime('now') WHERE id = ?${onlyIfActive ? " AND status = 'active'" : ''}`,
  )
    .bind(status, id)
    .run();
}

/** Deduplikasi update per bot. true = update baru, false = sudah pernah diproses. */
export async function markSeen(env: Env, bot: string, updateId: number): Promise<boolean> {
  const r = await env.DB.prepare(
    "INSERT OR IGNORE INTO seen_updates (bot, update_id, created_at) VALUES (?,?,datetime('now'))",
  )
    .bind(bot, updateId)
    .run();
  return (r.meta.changes ?? 0) > 0;
}

export async function insertLog(env: Env, row: LogInput): Promise<LogRow> {
  const { date, time } = wibNow();
  await env.DB.prepare(
    'INSERT INTO log (date, time, template, message, sender, destination, conv_id, step, status, mode, scenario) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
  )
    .bind(date, time, row.template, row.message, row.sender, row.destination, row.convId, row.step, row.status, row.mode, row.scenario)
    .run();
  return {
    date,
    time,
    template: row.template,
    message: row.message,
    sender: row.sender,
    destination: row.destination,
    status: row.status,
    mode: row.mode,
    scenario: row.scenario,
  };
}

export async function queryLog(env: Env, from?: string, to?: string): Promise<LogRow[]> {
  const where: string[] = [];
  const binds: string[] = [];
  if (from) {
    where.push('date >= ?');
    binds.push(from);
  }
  if (to) {
    where.push('date <= ?');
    binds.push(to);
  }
  const sql =
    "SELECT date, time, template, message, sender, destination, status, COALESCE(mode,'template') AS mode, COALESCE(scenario,'') AS scenario FROM log" +
    (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
    ' ORDER BY id';
  const { results } = await env.DB.prepare(sql)
    .bind(...binds)
    .all<LogRow>();
  return results;
}

/** Pemeliharaan berkala (dipanggil Cron): tutup percakapan macet & bersihkan dedup lama. */
export async function maintenance(env: Env): Promise<{ stalled: number; purged: number }> {
  const [a, b] = await env.DB.batch([
    env.DB.prepare(
      "UPDATE conversations SET status = 'stalled', updated_at = datetime('now') WHERE status = 'active' AND COALESCE(updated_at, started_at) < datetime('now','-15 minutes')",
    ),
    env.DB.prepare("DELETE FROM seen_updates WHERE COALESCE(created_at, '1970-01-01') < datetime('now','-3 days')"),
  ]);
  return { stalled: a.meta.changes ?? 0, purged: b.meta.changes ?? 0 };
}

// ---------------------------------------------------------------
// Riwayat pesan & pemakaian token (mode llm)
// ---------------------------------------------------------------
export interface MessageRow {
  step: number;
  sender: string;
  role: string;
  text: string;
}

export async function insertMessage(env: Env, convId: number, step: number, sender: string, role: string, text: string) {
  await env.DB.prepare('INSERT INTO messages (conv_id, step, sender, role, text) VALUES (?,?,?,?,?)')
    .bind(convId, step, sender, role, text)
    .run();
}

export async function getMessages(env: Env, convId: number, limit = 20): Promise<MessageRow[]> {
  const { results } = await env.DB.prepare(
    'SELECT step, sender, role, text FROM (SELECT * FROM messages WHERE conv_id = ? ORDER BY step DESC LIMIT ?) ORDER BY step',
  )
    .bind(convId, limit)
    .all<MessageRow>();
  return results;
}

export async function getTokensToday(env: Env): Promise<number> {
  const r = await env.DB.prepare('SELECT tokens FROM ai_usage WHERE date = ?').bind(wibNow().date).first<{ tokens: number }>();
  return r?.tokens ?? 0;
}

export async function addTokens(env: Env, tokens: number): Promise<void> {
  await env.DB.prepare(
    'INSERT INTO ai_usage (date, tokens, calls) VALUES (?, ?, 1) ON CONFLICT(date) DO UPDATE SET tokens = tokens + excluded.tokens, calls = calls + 1',
  )
    .bind(wibNow().date, Math.max(0, Math.round(tokens)))
    .run();
}

// ---------------------------------------------------------------
// Diagnostik grup lain (untuk menemukan CHAT_ID)
// ---------------------------------------------------------------
export async function recordForeignChat(env: Env, chatId: string, type: string, title: string, bot: string) {
  await env.DB.prepare(
    "INSERT INTO seen_chats (chat_id, type, title, bot, last_seen) VALUES (?,?,?,?,datetime('now')) ON CONFLICT(chat_id) DO UPDATE SET type=excluded.type, title=excluded.title, bot=excluded.bot, last_seen=excluded.last_seen",
  )
    .bind(chatId, type, title, bot)
    .run();
}

export async function listForeignChats(env: Env) {
  const { results } = await env.DB.prepare('SELECT chat_id, type, title, bot, last_seen FROM seen_chats ORDER BY last_seen DESC LIMIT 20').all();
  return results;
}

// ---------------------------------------------------------------
// /stop, /pause, /resume
// ---------------------------------------------------------------
/** Hentikan semua percakapan aktif. Balasan yang sedang dalam perjalanan ikut berhenti karena klaim langkah butuh status 'active'. */
export async function stopActiveConversations(env: Env): Promise<number> {
  const r = await env.DB.prepare(
    "UPDATE conversations SET status = 'stopped', updated_at = datetime('now') WHERE status = 'active'",
  ).run();
  return r.meta.changes ?? 0;
}

export async function isPaused(env: Env): Promise<boolean> {
  const r = await env.DB.prepare("SELECT value FROM settings WHERE key = 'paused'").first<{ value: string }>();
  return r?.value === '1';
}

export async function setPaused(env: Env, paused: boolean): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES ('paused', ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  )
    .bind(paused ? '1' : '0')
    .run();
}
