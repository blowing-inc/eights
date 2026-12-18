import { supabase } from './supabase.js'

// Only the portrait editor loads this module.

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_ANON_KEY
const TIMEOUT_MS = 60000

// The session goes in the body. The function checks it and the owner on every call.
export async function call(action, body) {
  try {
    const response = await fetch(url + '/functions/v1/portraits', {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: key, authorization: 'Bearer ' + key },
      body: JSON.stringify({ action, token: localStorage.getItem('eights_session_token'), ...body }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const data = await response.json()
    return response.ok || data.error ? data : { error: 'failed' }
  } catch { return { error: 'failed' } }
}

export async function upload({ path, token }, blob, contentType) {
  try {
    const { error } = await supabase.storage.from('portrait-drawings').uploadToSignedUrl(path, token, blob, { contentType })
    return !error
  } catch { return false }
}

// Returns { version, psd? } or { error }.
export async function openDrawing(combatantId) {
  const found = await call('open', { combatantId })
  if (found.error || !found.url) return found
  try {
    const response = await fetch(url + found.url)
    return response.ok ? { version: found.version, psd: await response.blob() } : { error: 'failed' }
  } catch { return { error: 'failed' } }
}

// The editor draws at 1024. Cards use a lossless 512 copy.
export async function cardImage(png) {
  const source = await createImageBitmap(png)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 512
  const context = canvas.getContext('2d')
  context.imageSmoothingQuality = 'high'
  context.drawImage(source, 0, 0, 512, 512)
  source.close()
  return new Promise((resolve, reject) =>
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not make the card image')), 'image/png'))
}
