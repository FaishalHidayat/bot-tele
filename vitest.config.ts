import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';
import { TEST_BOTS } from './test/fixtures.ts';

export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.test.toml' },
        remoteBindings: false,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            BOTS_JSON: JSON.stringify(TEST_BOTS),
            CHAT_ID: '-1001234567890',
            ADMIN_USER_ID: '424242',
            WEBHOOK_SECRET: 'test_webhook_secret_123456',
            ADMIN_KEY: 'test-admin-key-1234567890',
            MAX_PER_HOUR: '50',
            MAX_DEPTH: '6',
            MODE: 'template',
            TYPING_DELAY_MS: '0,0',
          },
        },
      }),
    ],
    test: {
      setupFiles: ['./test/setup.ts'],
    },
  };
});
