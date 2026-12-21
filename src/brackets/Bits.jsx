import { useState } from 'react'

export function Button({ kind, wide, ...button }) {
  return <button type="button" className="bk-button" data-kind={kind} data-wide={wide} {...button} />
}

export function Problem({ problem, onDismiss }) {
  if (!problem) return null
  return <div className="round-notice" data-tone="danger" role="alert">
    <p>{problem.text}</p>
    {onDismiss && <button type="button" className="round-button" style={{ marginTop: 8 }} onClick={onDismiss}>Dismiss</button>}
  </div>
}

// Asks once, in place. Nothing happens until the second button.
export function Confirm({ label, question, yes, no = 'Never mind', kind = 'danger', disabled, onConfirm, children }) {
  const [asking, setAsking] = useState(false)
  if (!asking) return <Button kind={kind} disabled={disabled} onClick={() => setAsking(true)}>{label}</Button>
  return <div className="bk-panel bk-confirm" data-tone={kind === 'danger' ? 'danger' : undefined} role="group" aria-label={label}>
    <p><strong>{question}</strong></p>
    {children}
    <div className="bk-row">
      {/* A quiet question still needs an answer that looks like a button. */}
      <Button kind={kind === 'quiet' ? undefined : kind} autoFocus disabled={disabled} onClick={async () => { await onConfirm(); setAsking(false) }}>{yes}</Button>
      <Button kind="quiet" onClick={() => setAsking(false)}>{no}</Button>
    </div>
  </div>
}

// The host can stop at any point before publishing and pick it up again later.
export function EndEarly({ run, busy, kind, children }) {
  return <Confirm kind={kind} label="End early" question="End this bracket early?" yes="End it here" disabled={Boolean(busy)} onConfirm={() => run('end_early')}>
    <p className="bk-note">{children} You can reopen it later. To pause for the night, just leave.</p></Confirm>
}

export const nameOf = (view, id) => view.players.find(p => p.id === id)?.name || 'A player'
export const count = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's')
