import { useState } from 'react'
import { Download, Link2 } from 'lucide-react'
import { PageBack } from '../components/PageHeader.jsx'
import BracketHistory from '../brackets/BracketHistory.jsx'
import { bracketHeadline } from '../bracketStory.js'
import { downloadFile, formatRoomAsText, publicRecord } from '../export.js'

// One bracket in The Chronicles. onReturn goes back to the table, where the host can
// reopen a bracket that ended early.
export default function BracketRecordScreen({ room, sheet, showSheet, onCloseSheet, onBack, onReturn }) {
  const [linkCopied, setLinkCopied] = useState(false)
  const file = `eights-${room.code}-${new Date(room.createdAt).toISOString().slice(0, 10)}`

  function copyShareLink() {
    navigator.clipboard.writeText(window.location.origin + window.location.pathname + '?room=' + room.code).then(() => {
      setLinkCopied(true)
      setTimeout(() => setLinkCopied(false), 2000)
    })
  }

  return <>
    <PageBack onClick={onBack} />
    <BracketHistory view={room} sheet={sheet} showSheet={showSheet} onCloseSheet={onCloseSheet}>
      <section className="round-card">
        <h3>Keep this story</h3>
        <p>{bracketHeadline(room)}</p>
        <div className="round-tools">
          {onReturn && <button type="button" className="round-button" onClick={onReturn}>Return to the table</button>}
          <button type="button" className="round-button" onClick={() => downloadFile(file + '.json', JSON.stringify(publicRecord(room), null, 2), 'application/json')}><Download /> JSON</button>
          <button type="button" className="round-button" onClick={() => downloadFile(file + '.txt', formatRoomAsText(room))}><Download /> Plain text</button>
          <button type="button" className="round-button" onClick={copyShareLink}>{linkCopied ? '✓ Copied' : <><Link2 /> Share</>}</button>
        </div>
      </section>
    </BracketHistory>
  </>
}
