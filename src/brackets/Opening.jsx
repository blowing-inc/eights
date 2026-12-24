import { useState } from 'react'
import LivePortrait from '../components/LivePortrait.jsx'
import Modal from '../components/Modal.jsx'
import { arenaText } from './Assignment.jsx'
import { Button, Confirm, EndEarly, Problem } from './Bits.jsx'
import BracketTree from './BracketTree.jsx'
import { nextReveal, openingBracket, openingSteps, revealRest, roundName } from './bracketLayout.js'
import { useActions } from './useActions.js'

const TITLES = { combatants: 'Meet the field', arenas: 'Where they will fight', bracket: 'The bracket' }

// One introduction. It is announced politely to a screen reader as it changes.
function Spotlight({ step, item, index, total }) {
  const isArena = step === 'arenas'
  const text = isArena && arenaText(item)
  return <div key={item.id} className="bk-spotlight" data-kind={step} role="status" tabIndex={0}>
    {!isArena && <div className="bk-spotlight-art"><LivePortrait key={item.id} combatantId={item.id} name={item.name} size="100%" /></div>}
    <div>
      <p className="round-eyebrow">{isArena ? 'Arena' : 'Combatant'} {index} of {total}</p>
      <h3>{item.name}</h3>
      {isArena ? <>
        {text.description && <p>{text.description}</p>}
        {text.houseRules && <p><strong>House rules.</strong> {text.houseRules}</p>}
      </> : item.bio && <p>{item.bio}</p>}
      {!isArena && item.ownerName && <p className="bk-note">by {item.ownerName}</p>}
    </div>
  </div>
}

function Roll({ step, items, label }) {
  if (!items.length) return null
  return <section aria-label={label}><ul className="bk-roll">{items.map(item => <li key={item.id}>
    {step === 'combatants' && <LivePortrait combatantId={item.id} name={item.name} size={36} />}<span>{item.name}</span></li>)}</ul></section>
}

// The table moves through the opening together. Only the host moves it. A player can
// look away from the introductions without changing anything for the others.
export default function Opening({ view, act, onReplay, onOpenRound, manageRef }) {
  const { run, busy, problem, dismiss } = useActions(act)
  const [isSkipping, setIsSkipping] = useState(false)
  const { opening, settings, rounds } = view
  const { step, index } = opening
  const { isHost } = view.you
  const items = opening[step] || []
  const total = { combatants: settings.fieldSize, arenas: settings.arenaCount }[step]
  const current = items.at(-1)
  const next = nextReveal(opening, settings)
  const rest = revealRest(opening, settings)
  const first = rounds.find(round => round.number === 1)
  const isTree = step === 'bracket' || step === 'done'
  const steps = openingSteps(settings)
  const roll = !isTree && <Roll step={step} items={isSkipping ? items : items.slice(0, -1)} label="Introduced so far" />

  return <div className="bk-page" data-wide={isTree}>
    <header className="bk-head">
      <h2>{TITLES[step] || TITLES.bracket}</h2>
      <div className="bk-row">
        <button type="button" className="round-button" style={{ visibility: steps.indexOf(step) + index > 1 ? 'visible' : 'hidden' }} onClick={onReplay}>Replay from the start</button>
        {!isHost && !isTree && <button type="button" className="round-button" aria-pressed={isSkipping} onClick={() => setIsSkipping(!isSkipping)}>{isSkipping ? 'Back to the introductions' : 'Skip for me'}</button>}
      </div>
      {isTree && settings.revealField === 'meet' && <p>Every matchup stays a surprise until it starts.</p>}
    </header>

    {isTree ? <BracketTree rounds={rounds} fieldSize={settings.fieldSize} onOpen={onOpenRound} />
      : isSkipping ? <p className="round-hint" role="status">You are sitting out the introductions. This screen joins the table again when the bracket is ready. {items.length} of {total} so far.</p>
        : current && <Spotlight step={step} item={current} index={index} total={total} />}

    {!isHost && roll}
    <Problem problem={problem} onDismiss={dismiss} />
    {isHost ? <div className="bk-stack bk-host" aria-label="Host controls" role="group">
      <div className="bk-row">
        {next && !isTree && <Button kind="primary" disabled={Boolean(busy)} onClick={() => run('advance_opening', next)}>
          {next.step === step ? 'Next ' + (step === 'arenas' ? 'arena' : 'combatant') : next.step === 'arenas' ? 'On to the arenas' : 'Reveal the bracket'}</Button>}
        {rest && <Button disabled={Boolean(busy)} onClick={() => run('advance_opening', rest)}>Show the other {rest.index - index}</Button>}
        {isTree && first && <Button kind="primary" disabled={Boolean(busy)} onClick={() => run('start_round', { roundId: first.id })}>{busy ? 'Starting…' : 'Start ' + roundName(first, settings.fieldSize)}</Button>}
      </div>
      {roll}
      {!isTree && <Confirm kind="plain" label="Skip the opening for everyone" question="Skip ahead to the bracket?" yes="Skip for everyone" disabled={Boolean(busy)} onConfirm={() => run('skip_opening')}>
        <p className="bk-note">Anyone can still replay the opening later.</p></Confirm>}
      <EndEarly kind="danger" run={run} busy={busy}>The field is kept as it was shuffled.</EndEarly>
      <div className="round-manage" ref={manageRef} />
    </div> : <p className="round-hint">{isTree ? 'Waiting for the host to start the first round.' : 'The host is making the introductions.'}</p>}
  </div>
}

// A private replay. It holds only what the table has already been shown, never moves
// the table and keeps its place while the game goes on behind it.
export function OpeningReplay({ view, onClose }) {
  const [frames] = useState(() => {
    const { combatants = [], arenas = [], step } = view.opening
    const hasTree = step === 'bracket' || step === 'done' || view.phase !== 'opening'
    return [
      ...combatants.map((item, i) => ({ step: 'combatants', item, index: i + 1 })),
      ...arenas.map((item, i) => ({ step: 'arenas', item, index: i + 1 })),
      ...(hasTree ? [{ step: 'bracket', rounds: openingBracket(view.rounds) }] : []),
    ]
  })
  const [at, setAt] = useState(0)
  const frame = frames[at]
  const { fieldSize, arenaCount } = view.settings
  return <Modal label="Replay the opening" onDismiss={onClose}>
    <div className="sheet-backdrop" onClick={onClose}>
      <section className="review-panel bk-sheet" data-wide={frame?.step === 'bracket'} onClick={event => event.stopPropagation()}>
        <header><h2>{frame ? TITLES[frame.step] : 'The opening'}</h2><button type="button" className="round-button" onClick={onClose}>Close</button></header>
        <div className="bk-sheet-body bk-stack">
          {!frame && <p>Nothing has been revealed yet.</p>}
          {frame?.step === 'bracket' ? <BracketTree rounds={frame.rounds} fieldSize={fieldSize} />
            : frame && <Spotlight step={frame.step} item={frame.item} index={frame.index} total={frame.step === 'arenas' ? arenaCount : fieldSize} />}
        </div>
        {frame && <footer className="bk-row">
          <Button disabled={at === 0} onClick={() => setAt(at - 1)}>Back</Button>
          {at < frames.length - 1 ? <Button kind="primary" onClick={() => setAt(at + 1)}>Next</Button>
            : <Button kind="primary" onClick={onClose}>{view.phase === 'opening' ? 'Back to the table' : 'Done'}</Button>}
          <span className="bk-note">{at + 1} of {frames.length}</span>
        </footer>}
      </section>
    </div>
  </Modal>
}
