import { Send } from 'lucide-react'
import { useState, useRef, useEffect } from 'react'
import { inp, btn } from '../styles.js'

// readOnly = true for history view. onSend is omitted in that case.
export default function RoundChat({ messages, onSend }) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)
  const messagesRef = useRef(null)

  useEffect(() => {
    const list = messagesRef.current
    if (list) list.scrollTop = list.scrollHeight
  }, [messages?.length])

  async function send() {
    const trimmed = text.trim()
    if (!trimmed || sending) return
    setSending(true)
    setFailed(false)
    try {
      if (await onSend(trimmed)) setText('')
      else setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      setSending(false)
    }
  }

  const msgs = messages || []

  return (
    <div>
      {msgs.length === 0 && onSend && (
        <p style={{ fontSize: 13, color: 'var(--color-text-tertiary)', margin: '0 0 8px' }}>No messages yet.</p>
      )}
      {msgs.length > 0 && (
        <div role="log" aria-label="Round messages" ref={messagesRef} className="round-chat-log" style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 5, marginBottom: onSend ? 10 : 0, paddingRight: 2 }}>
          {msgs.map((m, i) => (
            <div key={i} style={{ fontSize: 13, overflowWrap: 'anywhere' }}>
              <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--color-text-secondary)', marginRight: 5 }}>{m.playerName}:</span>
              <span style={{ color: 'var(--color-text-primary)' }}>{m.text}</span>
            </div>
          ))}
        </div>
      )}
      {failed && <p role="alert">Message unconfirmed. Check the chat before sending again.</p>}
      {onSend && (
        <div style={{ display: 'flex', gap: 6 }}>
          <input aria-label="Round message" readOnly={sending}
            style={{ ...inp(), margin: 0, flex: 1, minWidth: 0 }}
            placeholder="Add a message…"
            value={text}
            onChange={e => setText(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) send() }}
          />
          <button aria-label="Send message" onClick={send} disabled={sending || !text.trim()} style={{ ...btn('primary'), width: 'auto', padding: '0 18px', fontSize: 18, flexShrink: 0 }}><Send /></button>
        </div>
      )}
    </div>
  )
}
