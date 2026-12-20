// Edge Function: admin-action
//
// Single dispatcher for all admin write operations. Verifies the session token
// produced by verify-admin-pin, then executes the action using the service role
// key (which bypasses RLS, enabling deletes that the anon key cannot perform).
//
// A gateway API key grants no admin rights. Verify the signed admin token
// for every action before using the service role. See docs/deployment.md.
//
// POST { action: string, token: string, params: object }
//
// Actions:
//   reset-user-pin    { username, pin }
//   set-super-host    { userId, isSuperHost }
//   merge-users       { roomUpdates, dropUserId, keepId }
//   link-guest        { roomUpdates, guestId, userId, ownerName }
//   delete-combatant  { id }
//   remove-portrait   { id }
//   update-combatant  { id, updates }
//   set-combatant-stats { id, diffs }
//   delete-game       { roomId }
//   end-game          { roomId, revision }
//   reopen-bracket    { roomId }
//   export            { pageSize? }  → { rooms, combatants, users }

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { emptyTrash } from '../portraits/cleanup.ts'

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

// ─── Token verification ───────────────────────────────────────────────────────
// Mirrors the signing logic in verify-admin-pin. Stateless — no DB round-trip.

async function hmacSign(payload: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload))
  return btoa(String.fromCharCode(...new Uint8Array(sig)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')
}

async function verifyAdminToken(token: string, signingKey: string): Promise<boolean> {
  try {
    const [payload, sig] = token.split('.')
    if (!payload || !sig) return false
    const expectedSig = await hmacSign(payload, signingKey)
    if (sig !== expectedSig) return false
    const { exp } = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')))
    return Date.now() < exp
  } catch {
    return false
  }
}

// ─── Response helpers ─────────────────────────────────────────────────────────

function ok() {
  return new Response(JSON.stringify({ ok: true }), {
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  })
}

function json(body: unknown) {
  return new Response(JSON.stringify(body), {
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  })
}

function err(message: string, status = 400) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  })
}

