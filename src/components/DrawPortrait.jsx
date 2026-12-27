import { Pencil } from 'lucide-react'
import { useEffect, useState } from 'react'
import LivePortrait from './LivePortrait.jsx'
import Portrait from './Portrait.jsx'
import { btn } from '../styles.js'

function useImageUrl(blob) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    if (!blob) return
    const next = URL.createObjectURL(blob)
    setUrl(next)
    return () => { URL.revokeObjectURL(next); setUrl(null) }
  }, [blob])
  return url
}

// The portrait part of a form or draft slot. `held` is a drawing that is waiting for
// the combatant to be saved. `combatantId` is the saved combatant shown otherwise.
export default function DrawPortrait({ held, combatantId, name, label, note, size = 72, onDraw, onRemove, children }) {
  const url = useImageUrl(held?.png)
  const portrait = { name: name || 'this combatant', size }
  const button = { ...btn('ghost'), width: 'auto', padding: '8px 12px', fontSize: 13 }
  return <div className="draw-portrait">
    {held || !combatantId ? <Portrait {...portrait} image={url && { src: url }} alt={held ? 'Your new drawing' : ''} />
      : <LivePortrait key={combatantId} {...portrait} combatantId={combatantId} />}
    <div className="draw-portrait-text">
      {children}
      {onDraw && <button type="button" aria-label={label} onClick={onDraw} style={button}><Pencil /> Draw portrait</button>}
      {held && <button type="button" aria-label={label && 'Remove drawing' + label.replace('Draw portrait', '')} style={button}
        onClick={() => { if (window.confirm('Discard this drawing?')) onRemove() }}>Remove drawing</button>}
      {held && note && <p role="status">{note}</p>}
    </div>
  </div>
}
