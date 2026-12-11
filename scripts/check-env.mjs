#!/usr/bin/env node
// Memeriksa kelengkapan konfigurasi sebelum deploy.
//
//   node scripts/check-env.mjs           -> cek wrangler.toml + daftar secret di Cloudflare (butuh `wrangler login`)
//   node scripts/check-env.mjs --local   -> cek wrangler.toml + .dev.vars (untuk `wrangler dev`)
//   node scripts/check-env.mjs --skip-secrets
//
// Nilai secret tidak pernah dicetak.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const local = args.has('--local');
const skipSecrets = args.has('--skip-secrets');

const errors = [];
const warnings = [];
const ok = [];
const PLACEHOLDER = /^ISI_/;

// ---------------------------------------------------------------
// wrangler.toml (parser sederhana: key = "value" per baris)
// ---------------------------------------------------------------
const tomlPath = join(root, 'wrangler.toml');
if (!existsSync(tomlPath)) {
  console.error('wrangler.toml tidak ditemukan');
  process.exit(1);
}
const toml = readFileSync(tomlPath, 'utf8');
const vars = {};
let section = '';
for (const line of toml.split(/\r?\n/)) {
  const sec = line.match(/^\s*\[+([^\]]+)\]+/);
  if (sec) {
    section = sec[1].trim();
    continue;
  }
  const kv = line.match(/^\s*([A-Za-z_][\w]*)\s*=\s*"([^"]*)"/);
  if (kv) vars[`${section}.${kv[1]}`] = kv[2];
}
const v = (k) => vars[`vars.${k}`];

/** Nilai yang dipakai saat `wrangler dev`: .dev.vars menimpa [vars]. */
function parseDotenv(path) {
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_]\w*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let val = m[2];
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    out[m[1]] = val;
  }
  return out;
}
const devVars = local ? parseDotenv(join(root, '.dev.vars')) : {};
const val = (k) => (devVars[k] !== undefined ? devVars[k] : v(k));

const dbId = vars['d1_databases.database_id'];
if (!local) {
  if (!dbId || PLACEHOLDER.test(dbId)) errors.push('database_id di wrangler.toml belum diisi (wrangler d1 create tg_bot_demo)');
  else ok.push('database_id terisi');
}

// CHAT_ID & ADMIN_USER_ID boleh di [vars] atau sebagai secret (disarankan untuk repo publik).
const asSecret = new Set();
const chatId = val('CHAT_ID');
if (chatId === undefined && !local) asSecret.add('CHAT_ID');
else if (!chatId || PLACEHOLDER.test(chatId)) errors.push('CHAT_ID belum diisi');
else if (!/^-\d+$/.test(chatId)) errors.push(`CHAT_ID harus angka negatif (ID grup), sekarang "${chatId}"`);
else ok.push(`CHAT_ID = ${chatId}`);

const adminId = val('ADMIN_USER_ID');
if (adminId === undefined && !local) asSecret.add('ADMIN_USER_ID');
else if (!adminId || PLACEHOLDER.test(adminId)) errors.push('ADMIN_USER_ID belum diisi');
else if (!/^\d+$/.test(adminId)) errors.push(`ADMIN_USER_ID harus angka, sekarang "${adminId}"`);
else ok.push(`ADMIN_USER_ID = ${adminId}`);

const mode = (val('MODE') || 'template').toLowerCase();
if (!['template', 'llm'].includes(mode)) errors.push(`MODE harus template|llm, sekarang "${mode}"`);
else ok.push(`MODE = ${mode}`);
if (mode === 'llm' && !/^\s*\[ai\]/m.test(toml)) errors.push('MODE=llm tetapi binding [ai] tidak ada di wrangler.toml');

for (const k of ['MAX_PER_HOUR', 'MAX_DEPTH']) {
  const n = Number(val(k));
  if (val(k) !== undefined && (!Number.isInteger(n) || n < 1)) errors.push(`${k} harus bilangan bulat >= 1`);
}

const sheets = (val('SHEETS_SYNC') || 'off').toLowerCase();
if (!['on', 'off'].includes(sheets)) errors.push('SHEETS_SYNC harus on|off');
if (sheets === 'on' && !val('SHEET_ID')) errors.push('SHEETS_SYNC=on tetapi SHEET_ID kosong');

