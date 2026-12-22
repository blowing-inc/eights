// Rules for the local env files. Nothing here reads a hosted project or prints a secret.
import { randomBytes, randomInt } from 'node:crypto'
import { parseEnv } from 'node:util'

const placeholders = ['https://your-project-id.supabase.co', 'your-anon-key-here']

export function isLocalUrl(value) {
  try {
    return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(value).hostname)
  } catch {
    return false
  }
}

// True when the frontend already points somewhere other than this computer.
export function pointsElsewhere(url) {
  return Boolean(url) && !placeholders.includes(url) && !isLocalUrl(url)
}

// Check both Vite's resolved URL and .env.local so a local shell variable cannot mask a hosted file.
export function hasHostedFrontend(resolvedUrl, frontendText) {
  return pointsElsewhere(resolvedUrl) || pointsElsewhere(parseEnv(frontendText).VITE_SUPABASE_URL)
}

// Keep every other line as the developer left it.
export function setEnv(text, values) {
  let result = text
  for (const [name, value] of Object.entries(values)) {
    const line = new RegExp('^[ \\t]*(?:export[ \\t]+)?' + name + '[ \\t]*=.*$', 'gm')
    const next = name + '=' + value
    if (line.test(result)) result = result.replace(line, () => next)
    else result += (result && !result.endsWith('\n') ? '\n' : '') + next + '\n'
  }
  return result
}

// Fill in what is missing. A value the developer already chose always wins.
export function addAdminSecrets(text) {
  const current = parseEnv(text)
  const missing = {}
  if (!current.ADMIN_PIN?.trim()) missing.ADMIN_PIN = String(randomInt(0, 100000)).padStart(5, '0')
  if (!current.ADMIN_SIGNING_SECRET?.trim()) missing.ADMIN_SIGNING_SECRET = randomBytes(32).toString('hex')
  const header = text ? '' : '# Local development only. Never upload this file or reuse these values in a hosted project.\n'
  return setEnv(header + text, missing)
}

// The frontend values ship to browsers, so accept only the local URL and the public key.
export function frontendValues(status) {
  if (!isLocalUrl(status.API_URL)) throw new Error('Supabase did not report a local API URL.')
  let role
  try {
    role = JSON.parse(Buffer.from(status.ANON_KEY.split('.')[1], 'base64url')).role
  } catch { /* reported below */ }
  if (role !== 'anon') throw new Error('Supabase did not report a public anon key.')
  return { VITE_SUPABASE_URL: status.API_URL, VITE_SUPABASE_ANON_KEY: status.ANON_KEY }
}
