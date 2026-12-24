import { useEffect, useMemo, useRef, useState } from 'react'
import { getRoomInvitations } from '../supabase.js'

const RECHECK_MS = 10_000
const ids = invitations => invitations.map(inv => inv.id).join()

// The people a host is still waiting for. Invitations have no live updates of their own, so while
// one is open this asks again, which is how the host learns that somebody declined.
// Someone who has a seat is not being waited for, however they got it.
export function usePendingInvitations(roomId, players, isHost) {
  const [invitations, setInvitations] = useState([])
  const version = useRef(0) // an answer that was on its way before a newer change is out of date
  const pending = useMemo(() => invitations.filter(inv => !players.some(p => p.id === inv.invitee_id)), [invitations, players])
  const seats = players.length
  const isWaiting = pending.length > 0

  useEffect(() => {
    if (!isHost) return
    let active = true
    async function check() {
      const current = ++version.current
      const latest = await getRoomInvitations(roomId)
      if (active && latest && current === version.current) setInvitations(known => ids(known) === ids(latest) ? known : latest)
    }
    check()
    const timer = isWaiting && setInterval(check, RECHECK_MS)
    return () => { active = false; clearInterval(timer) }
  }, [roomId, seats, isHost, isWaiting])

  function changeInvitations(change) {
    version.current++
    setInvitations(change)
  }
  return [pending, changeInvitations]
}
