import { useEffect, useEffectEvent, useRef } from 'react'
import BracketsRoom from '../brackets/BracketsRoom.jsx'
import { useBracket } from '../bracketsApi.js'

// Joins a live bracket to the app around it. The table itself is in src/brackets/.
export default function BracketsScreen({ room, playerId, setRoom, spectating, onHome, ...table }) {
  const { view, act, api } = useBracket(room, playerId, setRoom)
  const leaving = useRef(false)
  const home = useEffectEvent(onHome)

  const hasSeat = spectating || view.players.some(p => p.id === playerId && !p.left)
  useEffect(() => {
    if (room.cancelledAt) home()
    else if (room.phase === 'lobby' && !hasSeat && !leaving.current) {
      localStorage.setItem('eights_kicked', JSON.stringify({ code: room.code, at: Date.now() }))
      home()
    }
  }, [room, hasSeat])

  async function send(action, payload) {
    // Our own seat removal can arrive before the request returns.
    if (action === 'leave_lobby') leaving.current = true
    try {
      const result = await act(action, payload)
      if (action === 'leave_lobby') onHome()
      return result
    } catch (reason) {
      if (action === 'leave_lobby') leaving.current = false
      throw reason
    }
  }

  // The effect above is leaving. A canceled lobby has no bracket for the ended screen to show.
  if (room.cancelledAt) return null
  return <BracketsRoom {...table} view={view} act={send} api={api} playerId={playerId} onHome={onHome} />
}
