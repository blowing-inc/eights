// A disposable PostgreSQL with every migration, and players who reach it exactly as a browser
// does: as the anonymous role, with a session header. Used by test-brackets.js.
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const run = (args, options = {}) => (execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 1 << 26, ...options }) ?? '').trim()
const migrations = new URL('../supabase/migrations/', import.meta.url)
const quote = value => value === null || value === undefined ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`
export const json = value => `${quote(JSON.stringify(value))}::jsonb`

// Runs one call as the browser would and returns the error a client would read.
const testSchema = `
  CREATE SCHEMA test;
  CREATE FUNCTION test.call(p_token text, p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $$
  DECLARE result jsonb; message text; detail text; hint text;
  BEGIN
    PERFORM set_config('request.headers', CASE WHEN p_token IS NULL THEN '{}' ELSE json_build_object('x-eights-session', p_token)::text END, true);
    EXECUTE 'SELECT to_jsonb((' || p_sql || '))' INTO result;
    RETURN jsonb_build_object('ok', result);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS message = MESSAGE_TEXT, detail = PG_EXCEPTION_DETAIL, hint = PG_EXCEPTION_HINT;
    RETURN jsonb_build_object('error', jsonb_build_object('message', message, 'code', detail, 'hint', hint, 'state', SQLSTATE));
  END $$;
  GRANT USAGE ON SCHEMA test TO anon, authenticated, service_role;
`

export class BracketError extends Error {
  constructor({ message, code, hint, state }) {
    super(message)
    Object.assign(this, { code, hint: hint?.startsWith('{') ? JSON.parse(hint) : hint, state })
  }
}

// One open connection. Two of them race for the same row like two phones do.
class Connection {
  constructor(container, database, role) {
    this.child = spawn('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', database, '-X', '-q', '-At'], { stdio: ['pipe', 'pipe', 'pipe'] })
    this.queue = []
    this.errors = ''
    this.child.stderr.on('data', chunk => { this.errors += chunk })
    this.lines = []
    createInterface({ input: this.child.stdout }).on('line', line => {
      if (line !== '--done--') return this.lines.push(line)
      const { resolve, reject } = this.queue.shift()
      const [lines, errors] = [this.lines, this.errors]
      this.lines = []
      this.errors = ''
      if (errors.includes('ERROR')) reject(new Error(errors))
      else resolve(lines)
    })
    if (role) this.send(`SET ROLE ${role};`)
  }

  send(sql) {
    return new Promise((resolve, reject) => {
      this.queue.push({ resolve, reject })
      this.child.stdin.write(`${sql}\n\\echo --done--\n`)
    })
  }

  // Let stderr arrive before the marker is believed.
  async rows(sql) { return (await this.send(`\\set ON_ERROR_STOP 0\n${sql}`)).map(line => JSON.parse(line)) }
  close() { this.child.stdin.end() }
}

export class Player {
  constructor(connection, session) { Object.assign(this, { connection, ...session }) }

  async call(expression) {
    const [result] = await this.connection.rows(`SELECT test.call(${quote(this.token)}, ${quote(expression)});`)
    if (result.error) throw new BracketError(result.error)
    return result.ok
  }

  // What a direct API read returns under the row policies.
  read(query) { return this.call(`SELECT coalesce(jsonb_agg(to_jsonb(q)), '[]') FROM (${query}) q`) }
  view(room) { return this.call(`public.eights_bracket_view(${quote(room)})`) }
  act(room, action, payload = {}, { expected, requestId = randomUUID() } = {}) {
    return this.call(`public.eights_bracket_act(${quote(room)}, ${quote(action)}, ${json(payload)}, ${quote(requestId)}, ${expected ?? 'NULL'})`)
  }
  preview(room, roundId, change) {
    return this.call(`public.eights_bracket_preview(${quote(room)}, ${json({ roundId, change })})`)
  }
  // Act on the newest state, as a host whose screen is up to date does.
  async now(room, action, payload = {}) {
    const view = await this.view(room)
    return this.act(room, action, payload, { expected: view._revision })
  }
}

export async function startHarness() {
  // A developer can lend a running container. CI and everyone else get a fresh one.
  const borrowed = process.env.BRACKETS_CONTAINER
  const labels = process.env.AO_SESSION_ID ? ['--label', `ao.session=${process.env.AO_SESSION_ID}`] : []
  const container = borrowed ?? run(['run', '--rm', '-d', ...labels, '-e', 'POSTGRES_PASSWORD=local-test-only', 'postgres:17', '-c', 'wal_level=logical'])
  const connections = []
  const database = `brackets_${Date.now()}`
  const psql = (input, name = database) => run(['exec', '-i', container, 'psql', '-U', 'postgres', '-d', name, '-v', 'ON_ERROR_STOP=1', '-q', '-At', '-1', '-f', '-'], { input })
  const open = role => {
    const connection = new Connection(container, database, role)
    connections.push(connection)
    return connection
  }
  const stop = () => {
    connections.forEach(connection => connection.close())
    if (borrowed) run(['exec', container, 'psql', '-U', 'postgres', '-q', '-c', `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`], { stdio: 'ignore' })
    else run(['rm', '-f', container], { stdio: 'ignore' })
  }
  try {
    for (let attempt = 0; ; attempt++) {
      try { run(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'], { stdio: 'ignore' }); break } catch (error) {
        if (attempt === 60) throw error
        await delay(500)
      }
    }
    psql(`DO $$ DECLARE name text; BEGIN FOREACH name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = name) THEN EXECUTE 'CREATE ROLE ' || name; END IF; END LOOP; END $$;`, 'postgres')
    run(['exec', container, 'createdb', '-U', 'postgres', database])
    psql(`CREATE PUBLICATION supabase_realtime; CREATE SCHEMA storage;
      CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);`)
    for (const file of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
      try { psql(readFileSync(new URL(file, migrations), 'utf8')) } catch (error) { throw new Error(`${file}: ${error.stderr ?? error.message}`) }
    }
    psql(testSchema)
  } catch (error) {
    stop()
    throw error
  }
  const admin = open()
  const guest = async () => {
    const connection = open('anon')
    const visitor = new Player(connection, { token: null })
    return new Player(connection, await visitor.call('public.eights_guest_session()'))
  }
  return { container, database, psql, stop, guest, admin: sql => admin.rows(sql), open }
}