// ─── Handler ──────────────────────────────────────────────────────────────────

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS })
  if (req.method !== 'POST') return err('Method not allowed', 405)

  const adminPin = Deno.env.get('ADMIN_PIN')?.trim()
  const signingSecret = Deno.env.get('ADMIN_SIGNING_SECRET')?.trim()
  if (!adminPin || !signingSecret || signingSecret.length < 32) {
    console.error('Admin secrets are not configured')
    return err('Server misconfigured.', 500)
  }

  let action: string, token: string, params: Record<string, unknown>
  try {
    const body = await req.json()
    action = String(body.action ?? '')
    token  = String(body.token ?? '')
    params = body.params ?? {}
  } catch {
    return err('Invalid request body.')
  }

  if (!await verifyAdminToken(token, signingSecret + ':' + adminPin)) {
    return err('Invalid or expired admin session.', 401)
  }

  // Service role client — bypasses RLS, enabling deletes and unrestricted writes.
  const db = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  )

  try {
    switch (action) {

      case 'end-game': {
        const { roomId, revision } = params as { roomId: unknown; revision: unknown }
        if (typeof roomId !== 'string' || !roomId || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
          return err('Invalid room or revision.')
        }
        const { data: room, error: readError } = await db.from('rooms').select('data, revision').eq('id', roomId).maybeSingle()
        if (readError) throw readError
        if (!room) return err('Game not found.', 404)
        if (room.revision !== revision) return err('Game changed; refresh and try again.', 409)
        if (room.data?.phase === 'ended') return err('Game has already ended.', 409)
        // A bracket keeps its record privately and can resume from it later.
        if (room.data?.mode === 'brackets') {
          const { error } = await db.rpc('eights_admin_end_bracket', { p_room_id: roomId, p_revision: revision })
          if (error?.code === '40001') return err('Game changed; refresh and try again.', 409)
          if (error) throw error
          return ok()
        }
        const { data: saved, error } = await db.from('rooms')
          .update({ data: { ...room.data, phase: 'ended', endedEarly: true, endedByAdmin: true }, updated_at: new Date().toISOString() })
          .eq('id', roomId).eq('revision', revision).select('id').maybeSingle()
        if (error) throw error
        if (!saved) return err('Game changed; refresh and try again.', 409)
        return ok()
      }

      // Resumes an early end. For a published championship it takes back the credit it gave,
      // so the host can correct the record and publish again.
      case 'reopen-bracket': {
        const { roomId } = params as { roomId: unknown }
        if (typeof roomId !== 'string' || !roomId) return err('Invalid room.')
        const { error } = await db.rpc('eights_admin_reopen_bracket', { p_room_id: roomId })
        if (error?.code === '22023') return err('Only an ended bracket can be reopened.', 409)
        if (error) throw error
        return ok()
      }

      // ── Users ──────────────────────────────────────────────────────────────

      case 'reset-user-pin': {
        const { username, pin } = params as { username: unknown; pin: unknown }
        if (typeof username !== 'string' || !username.trim() || typeof pin !== 'string' || !/^\d{5}$/.test(pin)) {
          return err('Enter a username and five-digit PIN.')
        }
        const { data, error } = await db.rpc('eights_admin_reset_pin', { p_username: username, p_pin: pin })
        if (error) throw error
        if (!data) return err('User not found.', 404)
        return ok()
      }

      case 'set-super-host': {
        const { userId, isSuperHost } = params as { userId: unknown; isSuperHost: unknown }
        if (typeof userId !== 'string' || !userId || typeof isSuperHost !== 'boolean') {
          return err('Invalid user or role.')
        }
        const { data, error } = await db.from('users')
          .update({ is_super_host: isSuperHost, updated_at: new Date().toISOString() })
          .eq('id', userId)
          .select('id')
          .maybeSingle()
        if (error) throw error
        if (!data) return err('User not found.', 404)
        return ok()
      }

      case 'merge-tags': {
        const { oldTag, newTag } = params as { oldTag: unknown; newTag: unknown }
        if (typeof oldTag !== 'string' || typeof newTag !== 'string' || !oldTag.trim() || !newTag.trim()) {
          return err('Both tags are required.')
        }
        const { data, error } = await db.rpc('eights_admin_merge_tags', { p_old: oldTag, p_new: newTag })
        if (error) throw error
        return new Response(JSON.stringify({ count: data }), { headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } })
      }

      case 'merge-users': {
        // Client pre-computes room transforms via applyMergeToRoom (pure fn).
        // One transaction applies them, so a failure never leaves half a merge.
        const { roomUpdates, dropUserId, keepId } = params as {
          roomUpdates: { id: string; data: unknown }[]
          dropUserId: string
          keepId: string
        }
        const { error } = await db.rpc('eights_admin_merge_users', {
          p_drop_id: dropUserId, p_keep_id: keepId, p_room_updates: roomUpdates,
        })
        if (error?.code === '22023') return err(error.message, 409)
        if (error?.code === '40001') return err('A game changed; refresh and try again.', 409)
        if (error) throw error
        return ok()
      }

      case 'link-guest': {
        const { roomUpdates, guestId, userId, ownerName } = params as {
          roomUpdates: { id: string; data: unknown }[]
          guestId: string
          userId: string
          ownerName: string
        }
        const { error } = await db.rpc('eights_admin_link_guest', {
          p_guest_id: guestId, p_user_id: userId, p_owner_name: ownerName, p_room_updates: roomUpdates,
        })
        if (error) throw error
        return ok()
      }

      // ── Combatants ─────────────────────────────────────────────────────────

      // The admin backup. It must hold every row, including creations a bracket keeps hidden
      // from players, so it reads past row security and past the API's row cap. Pages follow
      // the id, which nothing changes, and stop only at an empty page. Users carry the same
      // columns as before: no PINs or sessions, which live outside this table.
      case 'export': {
        const { pageSize = 1000 } = params as { pageSize?: unknown }
        if (typeof pageSize !== 'number' || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) {
          return err('Invalid page size.')
        }
        const readAll = async (table: string, columns: string) => {
          const rows: Record<string, unknown>[] = []
          for (let from = 0; ;) {
            const { data, error } = await db.from(table).select(columns).order('id').range(from, from + pageSize - 1)
            if (error) throw error
            if (!data.length) return rows
            rows.push(...data as Record<string, unknown>[])
            from += data.length
          }
        }
        const [rooms, combatants, users] = await Promise.all([
          readAll('rooms', 'id, data, updated_at'),
          readAll('combatants', '*'),
          readAll('users', 'id, username, needs_reset, is_super_host, created_at'),
        ])
        // The same order the export always had: newest first, players by name.
        const newest = (a: Record<string, unknown>, b: Record<string, unknown>) => String(b.updated_at).localeCompare(String(a.updated_at))
        return json({
          rooms: rooms.sort(newest).map(row => row.data).filter(Boolean),
          combatants: combatants.sort(newest),
          users: users.sort((a, b) => String(a.username).localeCompare(String(b.username))),
        })
      }

      case 'delete-combatant': {
        const { id } = params as { id: string }
        const { error } = await db.from('combatants').delete().eq('id', id)
        if (error) throw error
        await emptyTrash(db)
        return ok()
      }

      // The submission before it becomes the current portrait again.
      case 'remove-portrait': {
        const { id } = params as { id: unknown }
        if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return err('Invalid portrait.')
        const { data, error } = await db.rpc('eights_portrait_remove', { p_id: id })
        if (error) throw error
        if (!data) return err('Portrait not found.', 404)
        await emptyTrash(db)
        return ok()
      }

      case 'update-combatant': {
        const { id, updates } = params as { id: string; updates: Record<string, unknown> }
        const { error } = await db.from('combatants')
          .update({ ...updates, updated_at: new Date().toISOString() })
          .eq('id', id)
        if (error) throw error
        return ok()
      }

      case 'set-combatant-stats': {
        const { id, diffs } = params as { id: string; diffs: Record<string, { was: number; now: number }> }
        const before: Record<string, number> = {}
        const after: Record<string, number> = {}
        for (const [key, { was, now }] of Object.entries(diffs)) {
          if (!['wins', 'losses', 'draws', 'heart', 'cry', 'angry'].includes(key) ||
              !Number.isSafeInteger(was) || !Number.isSafeInteger(now) || now < 0) {
            throw new Error('Invalid stat correction')
          }
          const column = ['wins', 'losses', 'draws'].includes(key) ? key : 'reactions_' + key
          before[column] = was
          after[column] = now
        }
        if (!Object.keys(after).length) throw new Error('No changes supplied')
        // A round can finish between preview and repair. Never overwrite its result.
        const { error } = await db.from('combatants')
          .update({ ...after, updated_at: new Date().toISOString() })
          .eq('id', id).match(before).select('id').single()
        if (error) throw error
        return ok()
      }

      // ── Games ──────────────────────────────────────────────────────────────

      case 'delete-game': {
        const { roomId } = params as { roomId: string }
        const { error } = await db.from('rooms').delete().eq('id', roomId)
        if (error) throw error
        return ok()
      }

      default:
        return err(`Unknown action: ${action}`)
    }

  } catch (e) {
    console.error(`admin-action "${action}" failed:`, e)
    return err('Action failed.', 500)
  }
})
