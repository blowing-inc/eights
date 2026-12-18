import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:4174'
const stack = process.env.EIGHTS_STACK
export default defineConfig({
  testDir: './browser',
  testMatch: stack ? '**/*.live.js' : '**/*.pw.js',
  timeout: stack ? 210_000 : 30_000,
  snapshotPathTemplate: '{testDir}/baselines/{projectName}/{arg}{ext}',
  updateSnapshots: 'none',
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL, screenshot: 'only-on-failure', trace: stack ? 'off' : 'retain-on-failure' },
  expect: { toHaveScreenshot: { fullPage: true, animations: 'disabled', maxDiffPixels: 0 } },
  projects: stack ? [{ name: 'multiplayer' }] : [
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 }, colorScheme: 'light' } },
    { name: 'phone', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' } },
  ],
  webServer: {
    command: 'node_modules/.bin/vite --host 127.0.0.1 --port 4174 --strictPort --config browser/vite.js',
    url: baseURL,
    env: { VITE_SUPABASE_URL: baseURL, VITE_SUPABASE_ANON_KEY: stack ? process.env.SUPABASE_ANON_KEY : 'fixture' },
  },
})
