// The persistent local stack, on Docker or Podman. Only ever touches this computer.
//   setup         create missing env files, start Supabase and connect the frontend
//   start         start Supabase only
//   stop          stop Supabase without deleting local data
//   reset [--yes] delete the local database and files, then apply the migrations again
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { addAdminSecrets, frontendValues, hasHostedFrontend, setEnv } from './dev-env.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cli = resolve(root, 'node_modules/supabase/dist/supabase.js')
const adminFile = 'supabase/functions/.env'
const frontendFile = '.env.local'

// Local logs are optional and need a container socket, which rootless Podman may not have.
const start = ['start', '-x', 'logflare,vector']

let env = process.env
const print = text => process.stdout.write(text + '\n')

function supabase(...args) {
  // Captured output includes local service keys, so never echo it.
  const result = spawnSync(process.execPath, [cli, '--agent', 'no', '--workdir', root, ...args], {
    env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('supabase ' + args[0] + ' failed. See the message above.')
  return result.stdout
}

function findEngine() {
  const probe = engine => spawnSync(engine, ['info'], { stdio: 'ignore', timeout: 30000 })
  const docker = probe('docker')
  if (docker.error?.code !== 'ENOENT') {
    if (docker.status !== 0) throw new Error('Docker is installed but not responding. Start it and try again.')
    // The podman-docker package provides a docker command that is really Podman.
    const version = spawnSync('docker', ['--version'], { encoding: 'utf8' }).stdout
    if (!/podman/i.test(version)) return 'Docker'
  } else if (probe('podman').status !== 0) {
    throw new Error('Install and start Docker Desktop (Windows, macOS) or Docker or Podman (Linux).')
  }
  env = {
    ...process.env,
    CONTAINERS_CONF_OVERRIDE: resolve(root, 'scripts/podman/containers.conf'),
    PATH: resolve(root, 'scripts/podman') + delimiter + process.env.PATH,
  }
  return 'Podman'
}

function read(file) {
  const path = resolve(root, file)
  return existsSync(path) ? readFileSync(path, 'utf8') : ''
}

function writePrivate(file, text) {
  if (spawnSync('git', ['check-ignore', '-q', file], { cwd: root }).status !== 0) {
    throw new Error('Git does not ignore ' + file + '. Refusing to write to it.')
  }
  writeFileSync(resolve(root, file), text, { mode: 0o600 })
}

async function checkServices({ VITE_SUPABASE_URL: url, VITE_SUPABASE_ANON_KEY: key }) {
  const post = (path, body) => fetch(url + path, {
    method: 'POST', signal: AbortSignal.timeout(30000),
    headers: { apikey: key, authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!(await post('/rest/v1/rpc/eights_session', { p_token: null })).ok) {
    throw new Error('The local database is missing the Eights schema. Run npm run supabase:reset.')
  }
  // An empty request is refused by a working function. Server errors mean it did not start.
  if ((await post('/functions/v1/portraits', {})).status >= 500) {
    throw new Error('Supabase is running but its Edge Functions are not. Check the logs of the supabase_edge_runtime_eights container.')
  }
}

async function setup() {
  // Vite's own lookup plus .env.local directly, so a local shell variable cannot mask a hosted file.
  if (hasHostedFrontend(loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL, read(frontendFile))) {
    throw new Error('VITE_SUPABASE_URL points to a hosted project. Remove it from your shell or .env files first. Nothing was changed.')
  }
  print('Starting Supabase with ' + findEngine() + '. The first run downloads several images.')

  const admin = read(adminFile)
  const nextAdmin = addAdminSecrets(admin)
  if (nextAdmin !== admin) {
    writePrivate(adminFile, nextAdmin)
    supabase('stop') // A running stack only reads this file as it starts. Data is kept.
  }
  supabase(...start)

  const values = frontendValues(JSON.parse(supabase('status', '-o', 'json')))
  await checkServices(values)
  const frontend = read(frontendFile)
  const nextFrontend = setEnv(frontend, values)
  if (nextFrontend !== frontend) writePrivate(frontendFile, nextFrontend)

  print(`
Local Supabase is ready.
  App         npm run dev, then http://localhost:5173
  Database    http://127.0.0.1:54323 (Studio)
  Admin PIN   ADMIN_PIN in ${adminFile}, for this computer only
  Stop        npm run supabase:stop`)
}

async function reset(args) {
  if (args.some(arg => arg !== '--yes')) throw new Error('supabase:reset only resets the local stack and accepts only --yes.')
  findEngine()
  if (!args.includes('--yes')) {
    if (!process.stdin.isTTY) throw new Error('Pass --yes to reset without a prompt.')
    const prompt = createInterface({ input: process.stdin, output: process.stdout })
    const answer = await prompt.question('Permanently delete all games, players and drawings in the LOCAL Eights database? [y/N] ')
    prompt.close()
    if (!/^y(es)?$/i.test(answer.trim())) return print('Nothing was changed.')
  }
  supabase('stop', '--no-backup')
  supabase(...start)
  print('The local database is empty and up to date. Refresh open Eights tabs.')
}

const [command, ...args] = process.argv.slice(2)
try {
  if (command === 'setup' && !args.length) await setup()
  else if (command === 'start' && !args.length) {
    findEngine()
    supabase(...start)
  } else if (command === 'stop' && !args.length) {
    findEngine()
    supabase('stop')
  } else if (command === 'reset') await reset(args)
  else throw new Error('Usage: node scripts/dev-stack.js setup | start | stop | reset [--yes]')
} catch (error) {
  console.error('\n' + error.message)
  process.exitCode = 1
}
