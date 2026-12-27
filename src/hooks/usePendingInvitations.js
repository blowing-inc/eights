import { useEffect, useMemo, useRef, useState } from 'react'
import { getRoomInvitations } from '../supabase.js'

const RECHECK_MS = 10_000
const ids = invitations => invitations.map(inv => inv.id).join()

// The people a host is still waiting for. Invitations have no live updates of their own, so while
// one is open this asks again, which is how the host learns that somebody declined.
// Someone who has a seat is not being waited for, however they got it.
export function usePendingInvitations(roomId, players, isHost) {
  const [invitations, setInvitations] = useState([])
  // Counts the host's own sends and cancels. An answer that was on its way before one is out of date.
  const changes = useRef(0)
  const pending = useMemo(() => invitations.filter(inv => !players.some(p => p.id === inv.invitee_id)), [invitations, players])
  const seats = players.length
  const isWaiting = pending.length > 0

  useEffect(() => {
    if (!isHost) return
    let active = true
    let timer
    async function check() {
      const seen = changes.current
      const latest = await getRoomInvitations(roomId)
      if (!active) return
      if (latest && seen === changes.current) setInvitations(known => ids(known) === ids(latest) ? known : latest)
      // The next check waits for this answer. On a timer of its own it would overtake a slow one,
      // and every answer would count as out of date. A read that failed is tried again.
      if (!latest || isWaiting) timer = setTimeout(check, RECHECK_MS)
    }
    check()
    return () => { active = false; clearTimeout(timer) }
  }, [roomId, seats, isHost, isWaiting])

  function changeInvitations(change) {
    changes.current++
    setInvitations(change)
  }
  return [pending, changeInvitations]
}
