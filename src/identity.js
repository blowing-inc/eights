// Session tokens are bearer credentials. Never put them in room data or URLs.
export function createIdentityService(client, storage) {
  const key = 'eights_session_token'
  let guestTokenForLink = null

  async function call(name, params = {}) {
    const { data, error } = await client.rpc(name, params)
    if (error) throw new Error(error.message || 'Could not reach the identity service')
    if (data?.error) throw new Error(data.error)
    return data
  }

  async function start() {
    const token = storage.getItem(key)
    if (token) {
      // A network error must not erase the credential and create a new identity.
      const actor = await call('eights_session', { p_token: token })
      if (actor) return actor
      storage.removeItem(key)
    }
    const guest = await call('eights_guest_session')
    storage.setItem(key, guest.token)
    return { id: guest.id, username: null, is_super_host: false }
  }

  async function register(username, pin) {
    const token = storage.getItem(key)
    const actor = await call('eights_register', { p_token: token, p_username: username, p_pin: pin })
    guestTokenForLink = token
    return actor
  }

  async function login(username, pin) {
    const previousToken = storage.getItem(key)
    const actor = await call('eights_login', { p_username: username, p_pin: pin })
    const verified = await call('eights_session', { p_token: actor.token })
    if (!verified) throw new Error('The new session could not be verified')
    storage.setItem(key, actor.token)
    guestTokenForLink = previousToken
    return verified
  }

  async function logout() {
    const token = storage.getItem(key)
    if (token) await call('eights_revoke_session', { p_token: token })
    storage.removeItem(key)
    guestTokenForLink = null
    return start()
  }

  async function recover(roomId, recoveryToken) {
    const actor = await call('eights_redeem_guest_recovery', { p_room_id: roomId, p_recovery_token: recoveryToken })
    storage.setItem(key, actor.token)
    return { id: actor.id, username: null, is_super_host: false }
  }

  async function linkRoom(roomId, revision) {
    const updated = await call('eights_link_room_identity', {
      p_room_id: roomId, p_guest_token: guestTokenForLink || storage.getItem(key), p_expected_revision: revision,
    })
    guestTokenForLink = null
    return updated
  }

  return { start, register, login, logout, recover, linkRoom }
}
