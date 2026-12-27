import { Eye, Link2 } from 'lucide-react'
import { useState } from 'react'
import { btn } from '../styles.js'

export default function ShareLinkButton({ code, spectate }) {
  const [copied, setCopied] = useState(false)
  function share() {
    const url = `${window.location.origin}${window.location.pathname}?${spectate ? 'spectate' : 'join'}=${code}`
    if (navigator.share) {
      navigator.share({ title: spectate ? 'Watch my Eights game' : 'Join my Eights game', url }).catch(() => {})
    } else {
      navigator.clipboard.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000) })
    }
  }
  return (
    <button onClick={share} style={{ ...btn(), padding: '11px 8px', fontSize: 'var(--text-sm)', fontWeight: 500 }}>
      {copied ? 'Link copied!' : spectate ? <><Eye /> Share spectator link</> : <><Link2 /> Share join link</>}
    </button>
  )
}
