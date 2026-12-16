// Attach the opaque session only to this project's database API requests.
export function createSessionFetch(baseUrl, storage, fetchImpl = fetch) {
  const base = new URL(baseUrl)
  return (input, init = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    if (url.origin !== base.origin || !url.pathname.startsWith('/rest/v1/')) return fetchImpl(input, init)
    const headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined))
    const token = storage.getItem('eights_session_token')
    if (token) headers.set('x-eights-session', token)
    else headers.delete('x-eights-session')
    return fetchImpl(input, { ...init, headers, redirect: 'error' })
  }
}
