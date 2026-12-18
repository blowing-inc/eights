// Edge Function: portraits
//
// Opens and saves a combatant's private drawing and publishes submitted images.
// The Supabase gateway key is public and proves nothing. Every action checks the Eights
// session and the owner on the combatant's own record inside the database.
//
// POST { action, token, ... }
//   open    { combatantId }                                        → { version, url? }
//   begin   { combatantId, requestId, submit, expectedVersion }    → { uploads } or the earlier result
//   finish  { requestId, submit, expectedVersion }                 → { version, portrait? }
//   cleanup {}                                                     → { ok }
//
// Uploads go to a staging path in the private bucket. Files are checked after they leave it,
// so an upload link can never change a file that is in use.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { IMAGE_SIZE, MAX_IMAGE_BYTES, PSD_HEADER_BYTES, isPortraitPng, isPortraitPsd } from './files.js'
import { emptyTrash } from './cleanup.ts'

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const DRAWINGS = 'portrait-drawings'
const IMAGES = 'portraits'
const OPEN_LINK_SECONDS = 60
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

const STATUS: Record<string, number> = {
  session: 401, not_owner: 403, conflict: 409, rate_limit: 429, invalid: 400, bad_file: 422, missing_file: 422,
}

function reply(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } })
}
const outcome = (data: Record<string, unknown>) => reply(data, data.error ? STATUS[data.error as string] ?? 400 : 200)

// Players often share one address, so this only stops floods. The database limits each player's saves.
const MAX_REQUESTS = 600
const WINDOW_MS = 10 * 60 * 1000
const requests = new Map<string, { count: number; resetAt: number }>()
function isFlooding(ip: string) {
  const now = Date.now()
  if (requests.size > 5000) requests.clear()
  const entry = requests.get(ip)
  if (!entry || now > entry.resetAt) { requests.set(ip, { count: 1, resetAt: now + WINDOW_MS }); return false }
  return ++entry.count > MAX_REQUESTS
}

