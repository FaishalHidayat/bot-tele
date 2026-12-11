import { describe, expect, it } from 'vitest';
import { ConfigError, validateConfig, type Env } from '../src/config';
import { SCENARIOS } from '../src/scenarios';
import { PERSONAS } from '../src/personas';
import { signJwt } from '../src/sheets';
import { buildCsv } from '../src/export';
import { colName } from '../src/xlsx';
import { TEST_BOTS } from './fixtures.ts';

const base: Env = {
  DB: {} as D1Database,
  BOTS_JSON: JSON.stringify(TEST_BOTS),
  CHAT_ID: '-1001234567890',
  ADMIN_USER_ID: '424242',
  WEBHOOK_SECRET: 'test_webhook_secret_123456',
  ADMIN_KEY: 'test-admin-key-1234567890',
};

function problems(over: Partial<Env>): string[] {
  try {
    validateConfig({ ...base, ...over });
    return [];
  } catch (e) {
    if (e instanceof ConfigError) return e.problems;
    throw e;
  }
}

describe('validasi konfigurasi', () => {
  it('konfigurasi valid dengan nilai default', () => {
    const cfg = validateConfig(base);
    expect(cfg.bots).toHaveLength(2);
    expect(cfg).toMatchObject({ maxPerHour: 20, maxDepth: 6, mode: 'template', sheetsSync: false, aiModel: '@cf/meta/llama-3.1-8b-instruct' });
  });

  it('pesan error jelas untuk kesalahan umum', () => {
    expect(problems({ BOTS_JSON: '' })).toContain('BOTS_JSON belum diisi (wrangler secret put BOTS_JSON)');
    expect(problems({ BOTS_JSON: '{' })).toContain('BOTS_JSON bukan JSON yang valid');
    expect(problems({ BOTS_JSON: JSON.stringify([TEST_BOTS[0]]) }).join()).toMatch(/minimal 2 bot/);
    expect(problems({ BOTS_JSON: JSON.stringify([TEST_BOTS[0], TEST_BOTS[0]]) }).join()).toMatch(/lebih dari sekali/);
    expect(problems({ BOTS_JSON: JSON.stringify([{ ...TEST_BOTS[0], username: 'alpha' }, TEST_BOTS[1]]) }).join()).toMatch(/berakhiran "bot"/);
    expect(problems({ CHAT_ID: 'ISI_ID_GRUP_TELEGRAM' })).toContain('CHAT_ID belum diisi di wrangler.toml');
    expect(problems({ CHAT_ID: '12345' }).join()).toMatch(/angka negatif/);
    expect(problems({ WEBHOOK_SECRET: 'pendek' }).join()).toMatch(/16-256/);
    expect(problems({ MODE: 'ai' }).join()).toMatch(/MODE harus/);
    expect(problems({ MAX_DEPTH: '0' }).join()).toMatch(/MAX_DEPTH/);
    expect(problems({ SHEETS_SYNC: 'on' }).join()).toMatch(/SHEET_ID/);
  });
});

describe('skenario & persona', () => {
  it('setiap skenario bergantian A/B dimulai A, dan punya persona', () => {
    for (const [name, s] of Object.entries(SCENARIOS)) {
      s.steps.forEach((st, i) => expect(st.from, `${name}#${i + 1}`).toBe(i % 2 === 0 ? 'A' : 'B'));
      expect(PERSONAS[name], name).toBeDefined();
    }
  });
});

describe('google sheets', () => {
  it('JWT RS256 bisa diverifikasi dengan kunci publik', async () => {
    const kp = (await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      true,
      ['sign', 'verify'],
    )) as CryptoKeyPair;
    const pkcs8 = new Uint8Array((await crypto.subtle.exportKey('pkcs8', kp.privateKey)) as ArrayBuffer);
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8)).replace(/(.{64})/g, '$1\n')}\n-----END PRIVATE KEY-----\n`;
    const jwt = await signJwt({ client_email: 'sa@proj.iam.gserviceaccount.com', private_key: pem }, 1_700_000_000);
    const [h, c, s] = jwt.split('.');
    const dec = (x: string) => Uint8Array.from(atob(x.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', kp.publicKey, dec(s), new TextEncoder().encode(`${h}.${c}`));
    expect(ok).toBe(true);
    const claims = JSON.parse(new TextDecoder().decode(dec(c)));
    expect(claims).toMatchObject({ iss: 'sa@proj.iam.gserviceaccount.com', aud: 'https://oauth2.googleapis.com/token', exp: 1_700_003_600 });
  });
});

describe('helper export', () => {
  it('nama kolom Excel', () => {
    expect([0, 7, 25, 26, 27, 701, 702].map(colName)).toEqual(['A', 'H', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
  });
  it('CSV mencegah formula injection dan meng-escape kutip', () => {
    const csv = buildCsv([
      { date: 'd', time: 't', template: 'x', message: '=HYPERLINK("a")', sender: 's', destination: 'd', status: 'sent', mode: 'template', scenario: 'x' },
    ]);
    expect(csv).toContain(`"'=HYPERLINK(""a"")"`);
  });
});
