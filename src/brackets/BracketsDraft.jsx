import { useCallback, useEffect, useRef, useState } from 'react'
import ConnectionStatus from '../components/ConnectionStatus.jsx'
import { RoundLayout } from '../components/RoundLayout.jsx'
import Pill from '../components/Pill.jsx'
import { tab } from '../styles.js'
import Assignment from './Assignment.jsx'
import { Button, Confirm, EndEarly, Problem } from './Bits.jsx'
import HostReview from './HostReview.jsx'
import { useActions } from './useActions.js'

// Assignments nobody is working on. Only the type is public.
function Block({ view, act }) {
  const { run, busy, problem, dismiss } = useActions(act)
  const { block } = view.draft
  const canTake = view.you.role === 'player'
  return <section className="round-card bk-stack" aria-label="The Block" style={{ gap: 10 }}>
    <h3 style={{ margin: 0 }}>The Block{block.length > 0 && ' (' + block.length + ')'}</h3>
    {!block.length && <p className="bk-note">Empty. Passed-off assignments wait here for anyone to take on.</p>}
    {block.length > 0 && <ul className="bk-people">{block.map(({ slotId, kind }) => <li key={slotId}>
      <span className="bk-person">{kind === 'arena' ? 'An arena' : 'A combatant'}</span>
      {canTake && <button type="button" className="round-button" disabled={Boolean(busy)} aria-label={'Take on ' + (kind === 'arena' ? 'an arena' : 'a combatant')}
        onClick={() => run('take_on', { slotId })}>Take on</button>}
    </li>)}</ul>}
    {problem?.code === 'taken' ? <p role="alert" className="bk-note">Someone else got to that one first.</p> : <Problem problem={problem} onDismiss={dismiss} />}
  </section>
}

function Table({ view, act, playerId, presentIds, manageRef }) {
  const { run, busy, problem, dismiss } = useActions(act)
  const { isHost, role } = view.you
  return <section className="round-card bk-stack" aria-label="The table" style={{ gap: 10 }}>
    <h3 style={{ margin: 0 }}>The table</h3>
    <ConnectionStatus players={view.players.filter(p => !p.left)} presentIds={presentIds} isHost={isHost} roomCode={view.code} />
    <ul className="bk-people">{view.players.map(p => {
      const { assigned = 0, submitted = 0 } = view.draft.players.find(row => row.playerId === p.id) || {}
      return <li key={p.id} data-seat={p.id}>
        <span className="bk-person">{p.name} {p.isBot && <Pill>bot</Pill>}</span>
        <small data-seat-mark={p.id} data-tone={assigned && submitted === assigned ? 'success' : undefined}>
          {p.left ? 'left the draft' : !assigned ? 'ready to vote' : submitted === assigned ? 'all in ✓' : submitted + ' of ' + assigned}</small>
        {isHost && !p.isBot && !p.left && p.id !== playerId && <Confirm kind="quiet" label={<>Remove<span className="sr-only"> {p.name}</span></>} question={'Remove ' + p.name + ' from the draft?'} yes="Remove"
          disabled={Boolean(busy)} onConfirm={() => run('remove_player', { playerId: p.id })}>
          <p className="bk-note">Submitted work stays. Unfinished assignments go on the Block.</p></Confirm>}
      </li>
    })}</ul>
    <Problem problem={problem} onDismiss={dismiss} />
    {role === 'player' && !isHost && <Confirm kind="quiet" label="Leave the draft" question="Leave this draft?" yes="Leave" onConfirm={() => run('leave_draft')}>
      <p className="bk-note">What you submitted stays in. Unfinished assignments go on the Block and your words stay with you.</p></Confirm>}
    {isHost && <EndEarly kind="quiet" run={run} busy={busy}>Everyone’s work is kept.</EndEarly>}
    <div className="round-manage" ref={manageRef} />
  </section>
}

