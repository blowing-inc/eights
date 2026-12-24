import { defineConfig } from '@playwright/test'
import { appURL as baseURL, motion } from './browser/motion.js'

const stack = process.env.EIGHTS_STACK
const storage = process.env.EIGHTS_STORAGE === '1'
const a11y = process.env.EIGHTS_A11Y === '1'
const perf = process.env.EIGHTS_PERF === '1'
const visual = process.env.EIGHTS_VISUAL === '1'
const matrix = [
  ['small', 320, 568], ['mobile', 390, 844], ['tablet', 768, 1024], ['wide', 1440, 900],
].flatMap(([device, width, height]) => ['light', 'dark'].map(colorScheme => ({
  name: device + '-' + colorScheme,
  use: { viewport: { width, height }, isMobile: width < 1000, hasTouch: width < 1000, colorScheme },
})))
export default defineConfig({
  testDir: './browser',
  testMatch: perf ? '**/*.perf.js' : stack ? storage ? '**/*.storage.js' : '**/*.live.js' : visual || a11y ? '**/*.visual.js' : '**/*.pw.js',
  workers: a11y ? 2 : visual ? 3 : stack ? 2 : undefined,
  timeout: stack ? 210_000 : 30_000,
  snapshotPathTemplate: '{testDir}/baselines/{projectName}/{arg}{ext}',
  updateSnapshots: 'none',
  reporter: [['list'], ['html', { open: 'never' }], ...(visual ? [['./browser/gallery.js']] : [])],
  // Performance is measured as a player gets it, movement included.
  use: { baseURL, ...(!perf && { storageState: motion('off') }), screenshot: 'only-on-failure', trace: stack ? 'off' : 'retain-on-failure' },
  expect: { toHaveScreenshot: { fullPage: true, animations: 'disabled', maxDiffPixels: 0 } },
  projects: a11y ? matrix.filter(p => ['small-dark', 'wide-light'].includes(p.name)) : perf ? [matrix.find(p => p.name === 'mobile-light')] : stack ? [{ name: 'multiplayer' }] : visual ? matrix : [
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 }, colorScheme: 'light' } },
    { name: 'phone', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' } },
  ],
  webServer: {
    command: perf ? 'node_modules/.bin/vite build --config browser/vite.js && node_modules/.bin/vite preview --config browser/vite.js --host 127.0.0.1 --port 4174 --strictPort' : 'node_modules/.bin/vite --host 127.0.0.1 --port 4174 --strictPort --config browser/vite.js',
    url: baseURL,
    env: { VITE_SUPABASE_URL: baseURL, VITE_SUPABASE_ANON_KEY: stack ? process.env.SUPABASE_ANON_KEY : 'fixture' },
  },
})
