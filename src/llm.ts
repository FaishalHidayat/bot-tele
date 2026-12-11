// Mode agentic: balasan dinamis lewat Workers AI dengan fallback ke template.
import type { Config, Env } from './config';
import { composeTemplate, type Composed, type Composer } from './conversation';
import { addTokens, getMessages, getTokensToday, type Conversation } from './db';
import { personaFor } from './personas';
import { FALLBACK_CLOSING, SCENARIOS, roleForStep, type Role } from './scenarios';

/** Token penanda akhir percakapan yang diminta dari LLM. */
export const END_TOKEN = '[SELESAI]';

const MAX_TOKENS_PER_CALL = 160;

type ChatMsg = { role: 'system' | 'user' | 'assistant'; content: string };

export function buildPrompt(cfg: Config, conv: Conversation, step: number, history: { role: string; text: string }[]): ChatMsg[] {
  const scenario = SCENARIOS[conv.scenario];
  const role = roleForStep(scenario, step);
  const otherRole: Role = role === 'A' ? 'B' : 'A';
  const me = personaFor(conv.scenario, role);
  const other = personaFor(conv.scenario, otherRole);
  const last = step + 1 >= cfg.maxDepth;

  const system = [
    'Kamu adalah bot Telegram dalam SIMULASI percakapan antar bot untuk demo internal. Kamu tetap bot dan tidak pernah mengaku manusia.',
    `Topik: ${scenario.title}.`,
    `Peranmu: ${me.role}. Gaya: ${me.persona}. Tujuan: ${me.goal}.`,
    `Lawan bicaramu: ${other.role}.`,
    'Aturan: jawab dalam Bahasa Indonesia, maksimal 2 kalimat pendek, tanpa tautan, nomor telepon, email, atau data pribadi asli. Jangan menulis @username, tagar, atau label peran.',
    `Jika percakapan sudah tuntas secara wajar, akhiri balasanmu dengan ${END_TOKEN}.`,
    `Ini giliran ke-${step + 1} dari maksimal ${cfg.maxDepth}.`,
    last ? `Ini giliran TERAKHIR: tutup percakapan dengan sopan dan akhiri dengan ${END_TOKEN}.` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const msgs: ChatMsg[] = [{ role: 'system', content: system }];
  for (const h of history) msgs.push({ role: h.role === role ? 'assistant' : 'user', content: h.text });
  if (!history.length) msgs.push({ role: 'user', content: '(Mulai percakapan sesuai peran dan tujuanmu.)' });
  return msgs;
}

// ---------------------------------------------------------------
// Pembersihan & filter konten
// ---------------------------------------------------------------
const BLOCKLIST = [
  /\bhttps?:\/\//i,
  /\bwww\./i,
  /\b[\w.-]+\.(com|id|net|org|io|co)\b/i,
  /[\w.+-]+@[\w-]+\.[\w.]+/, // email
  /(\+62|\b0)\d[\d\s-]{7,}/, // nomor telepon
  /\b(anjing|bangsat|bajingan|babi|kontol|memek|goblok|tolol|kampret|ngentot)\b/i,
  /\b(saya|aku)\s+(adalah\s+)?(seorang\s+)?manusia\b/i, // bot tidak boleh mengaku manusia
];

export function sanitize(raw: string, maxChars: number): { text: string; end: boolean } {
  let t = raw ?? '';
  const end = t.includes(END_TOKEN) || /\[\s*selesai\s*\]/i.test(t);
  t = t
    .replace(/\[\s*selesai\s*\]/gi, ' ')
    .replace(/^\s*["'“”]+|["'“”]+\s*$/g, '')
    .replace(/^\s*[\p{L} ]{2,30}:\s+/u, '') // label peran di awal, mis. "Sales: "
    .replace(/@\w+/g, '')
    .replace(/#\w+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  // Maksimal 2 kalimat.
  // (spasi setelah tanda baca sebagai batas, agar "Rp250.000" tidak terpotong)
  t = t.split(/(?<=[.!?])\s+/).slice(0, 2).join(' ').trim();
  if (t.length > maxChars) {
    const cut = t.slice(0, maxChars - 1);
    const sp = cut.lastIndexOf(' ');
    t = (sp > maxChars * 0.6 ? cut.slice(0, sp) : cut).trim() + '…';
  }
  return { text: t, end };
}

export function contentProblem(text: string): string | null {
  if (text.length < 2) return 'balasan kosong';
  if (BLOCKLIST.some((re) => re.test(text))) return 'filter konten';
  return null;
}

// ---------------------------------------------------------------
// Panggilan Workers AI dengan timeout
// ---------------------------------------------------------------
class Timeout extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    p,
    new Promise<T>((_, rej) => {
      timer = setTimeout(() => rej(new Timeout('timeout')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

interface AiOutput {
  response?: string;
  usage?: { total_tokens?: number; prompt_tokens?: number; completion_tokens?: number };
}

const estimateTokens = (s: string) => Math.ceil(s.length / 4);

export async function callLlm(env: Env, cfg: Config, messages: ChatMsg[]): Promise<{ text: string; tokens: number }> {
  if (!env.AI) throw new Error('binding AI tidak ada');
  const run = env.AI.run.bind(env.AI) as unknown as (model: string, input: object) => Promise<AiOutput>;
  const out = await withTimeout(run(cfg.aiModel, { messages, max_tokens: MAX_TOKENS_PER_CALL, temperature: 0.7 }), cfg.llmTimeoutMs);
  const text = typeof out?.response === 'string' ? out.response : '';
  const tokens =
    out?.usage?.total_tokens ?? estimateTokens(messages.map((m) => m.content).join(' ')) + estimateTokens(text);
  return { text, tokens };
}

/** Fallback ke template: langkah template yang sama bila ada, selain itu kalimat penutup. */
async function fallback(env: Env, cfg: Config, conv: Conversation, step: number, reason: string): Promise<Composed> {
  const scenario = SCENARIOS[conv.scenario];
  const base = scenario.steps[step]
    ? await composeTemplate(env, cfg, conv, step)
    : { text: FALLBACK_CLOSING, end: true };
  return { ...base, note: `fallback template: ${reason}` };
}

export const composeLlm: Composer = async (env, cfg, conv, step) => {
  if (!env.AI) return fallback(env, cfg, conv, step, 'binding AI tidak ada');
  if (cfg.maxAiTokensPerDay <= 0 || (await getTokensToday(env)) >= cfg.maxAiTokensPerDay) {
    return fallback(env, cfg, conv, step, 'kuota token harian habis');
  }
  const history = await getMessages(env, conv.id);
  const messages = buildPrompt(cfg, conv, step, history);

  let raw: { text: string; tokens: number };
  try {
    raw = await callLlm(env, cfg, messages);
  } catch (e) {
    const reason = e instanceof Timeout ? 'timeout' : 'error LLM';
    console.warn('llm gagal', reason, String((e as Error)?.message ?? e).slice(0, 200));
    return fallback(env, cfg, conv, step, reason);
  }
  await addTokens(env, raw.tokens);

  const { text, end } = sanitize(raw.text, cfg.maxReplyChars);
  const problem = contentProblem(text);
  if (problem) return fallback(env, cfg, conv, step, problem);
  // Pembuka tidak boleh langsung menutup percakapan.
  return { text, end: end && step > 0 };
};

/** Pilih penyusun pesan berdasarkan mode percakapan (bukan mode saat ini), agar konsisten. */
export const composeAuto: Composer = (env, cfg, conv, step) =>
  conv.mode === 'llm' ? composeLlm(env, cfg, conv, step) : composeTemplate(env, cfg, conv, step);
