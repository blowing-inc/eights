import { ActionButton, Confirm as SharedConfirm } from '../components/ConfirmPrompt.jsx'

export function Button(props) {
  return <ActionButton className="bk-button" {...props} />
}

export function Problem({ problem, onDismiss }) {
  if (!problem) return null
  return <div className="round-notice" data-tone="danger" role="alert">
    <p>{problem.text}</p>
    {onDismiss && <button type="button" className="round-button" style={{ marginTop: 8 }} onClick={onDismiss}>Dismiss</button>}
  </div>
}

// Asks once, in place. Nothing happens until the second button.
export function Confirm(props) {
  return <SharedConfirm panelClassName="bk-panel bk-confirm" rowClassName="bk-row" buttonClassName="bk-button" {...props} />
}

// The host can stop at any point before publishing and pick it up again later.
export function EndEarly({ run, busy, kind, children }) {
  return <Confirm kind={kind} label="End early" question="End this bracket early?" yes="End it here" disabled={Boolean(busy)} onConfirm={() => run('end_early')}>
    <p className="bk-note">{children} You can reopen it later. To pause for the night, just leave.</p></Confirm>
}

export const nameOf = (view, id) => view.players.find(p => p.id === id)?.name || 'A player'
export const count = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's')
