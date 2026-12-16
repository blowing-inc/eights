import { describe, expect, it, vi } from 'vitest'
import { createSessionFetch } from './sessionFetch.js'

describe('database session header', () => {
  it('adds the current session to database requests and prevents redirects', () => {
    const fetchImpl = vi.fn()
    const request = createSessionFetch('https://example.test', { getItem: () => 'secret' }, fetchImpl)
    request('https://example.test/rest/v1/users', { headers: { apikey: 'public' } })
    const options = fetchImpl.mock.calls[0][1]
    expect(options.headers.get('x-eights-session')).toBe('secret')
    expect(options.headers.get('apikey')).toBe('public')
    expect(options.redirect).toBe('error')
  })

  it('does not send the session to another origin or service', () => {
    const fetchImpl = vi.fn()
    const request = createSessionFetch('https://example.test', { getItem: () => 'secret' }, fetchImpl)
    request('https://elsewhere.test/rest/v1/users')
    request('https://example.test/functions/v1/admin-action')
    for (const [, options] of fetchImpl.mock.calls) expect(options.headers).toBeUndefined()
  })
})
