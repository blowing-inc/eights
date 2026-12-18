export async function checkBackend(ref, url, key) {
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
}
