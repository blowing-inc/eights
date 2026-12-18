import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { checkBackend } from './check-backend.js'

const { EIGHTS_PROJECT_REF: ref, VITE_SUPABASE_URL: url, VITE_SUPABASE_ANON_KEY: key } = process.env
if (process.env.CF_PAGES === '1') throw new Error('Use npm run build on Pages. Worker deployment requires CF_PAGES to be unset.')
await checkBackend(ref, url, key)

function run(script, ...args) {
  const result = spawnSync(process.execPath, [resolve('node_modules', script), ...args], { stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('Release stopped at ' + script)
}

run('vite/bin/vite.js', 'build')
const dir = '.cloudflare/output/v1/workers/default'
const worker = JSON.parse(readFileSync(dir + '/worker.config.json', 'utf8'))
const html = readFileSync(dir + '/assets/index.html', 'utf8')
const entry = html.match(/src="(\/assets\/index-[\w-]+\.js)"/)?.[1]
if (worker.name !== 'eights' || worker.assets?.notFoundHandling !== 'single-page-application' || !entry) {
  throw new Error('Unexpected Worker or entry point.')
}
const code = readFileSync(dir + '/assets' + entry, 'utf8')
if (!code.includes(url) || !code.includes(key)) throw new Error('The built app does not match the selected backend.')
run('cf/bin/cf', 'deploy', '--dry-run', '--prebuilt')
if (process.argv[2] === '--publish') run('cf/bin/cf', 'deploy', '--prebuilt')
