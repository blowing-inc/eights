// Run against an empty, separately named Supabase stack. Never reset the developer's DB.
//   (none)      API and authority suites
//   --browser   multiplayer browser suite
//   --storage   portrait API and browser suites, the only ones that need Storage
import { spawnSync } from 'node:child_process'
import { randomBytes, randomInt, randomUUID } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const cli = resolve('node_modules/supabase/dist/supabase.js')
const project = 'eights-test-' + randomUUID().slice(0, 12)
const storage = process.argv[2] === '--storage'
const pin = String(randomInt(10000, 100000))
mkdirSync('supabase/.temp', { recursive: true })
const work = mkdtempSync(resolve('supabase/.temp/stack-'))
const local = join(work, 'supabase')

function run(args, env = process.env, capture = false) {
  const result = spawnSync(process.execPath, args, {
    env, encoding: 'utf8', stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'],
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(args[0] + ' failed with status ' + result.status)
  return result.stdout
}

const command = (...args) => [cli, '--workdir', work, ...args]
let configured = false
try {
  const config = readFileSync('supabase/config.jsonc', 'utf8')
    .replace('"project_id": "eights"', '"project_id": "' + project + '"')
    .replaceAll(/5432(\d)/g, '5532$1').replace('"inspector_port": 8083', '"inspector_port": 8183')
  if (!config.includes(project)) throw new Error('Could not isolate the test stack')
  cpSync('supabase/migrations', join(local, 'migrations'), { recursive: true })
  cpSync('supabase/functions', join(local, 'functions'), {
    recursive: true, filter: path => !path.split(/[\\/]/).pop().startsWith('.'),
  })
  writeFileSync(join(local, 'config.jsonc'), config)
  writeFileSync(join(local, 'functions/.env'), 'ADMIN_PIN=' + pin + '\nADMIN_SIGNING_SECRET=' + randomBytes(32).toString('hex') + '\n', { mode: 0o600 })
  configured = true
  const unused = ['studio', 'postgres-meta', 'inbucket', 'imgproxy', 'logflare', 'vector', ...(storage ? [] : ['storage-api'])]
  run(command('start', '-x', unused.join()), process.env, true)
  const status = JSON.parse(run(command('status', '-o', 'json'), process.env, true))
  if (status.API_URL !== 'http://127.0.0.1:55321') throw new Error('Unexpected test API URL')
  const env = { ...process.env, SUPABASE_URL: status.API_URL, SUPABASE_ANON_KEY: status.ANON_KEY, EIGHTS_TEST_ADMIN_PIN: pin }
  if (storage) {
    run(['scripts/test-portraits.js'], env)
    run(['scripts/test-browser.js', ...process.argv.slice(3)], { ...env, EIGHTS_STACK: project, EIGHTS_STORAGE: '1' })
  } else if (process.argv[2] === '--browser') {
    run(['scripts/test-browser.js', ...process.argv.slice(3)], { ...env, EIGHTS_STACK: project })
  } else {
    run(['scripts/test-supabase.js'], env)
    run(['scripts/test-authority.js'], env)
    run(['scripts/test-brackets-api.js'], env)
  }
} finally {
  if (configured) run(command('stop', '--no-backup', '--project-id', project))
  rmSync(work, { recursive: true, force: true })
}