export default function BracketsDraft({ view, act, api, playerId, presentIds, isGuest, onLogin, holding, onDraw, manageRef }) {
  const { run, busy, problem, dismiss } = useActions(act)
  const { draft, you } = view
  const [shown, setShown] = useState('mine')
  const [stash, setStash] = useState({ combatant: [], arena: [] })
  const isPlayer = you.role === 'player'
  useEffect(() => {
    if (isGuest || !isPlayer) return
    let active = true
    Promise.all([api.stashedCombatants(), api.stashedArenas()]).then(([combatant, arena]) => { if (active) setStash({ combatant, arena }) })
    return () => { active = false }
  }, [api, isGuest, isPlayer])

  const mine = draft.mine || []
  // The Stash also holds what this player just entered here, and nothing can enter twice.
  const entered = new Set(mine.map(slot => slot.entry?.id))
  const remaining = mine.filter(slot => !['submitted', 'approved'].includes(slot.status))
  const left = remaining.length
  const heading = useRef(null)
  const previousLeft = useRef(left)
  useEffect(() => {
    if (previousLeft.current && !left && shown === 'mine') heading.current?.focus()
    previousLeft.current = left
  }, [left, shown])
  const [forms, setForms] = useState({})
  const [sending, setSending] = useState(false)
  const register = useCallback((id, submit) => {
    setForms(current => ({ ...current, [id]: submit }))
    return () => setForms(current => ({ ...current, [id]: undefined }))
  }, [])
  async function submitAll() {
    setSending(true)
    try {
      // Each reply advances the room revision. Stop on failure so the slot can be retried.
      for (const slot of remaining) {
        if (!await forms[slot.slotId]()) break
      }
    } finally {
      setSending(false)
    }
  }
  const canReview = Boolean(draft.review)
  const isReady = draft.approved === draft.total
  const submitted = canReview && draft.review.filter(item => item.entry && !item.approved).length

  return <RoundLayout label="The draft" sidebar={<><Block view={view} act={act} /><Table {...{ view, act, playerId, presentIds, manageRef }} /></>}>
    <header className="round-heading">
      <h2 ref={heading} tabIndex={-1}>The Fight Card</h2>
      <div className="round-progress"><progress className="bk-progress" max={draft.total} value={draft.submitted} aria-label="Field progress" /><span role="status">{draft.submitted} of {draft.total} submitted</span></div>
    </header>
    {canReview && <div className="bk-row" role="group" aria-label="Draft views">
      <button type="button" style={{ ...tab(shown === 'mine'), minHeight: 40, fontSize: 14 }} aria-pressed={shown === 'mine'} onClick={() => setShown('mine')}>Your assignments{left > 0 && ' (' + left + ')'}</button>
      <button type="button" style={{ ...tab(shown === 'review'), minHeight: 40, fontSize: 14 }} aria-pressed={shown === 'review'} onClick={() => setShown('review')}>Review the field{submitted > 0 && ' (' + submitted + ')'}</button>
    </div>}

    {canReview && isReady && <div className="bk-panel" data-tone="success" role="status">
      <h3>The field is set</h3>
      <p className="bk-note">Starting shuffles everyone into the bracket. Submissions are final after this.</p>
      <Problem problem={problem} onDismiss={dismiss} />
      <div className="bk-row"><Button kind="primary" disabled={Boolean(busy)} onClick={() => run('begin_opening')}>{busy ? 'Shuffling…' : 'Shuffle the bracket'}</Button></div>
    </div>}

    {/* Both stay mounted, so switching views never loses a half-written combatant. */}
    <div className="bk-stack" hidden={shown !== 'mine'}>
      {!isPlayer && <p className="round-hint">The table is building the field in secret. You will meet everyone when the host opens the bracket.</p>}
      {isPlayer && left > 0 && <p className="round-hint">Keep them secret. Fresh ideas are welcome and so are old favorites.</p>}
      {isPlayer && !left && !isReady && (mine.length > 0 || canReview) && <div className="bk-panel bk-stack" role="status">
        <h3>{draft.submitted === draft.total ? 'Everyone is in' : 'Your assignments are done'}</h3>
        {canReview && submitted > 0 ? <>
          <p className="bk-note">Review the submissions and approve the field before you shuffle the bracket.</p>
          <div className="bk-row"><Button kind="primary" onClick={() => setShown('review')}>Review submissions ({submitted})</Button></div>
        </> : <p className="bk-note">{canReview ? 'Waiting for the remaining submissions.' : 'The host will review the field and shuffle the bracket.'} {draft.block.length > 0 && 'You can help by taking an assignment from the Block.'}</p>}
      </div>}
      {isPlayer && isReady && !canReview && <p className="round-hint" role="status">The field is approved. Waiting for the host to shuffle the bracket.</p>}
      {isPlayer && mine.length === 0 && <div className="bk-panel"><h3>Nothing to write this time</h3>
        <p className="bk-note">There are fewer assignments than players. You still vote, write and argue like everyone else, and you can take on anything that lands on the Block.</p></div>}
      {isGuest && isPlayer && <p className="bk-note">Playing as a guest. <button type="button" className="bk-link" onClick={onLogin}>Log in</button> to keep your creations across devices.</p>}
      <div className="bk-stack" inert={sending}>
        {mine.map(slot => <Assignment key={slot.slotId} {...{ slot, view, act, api, playerId, holding, onDraw, register }} stash={stash[slot.kind].filter(item => !entered.has(item.id))} />)}
      </div>
      {left > 0 && <div className="bk-row">
        <Button kind="primary" disabled={sending || remaining.some(slot => !forms[slot.slotId])} onClick={submitAll}>{sending ? 'Submitting…' : 'Submit all'}</Button>
        <span className="bk-note">Fill in or pass off each remaining assignment.</span>
      </div>}
      {draft.kept?.length > 0 && <section className="bk-panel bk-stack" aria-label="Your kept drafts">
        <h3>Your kept drafts</h3>
        <p className="bk-note">Your words from passed-off assignments stay private. You can copy them for another creation; the person who takes the assignment starts blank.</p>
        {draft.kept.map(({ slotId, kind, work }, index) => <details key={slotId + ':' + index}>
          <summary>{kind === 'arena' ? 'Arena' : 'Combatant'}: {work?.name || 'Untitled idea'}</summary>
          {work?.bio && <p className="bk-kept-text">{work.bio}</p>}
          {work?.houseRules && <p className="bk-kept-text"><strong>House rules.</strong> {work.houseRules}</p>}
        </details>)}
      </section>}
    </div>
    {canReview && <div hidden={shown !== 'review'}><HostReview view={view} act={act} /></div>}
  </RoundLayout>
}
