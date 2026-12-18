import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const { EIGHTS_PROJECT_REF: ref, VITE_SUPABASE_URL: url, VITE_SUPABASE_ANON_KEY: key } = process.env
if (!/^[a-z0-9]{20}$/.test(ref || '') || url !== 'https://' + ref + '.supabase.co') {
  throw new Error('Set EIGHTS_PROJECT_REF and its matching hosted VITE_SUPABASE_URL in the release environment.')
}

// Validate the configured public JWT before allowing Vite to expose it.
// The read-only session check below verifies it against the project gateway.
let claims
try {
  claims = JSON.parse(Buffer.from(key.split('.')[1], 'base64url'))
} catch {
  throw new Error('Expected a public anon JWT in VITE_SUPABASE_ANON_KEY.')
}
if (claims?.role !== 'anon' || claims.ref !== ref || !(claims.exp > Date.now() / 1000)) {
  throw new Error('Expected an unexpired anon key from the selected project.')
}
const response = await fetch(url + '/rest/v1/rpc/eights_session', {
  method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
  headers: { apikey: key, authorization: 'Bearer ' + key, 'content-type': 'application/json' },
  body: JSON.stringify({ p_token: null }),
})
if (!response.ok || (await response.json()) !== null) throw new Error('Eights session check failed.')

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
