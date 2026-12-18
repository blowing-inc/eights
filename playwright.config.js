import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:4174'
export default defineConfig({
  testDir: './browser',
  testMatch: '**/*.pw.js',
  snapshotPathTemplate: '{testDir}/baselines/{projectName}/{arg}{ext}',
  updateSnapshots: 'none',
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  expect: { toHaveScreenshot: { fullPage: true, animations: 'disabled', maxDiffPixels: 0 } },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 }, colorScheme: 'light' } },
    { name: 'phone', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' } },
  ],
  webServer: {
    command: 'node_modules/.bin/vite --host 127.0.0.1 --port 4174 --strictPort --config browser/vite.js',
    url: baseURL,
    env: { VITE_SUPABASE_URL: baseURL, VITE_SUPABASE_ANON_KEY: 'fixture' },
  },
})
