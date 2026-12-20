import { useState } from 'react'
import { Download } from 'lucide-react'
import { PageBack } from '../components/PageHeader.jsx'
import BracketHistory from '../brackets/BracketHistory.jsx'
import { bracketHeadline } from '../bracketRules.js'
import { downloadFile, formatRoomAsText } from '../export.js'

// One bracket in The Chronicles. onReturn goes back to the table, where the host can
// reopen a bracket that ended early.
export default function BracketRecordScreen({ room, sheet, showSheet, onCloseSheet, onBack, onReturn }) {
  const [linkCopied, setLinkCopied] = useState(false)
  const created = new Date(room.createdAt)
  const file = `eights-${room.code}-${created.toISOString().slice(0, 10)}`

  function copyShareLink() {
    navigator.clipboard.writeText(window.location.origin + window.location.pathname + '?room=' + room.code).then(() => {
      setLinkCopied(true)
      setTimeout(() => setLinkCopied(false), 2000)
    })
  }

  return <div className="bracket-record">
    <PageBack onClick={onBack} />
    <header className="round-heading">
      <h2>Bracket {room.code}</h2>
      <div className="round-progress">{created.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })} · {(room.players || []).filter(p => !p.isBot).map(p => p.name).join(', ')}</div>
    </header>
    <p>{bracketHeadline(room)}</p>
    <div className="round-tools">
      {onReturn && <button type="button" className="round-button" onClick={onReturn}>Return to the table</button>}
      <button type="button" className="round-button" onClick={() => downloadFile(file + '.json', JSON.stringify(room, null, 2), 'application/json')}><Download /> JSON</button>
      <button type="button" className="round-button" onClick={() => downloadFile(file + '.txt', formatRoomAsText(room))}><Download /> Plain text</button>
      <button type="button" className="round-button" onClick={copyShareLink}>{linkCopied ? '✓ Copied' : '🔗 Share'}</button>
    </div>
    <BracketHistory view={room} sheet={sheet} showSheet={showSheet} onCloseSheet={onCloseSheet} />
  </div>
}