// ---------------------------------------------------------------
// Secret
// ---------------------------------------------------------------
const required = ['BOTS_JSON', 'WEBHOOK_SECRET', 'ADMIN_KEY'];
if (sheets === 'on') required.push('GOOGLE_SERVICE_ACCOUNT_JSON');
required.push(...asSecret);

function checkBotsJson(raw) {
  let bots;
  try {
    bots = JSON.parse(raw);
  } catch {
    errors.push('BOTS_JSON bukan JSON valid');
    return;
  }
  if (!Array.isArray(bots) || bots.length < 2) {
    errors.push('BOTS_JSON harus array berisi minimal 2 bot');
    return;
  }
  bots.forEach((b, i) => {
    if (!/^[a-z0-9_-]{1,32}$/i.test(b?.name ?? '')) errors.push(`BOTS_JSON[${i}].name tidak valid`);
    if (!/bot$/i.test(String(b?.username ?? '').replace(/^@/, ''))) errors.push(`BOTS_JSON[${i}].username harus berakhiran "bot"`);
    if (!/^\d+:[A-Za-z0-9_-]{30,}$/.test(b?.token ?? '')) errors.push(`BOTS_JSON[${i}].token tidak terlihat seperti token BotFather`);
  });
  ok.push(`BOTS_JSON berisi ${bots.length} bot: ${bots.map((b) => b.name).join(', ')}`);
}

if (skipSecrets) {
  warnings.push('Pemeriksaan secret dilewati (--skip-secrets)');
} else if (local) {
  if (!existsSync(join(root, '.dev.vars'))) errors.push('.dev.vars tidak ada (salin dari .dev.vars.example)');
  for (const k of required) {
    if (!devVars[k]) errors.push(`${k} belum ada di .dev.vars`);
  }
  if (devVars.BOTS_JSON) checkBotsJson(devVars.BOTS_JSON);
  if (devVars.WEBHOOK_SECRET && !/^[A-Za-z0-9_-]{16,256}$/.test(devVars.WEBHOOK_SECRET)) {
    errors.push('WEBHOOK_SECRET harus 16-256 karakter A-Z a-z 0-9 _ -');
  }
  if (devVars.ADMIN_KEY && devVars.ADMIN_KEY.length < 16) errors.push('ADMIN_KEY minimal 16 karakter');
} else {
  let names = null;
  try {
    const out = execFileSync('npx', ['wrangler', 'secret', 'list', '--format', 'json'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    names = JSON.parse(out.slice(out.indexOf('['))).map((s) => s.name);
  } catch {
    warnings.push(
      'Tidak bisa membaca daftar secret dari Cloudflare (belum `wrangler login`, Worker belum ada, atau offline). Lewati dengan --skip-secrets bila yakin.',
    );
  }
  if (names) {
    for (const k of required) {
      if (names.includes(k)) ok.push(`secret ${k} ada`);
      else errors.push(`secret ${k} belum diisi: wrangler secret put ${k}`);
    }
  } else {
    errors.push('Secret tidak dapat diverifikasi');
  }
  if (process.env.BOTS_JSON) checkBotsJson(process.env.BOTS_JSON);
}

// ---------------------------------------------------------------
// Pastikan tidak ada token di file yang dilacak git
// ---------------------------------------------------------------
try {
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  const leak = /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/;
  for (const f of files) {
    if (f.startsWith('test/') || f.endsWith('.lock') || f === 'package-lock.json') continue;
    const p = join(root, f);
    if (!existsSync(p)) continue;
    if (leak.test(readFileSync(p, 'utf8'))) errors.push(`Kemungkinan token bot asli di file git: ${f}`);
  }
} catch {
  // bukan repo git: lewati
}

for (const m of ok) console.log(`  ✓ ${m}`);
for (const m of warnings) console.log(`  ! ${m}`);
for (const m of errors) console.log(`  ✗ ${m}`);
if (errors.length) {
  console.log(`\nKonfigurasi BELUM lengkap (${errors.length} masalah).`);
  process.exit(1);
}
console.log('\nKonfigurasi lengkap.');
