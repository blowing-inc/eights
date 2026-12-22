import { useState } from 'react'
import './ActionUI.css'

export function ActionButton({ kind, wide, className = 'ui-button', ...button }) {
  return <button type="button" className={className} data-kind={kind} data-wide={wide} {...button} />
}

// Inline confirmation panel shared by Classic and Brackets so both modes ask
// destructive questions with the same layout, danger styling, and wording.
export function ConfirmPanel({
  label,
  question,
  yes,
  no = 'Never mind',
  kind = 'danger',
  disabled,
  compact = false,
  onConfirm,
  onCancel,
  panelClassName = 'ui-panel ui-confirm',
  rowClassName = 'ui-row',
  buttonClassName = 'ui-button',
  children,
}) {
  return <div className={panelClassName} data-tone={kind === 'danger' ? 'danger' : undefined} data-compact={compact || undefined} role="group" aria-label={label || question}>
    <p><strong>{question}</strong></p>
    {children}
    <div className={rowClassName}>
      {/* A quiet question still needs an answer that looks like a button. */}
      <ActionButton className={buttonClassName} kind={kind === 'quiet' ? undefined : kind} autoFocus disabled={disabled} onClick={onConfirm}>{yes}</ActionButton>
      <ActionButton className={buttonClassName} kind="quiet" onClick={onCancel}>{no}</ActionButton>
    </div>
  </div>
}

// Asks once, in place. Nothing happens until the second button.
export function Confirm({
  label,
  question,
  yes,
  no = 'Never mind',
  kind = 'danger',
  disabled,
  compact = false,
  onConfirm,
  panelClassName,
  rowClassName,
  buttonClassName = 'ui-button',
  children,
}) {
  const [asking, setAsking] = useState(false)
  if (!asking) return <ActionButton className={buttonClassName} kind={kind} disabled={disabled} onClick={() => setAsking(true)}>{label}</ActionButton>
  return <ConfirmPanel
    label={label}
    question={question}
    yes={yes}
    no={no}
    kind={kind}
    disabled={disabled}
    compact={compact}
    panelClassName={panelClassName}
    rowClassName={rowClassName}
    buttonClassName={buttonClassName}
    onConfirm={async () => { await onConfirm(); setAsking(false) }}
    onCancel={() => setAsking(false)}
  >{children}</ConfirmPanel>
}
