import { describe, expect, it } from 'vitest'
import { parseEnv } from 'node:util'
import { addAdminSecrets, frontendValues, hasHostedFrontend, isLocalUrl, pointsElsewhere, setEnv } from './dev-env.js'

const jwt = role => 'x.' + Buffer.from(JSON.stringify({ role })).toString('base64url') + '.x'
const hosted = 'https://abcdefghijklmnopqrst.supabase.co'

describe('local targets', () => {
  it('accepts only this computer', () => {
    expect(['http://127.0.0.1:54321', 'http://localhost:54321', 'http://[::1]:54321'].every(isLocalUrl)).toBe(true)
    expect([hosted, 'http://127.0.0.1.example.com', 'http://localhost@example.com', '', undefined].some(isLocalUrl)).toBe(false)
  })

  it('spots a hosted project but not a blank or example value', () => {
    expect(pointsElsewhere(hosted)).toBe(true)
    expect(pointsElsewhere('not a url')).toBe(true)
    expect(pointsElsewhere('https://your-project-id.supabase.co')).toBe(false)
    expect(pointsElsewhere(undefined)).toBe(false)
  })

  it('spots a hosted project even when a local shell variable masks .env.local', () => {
    const local = 'http://127.0.0.1:54321'
    expect(hasHostedFrontend(local, `VITE_SUPABASE_URL=${hosted}\n`)).toBe(true)
    expect(hasHostedFrontend(local, `export VITE_SUPABASE_URL=${hosted}\n`)).toBe(true)
    expect(hasHostedFrontend(hosted, `VITE_SUPABASE_URL=${local}\n`)).toBe(true)
    expect(hasHostedFrontend(local, `VITE_SUPABASE_URL=${local}\n`)).toBe(false)
    expect(hasHostedFrontend(undefined, '')).toBe(false)
  })
})

describe('admin secrets', () => {
  it('creates a five-digit PIN and a 32-byte secret, different each time', () => {
    const first = parseEnv(addAdminSecrets(''))
    expect(first.ADMIN_PIN).toMatch(/^\d{5}$/)
    expect(first.ADMIN_SIGNING_SECRET).toMatch(/^[a-f0-9]{64}$/)
    expect(parseEnv(addAdminSecrets('')).ADMIN_SIGNING_SECRET).not.toBe(first.ADMIN_SIGNING_SECRET)
  })

  it('leaves a complete file alone and fills only gaps', () => {
    const complete = '# mine\nADMIN_PIN=01234\nADMIN_SIGNING_SECRET=chosen\n'
    expect(addAdminSecrets(complete)).toBe(complete)
    const filled = parseEnv(addAdminSecrets('OTHER=1\nADMIN_PIN=01234\nADMIN_SIGNING_SECRET='))
    expect(filled).toMatchObject({ OTHER: '1', ADMIN_PIN: '01234' })
    expect(filled.ADMIN_SIGNING_SECRET).toHaveLength(64)
  })
})

describe('frontend values', () => {
  it('returns only the local URL and anon key', () => {
    const status = { API_URL: 'http://127.0.0.1:54321', ANON_KEY: jwt('anon'), SERVICE_ROLE_KEY: jwt('service_role') }
    expect(frontendValues(status)).toEqual({ VITE_SUPABASE_URL: status.API_URL, VITE_SUPABASE_ANON_KEY: status.ANON_KEY })
  })

  it('refuses a hosted URL or a privileged key', () => {
    expect(() => frontendValues({ API_URL: hosted, ANON_KEY: jwt('anon') })).toThrow('local API URL')
    expect(() => frontendValues({ API_URL: 'http://127.0.0.1:54321', ANON_KEY: jwt('service_role') })).toThrow('anon key')
    expect(() => frontendValues({ API_URL: 'http://127.0.0.1:54321' })).toThrow('anon key')
  })

  it('replaces its own lines and keeps the rest', () => {
    expect(setEnv('# note\nA=1\nB=2', { A: '$&', C: '3' })).toBe('# note\nA=$&\nB=2\nC=3\n')
  })
})