// deno-lint-ignore no-explicit-any
async function readHeader(db: any, path: string) {
  const { data, error } = await db.storage.from(DRAWINGS).createSignedUrl(path, OPEN_LINK_SECONDS)
  if (error) throw error
  const response = await fetch(data.signedUrl, { headers: { Range: 'bytes=0-' + (PSD_HEADER_BYTES - 1) } })
  if (!response.ok) throw new Error('Could not read the drawing: ' + response.status)
  const size = Number((response.headers.get('content-range') ?? '').split('/')[1] ?? response.headers.get('content-length'))
  const reader = response.body!.getReader()
  const header = new Uint8Array(PSD_HEADER_BYTES)
  let length = 0
  while (length < PSD_HEADER_BYTES) {
    const { done, value } = await reader.read()
    if (done) break
    header.set(value.subarray(0, PSD_HEADER_BYTES - length), length)
    length += value.length
  }
  await reader.cancel()
  return { header: header.subarray(0, length), size }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS })
  if (req.method !== 'POST') return reply({ error: 'invalid' }, 405)
  if (isFlooding(req.headers.get('x-forwarded-for')?.split(',')[0].trim() ?? 'unknown')) return outcome({ error: 'rate_limit' })

  let body: Record<string, unknown>
  try { body = await req.json() ?? {} } catch { return outcome({ error: 'invalid' }) }
  const { action, combatantId, requestId, submit, expectedVersion } = body
  const token = typeof body.token === 'string' ? body.token : ''

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false } })
  const call = async (name: string, params: Record<string, unknown>) => {
    const { data, error } = await db.rpc(name, params)
    if (error) throw error
    return data
  }

  try {
    if (action === 'cleanup') {
      await emptyTrash(db)
      return reply({ ok: true })
    }

    if (action === 'open') {
      if (typeof combatantId !== 'string') return outcome({ error: 'invalid' })
      const { path, ...found } = await call('eights_portrait_open', { p_token: token, p_combatant_id: combatantId })
      if (!path) return outcome(found)
      const { data, error } = await db.storage.from(DRAWINGS).createSignedUrl(path, OPEN_LINK_SECONDS)
      if (error) throw error
      // The browser adds its own project address. Locally the function sees a different one.
      return outcome({ ...found, url: data.signedUrl.slice(data.signedUrl.indexOf('/storage/v1/')) })
    }

    if (typeof requestId !== 'string' || !UUID.test(requestId) || typeof submit !== 'boolean' || !Number.isSafeInteger(expectedVersion)) {
      return outcome({ error: 'invalid' })
    }
    const incoming = 'incoming/' + requestId

    if (action === 'begin') {
      if (typeof combatantId !== 'string') return outcome({ error: 'invalid' })
      const result = await call('eights_portrait_begin', {
        p_token: token, p_combatant_id: combatantId, p_request_id: requestId, p_submit: submit, p_expected_version: expectedVersion,
      })
      if (!result.ready) return outcome(result)
      // Let a retry replace a partial upload. The file is not in use yet.
      const link = async (path: string) => {
        const { data, error } = await db.storage.from(DRAWINGS).createSignedUploadUrl(path, { upsert: true })
        if (error) throw error
        return { path, token: data.token }
      }
      const [psd, png] = await Promise.all([link(incoming + '.psd'), submit ? link(incoming + '.png') : undefined])
      return reply({ uploads: { psd, png } })
    }

    if (action === 'finish') {
      const params = { p_token: token, p_request_id: requestId, p_expected_version: expectedVersion, p_size: IMAGE_SIZE }
      const early = await call('eights_portrait_finish', { ...params, p_psd_path: null, p_image_path: null })
      if (!early.ready) return outcome(early)
      if (early.submit !== submit) return outcome({ error: 'invalid' })

      const psdPath = crypto.randomUUID() + crypto.randomUUID() + '.psd'
      const imagePath = submit ? crypto.randomUUID() + crypto.randomUUID() + '.png' : null
      const checked = [{ bucket: DRAWINGS, path: psdPath }]
      const abandon = async (result: Record<string, unknown>) => {
        await call('eights_portrait_discard', { p_files: checked })
        await emptyTrash(db)
        return outcome(result)
      }

      let image: Uint8Array | undefined
      if (imagePath) {
        const { data, error } = await db.storage.from(DRAWINGS).download(incoming + '.png')
        if (error) return outcome({ error: 'missing_file' })
        if (data.size > MAX_IMAGE_BYTES) return outcome({ error: 'bad_file' })
        image = new Uint8Array(await data.arrayBuffer())
        if (!isPortraitPng(image)) return outcome({ error: 'bad_file' })
      }
      const { error: moveError } = await db.storage.from(DRAWINGS).move(incoming + '.psd', psdPath)
      if (moveError) return outcome({ error: 'missing_file' })
      let result
      try {
        const { header, size } = await readHeader(db, psdPath)
        if (!isPortraitPsd(header, size)) return await abandon({ error: 'bad_file' })
        if (imagePath) {
          const { error } = await db.storage.from(IMAGES).upload(imagePath, image!, { contentType: 'image/png', cacheControl: '31536000, immutable' })
          if (error) throw error
          checked.push({ bucket: IMAGES, path: imagePath })
        }
        result = await call('eights_portrait_finish', { ...params, p_psd_path: psdPath, p_image_path: imagePath })
      } catch (e) {
        // The transaction may have committed. Discard only queues files that are not in use.
        await abandon({ error: 'failed' }).catch(() => {})
        throw e
      }
      // Two copies of one request can race. The loser's files are unused even though it succeeded.
      await call('eights_portrait_discard', { p_files: checked })
      await db.storage.from(DRAWINGS).remove([incoming + '.png'])
      await emptyTrash(db)
      return outcome(result)
    }
    return outcome({ error: 'invalid' })
  } catch (e) {
    console.error(`portraits "${action}" failed:`, e)
    return reply({ error: 'failed' }, 500)
  }
})
