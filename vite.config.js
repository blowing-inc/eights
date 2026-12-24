import { defineConfig } from 'vite'
import { build } from './vite.build.js'
import react from '@vitejs/plugin-react'

import { checkBackend } from './scripts/check-backend.js'

// The shared Terraform project publishes dist directly from npm run build.
const pages = process.env.CF_PAGES === '1'
if (pages) {
  const { VITE_SUPABASE_URL: url, VITE_SUPABASE_ANON_KEY: key } = process.env
  await checkBackend(url?.match(/^https:\/\/([a-z0-9]+)\.supabase\.co$/)?.[1], url, key)
}

export default defineConfig({
  build,
  plugins: [react(), !pages && (await import('@cloudflare/vite-plugin')).cloudflare()],
  test: {
    pool: 'forks',
    exclude: ['**/node_modules/**', '**/.git/**', 'supabase/.temp/**'], // copies made for a running stack
    coverage: {
      provider: 'v8',
      include: [
        'src/adminLogic.js',
        'src/awards.js',
        'src/bracketRules.js',
        'src/bracketStory.js',
        'src/brackets/bracketLayout.js',
        'src/deferred.js',
        'src/gameLogic.js',
        'src/lineage.js',
        'src/matchup.js',
        'src/motionPreference.js',
        'src/narrative.js',
        'src/portraits.js',
        'src/portraitSave.js',
        'src/resultEvents.js',
      ],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
      },
    },
  },
})