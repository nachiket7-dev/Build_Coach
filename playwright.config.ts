import { defineConfig } from '@playwright/test';

const port = process.env.PW_PORT ?? '8788';

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  expect: {
    timeout: 30_000,
  },
  use: {
    baseURL: `http://127.0.0.1:${port}`,
  },
  webServer: {
    command: 'npm run start -w @coach/api',
    env: {
      PORT: port,
      STATIC_DIR: '../web/dist',
      CORS_ORIGIN: `http://127.0.0.1:${port}`,
      ML_EMBED_MODE: process.env.ML_EMBED_MODE ?? 'lexical',
      ML_ALLOW_REMOTE: process.env.ML_ALLOW_REMOTE ?? 'false',
    },
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: !process.env.CI,
  },
});
