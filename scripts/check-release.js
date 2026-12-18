import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

const ref = 'a'.repeat(20)
const url = 'https://' + ref + '.supabase.co'
for (const [target, role, project, message] of [
  ['http://localhost:54321', 'anon', ref, 'matching hosted'],
  [url, 'service_role', ref, 'unexpired anon'],
  [url, 'anon', 'b'.repeat(20), 'unexpired anon'],
]) {
  const payload = Buffer.from(JSON.stringify({ role, ref: project, exp: 4102444800 })).toString('base64url')
  const result = spawnSync(process.execPath, ['scripts/release.js'], {
    env: { ...process.env, EIGHTS_PROJECT_REF: ref, VITE_SUPABASE_URL: target, VITE_SUPABASE_ANON_KEY: 'test.' + payload + '.test' },
    encoding: 'utf8',
  })
  if (result.error) throw result.error
  assert.equal(result.status, 1)
  assert.ok(result.stderr.includes(message))
}
process.stdout.write('Rejected local URL, privileged key and mismatched project.\n')
