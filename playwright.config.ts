import { defineConfig } from '@playwright/test';

const port = process.env.PW_PORT ?? '8788';

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
  },
  webServer: {
    command: `PORT=${port} STATIC_DIR=../web/dist CORS_ORIGIN=http://127.0.0.1:${port} npm run start -w @coach/api`,
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: !process.env.CI,
  },
});
