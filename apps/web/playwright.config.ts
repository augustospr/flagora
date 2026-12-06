import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  use: { baseURL: 'http://localhost:5173' },
  webServer: [
    {
      command: 'npm run dev -w @flagora/api',
      url: 'http://localhost:3000/health',
      cwd: '../..',
      reuseExistingServer: true,
    },
    {
      command: 'npm run dev -w @flagora/web',
      url: 'http://localhost:5173',
      cwd: '../..',
      reuseExistingServer: true,
    },
  ],
});
