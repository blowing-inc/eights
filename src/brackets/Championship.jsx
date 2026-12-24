import { useCallback, useRef, useState } from 'react'
import LivePortrait from '../components/LivePortrait.jsx'
import Modal from '../components/Modal.jsx'
import VotingPanel from '../components/VotingPanel.jsx'
import { championPath, championsOf, runnerUpOf } from '../bracketRules.js'
import { tallyReactions } from '../gameLogic.js'
import { Button, Confirm, Problem } from './Bits.jsx'
import BracketTree from './BracketTree.jsx'
import { advancingForm, isResolved, nextRound, roundName } from './bracketLayout.js'
import Decision, { Pending } from './Decision.jsx'
import { affected } from './Sheets.jsx'
import { useActions } from './useActions.js'

const BALLOTS = [
  ['memorable_combatant', 'Most memorable combatant', 'Anyone who fought, at any stage.'],
  ['memorable_round', 'Most memorable round', 'The one you will still be arguing about.'],
  ['favorite_arena', 'Favorite arena', 'Any place the table fought in, in any form.'],
]
const FACES = [['heart', '❤️'], ['angry', '😡'], ['cry', '😂']]

export function Champions({ view, showSheet }) {
  const champions = championsOf(view)
  const runnerUp = runnerUpOf(view)
  const isShared = champions.length > 1
  const forms = new Map(view.rounds.flatMap(r => r.combatants).map(c => [c.id, c]))
  const final = view.rounds.at(-1)
  const owner = c => c.ownerName || forms.get(c.id)?.ownerName || (final.merge?.toId === c.id ? final.merge.primaryOwnerName : final.evolution?.toId === c.id ? final.evolution.ownerName : null)
  return <section className="bk-champions" aria-label={isShared ? 'Co-champions' : 'Champion'}>
    <ul data-shared={isShared}>{champions.map(c => <li key={c.id} data-combatant={c.id} data-front>
      <div className="bk-champion-art"><LivePortrait combatantId={c.id} name={c.name} size="100%" /></div>
      <div>
        <p className="round-eyebrow">🏆 {isShared ? 'Co-champion' : 'Champion'}</p>
        <h3>{showSheet ? <button type="button" onClick={() => showSheet(c)}>{c.name}</button> : c.name}</h3>
        {c.bio && <p>{c.bio}</p>}
        {owner(c) && <p className="bk-note">by {owner(c)}</p>}
      </div>
    </li>)}</ul>
    {runnerUp && <p className="bk-runner-up">Runner-up <strong>{runnerUp.name}</strong>{runnerUp.ownerName && ' by ' + runnerUp.ownerName}</p>}
  </section>
}

// Every round on the way to the title, with who was beaten, where, and what changed.
export function ChampionPath({ view, onOpenRound }) {
  const rounds = championPath(view)
  if (!rounds.length) return null
  return <section className="bk-stack" aria-label="The road to the championship">
    <h3>The road to the championship</h3>
    <ol className="bk-path">{rounds.map(round => {
      const { winner, merge, evolution, arena, arenaEvolution } = round
      const beaten = round.combatants.filter(c => c.id !== winner?.id)
      const faces = round.combatants.reduce((sum, c) => {
        const tally = tallyReactions(round.playerReactions, c.id)
        for (const [key] of FACES) sum[key] = (sum[key] || 0) + (tally[key] || 0)
        return sum
      }, {})
      const form = advancingForm(round)
      const author = evolution?.authorName || merge?.mergedByName || merge?.authorName
      const makers = merge ? merge.primaryOwnerName : winner?.ownerName
      return <li key={round.id}>
        <div className="bk-path-art">{(winner ? [winner] : round.combatants).map(c => <LivePortrait key={c.id} combatantId={c.id} name={c.name} size={56} />)}</div>
        <div>
          <p className="round-eyebrow">{roundName(round, view.settings.fieldSize)}</p>
          <p className="bk-path-line">{merge ? <><strong>{round.combatants.map(c => c.name).join(' and ')}</strong> drew and merged into <strong>{merge.toName}</strong></>
            : winner ? <><strong>{winner.name}</strong> beat {beaten.map(c => c.name).join(' and ')}{evolution && <> and became <strong>{evolution.toName}</strong></>}</>
              : <><strong>{round.combatants.map(c => c.name).join(' and ')}</strong> could not be separated</>}</p>
          {(evolution || merge) && form?.bio ? <blockquote>{form.bio}</blockquote> : winner?.bio && <p className="bk-note">{winner.bio}</p>}
          <p className="bk-note">{[
            arena && 'At ' + arena.name + (arenaEvolution ? ', which became ' + arenaEvolution.toName : ''),
            makers && 'made by ' + makers, author && author !== makers && 'new form written by ' + author,
          ].filter(Boolean).join(' · ')}</p>
          <div className="bk-row">
            {FACES.map(([key, icon]) => faces[key] > 0 && <span key={key} className="bk-note">{icon} {faces[key]}</span>)}
            {onOpenRound && <button type="button" className="bk-link" onClick={() => onOpenRound(round)}>See the round<span className="sr-only">, {roundName(round, view.settings.fieldSize)}</span></button>}
          </div>
        </div>
      </li>
    })}</ol>
  </section>
}

function Ballot({ type, label, hint, award, view, playerId, run, busy, onPendingChange }) {
  const report = useCallback(isPending => onPendingChange(type, isPending), [onPendingChange, type])
  const { canHost, isHost } = view.you
  if (!award) return canHost ? <li className="bk-panel">
    <div><h4>{label}</h4><p className="bk-note">{hint}</p></div>
    <div className="bk-row"><Button disabled={Boolean(busy)} onClick={() => run('open_award', { type })}>Open the vote<span className="sr-only"> for {label}</span></Button></div>
  </li> : null
  return <li className="bk-stack" style={{ gap: 8 }}>
    <VotingPanel key={award.awardId} awardId={award.awardId} label={label} playerId={playerId} isHost={canHost} onPendingChange={report} />
    {award.flagged && <div className="round-notice" data-tone="warning"><p>A correction changed something on this ballot. Check it before publishing.</p>
      {isHost && <div className="bk-row" style={{ marginTop: 8 }}>
        <button type="button" className="round-button" disabled={Boolean(busy)} onClick={() => run('clear_flag', { type })}>Keep this result</button>
        <button type="button" className="round-button" disabled={Boolean(busy)} onClick={() => run('open_award', { type })}>Vote again</button>
        <button type="button" className="round-button" disabled={Boolean(busy)} onClick={() => run('clear_flag', { type, discard: true })}>Leave this award out</button></div>}
    </div>}
  </li>
}

// After the final. Everything can still be corrected until the host publishes.
export function ChampionshipReview({ view, act, playerId, showSheet, onOpenRound, onCorrect, manageRef }) {
  const { run, busy, problem, dismiss } = useActions(act)
  const [pending, setPending] = useState({})
  const [publishing, setPublishing] = useState(false)
  const publishRef = useRef(null)
  const onPendingChange = useCallback((type, isPending) => setPending(all => all[type] === isPending ? all : { ...all, [type]: isPending }), [])
  const { isHost, canHost } = view.you
  const awards = view.championship?.awards || []
  const toRepair = affected(view)
  const repair = toRepair.length > 0 && nextRound(view.rounds)
  const isFlagged = awards.some(a => a.flagged)
  const isVoting = awards.some(a => pending[a.type] !== false)
  // The arena can still be out with a writer when the host settles the final.
  const writing = view.rounds.find(r => r.arenaEvolutionPending)
  const isWritingProblem = ['write_arena_evolution', 'decline_writing', 'take_back'].includes(problem?.action)
  const blocked = toRepair.length ? 'Repair the rounds a correction changed first.' : isFlagged ? 'Check the flagged award first.' : isVoting ? 'Finish or close the open vote first.' : writing ? 'Wait for the arena’s new form or take it back first.' : null

  return <div className="bk-page" data-wide="true">
    <header className="bk-head"><h2>Championship review</h2>
      <p>{isHost ? 'Read it back before it goes into The Chronicles. You can still correct anything.' : 'The host is checking the record before it goes into The Chronicles.'}</p>
      {isHost && <div className="bk-row"><Button onClick={() => { publishRef.current?.scrollIntoView({ block: 'start' }); publishRef.current?.focus({ preventScroll: true }) }}>Go to publishing</Button></div>}
    </header>
    {repair && <section className="bk-panel" data-tone="warning" aria-label="Rounds to repair"><h3>{roundName(repair, view.settings.fieldSize)} needs a result</h3>
      {isHost && repair.combatants.length === 2 ? <Decision key={repair.id} view={view} round={repair} send={run} busy={busy} problem={problem} mode="revise" />
        : <p className="bk-note">A correction changed who fought here.</p>}
      {canHost && <div className="bk-row"><Button disabled={Boolean(busy)} onClick={() => run('start_round', { roundId: repair.id })}>Let the table replay it</Button></div>}
    </section>}
    {writing && <Pending view={view} round={writing} send={run} busy={busy} problem={isWritingProblem ? problem : null} />}
    <Champions view={view} showSheet={showSheet} />
    <ChampionPath view={view} onOpenRound={onOpenRound} />
    <section className="bk-stack" aria-label="Full bracket"><h3>The full bracket</h3>
      <BracketTree rounds={view.rounds} fieldSize={view.settings.fieldSize} affectedIds={toRepair} onOpen={onOpenRound} /></section>
    {(canHost || awards.length > 0) && <section className="bk-stack" aria-label="Awards"><div><h3>Awards</h3>{canHost && <p className="bk-note">All optional. Skip straight to publishing if the table is done.</p>}</div>
      <ul className="bk-ballots">{BALLOTS.map(([type, label, hint]) => <Ballot key={type} {...{ type, label, hint, view, playerId, run, busy, onPendingChange }} award={awards.find(a => a.type === type)} />)}</ul></section>}
    {!isWritingProblem && <Problem problem={problem} onDismiss={dismiss} />}
    {isHost ? <div className="bk-stack bk-host" ref={publishRef} tabIndex={-1} role="group" aria-label="Publishing">
      <div className="bk-row">
        <Button kind="primary" disabled={Boolean(blocked || busy)} onClick={() => setPublishing(true)}>Publish championship</Button>
        {publishing && <Modal label="Publish this championship?" onDismiss={() => setPublishing(false)}>
          <div className="sheet-backdrop">
            <section className="review-panel bk-sheet bk-stack">
              <h2>Publish this championship?</h2>
              <p className="bk-note">The record, the titles and everyone’s statistics become permanent. After this, only an admin can correct it.</p>
              {blocked && <p role="status">{blocked}</p>}
              <div className="bk-row">
                <Button kind="quiet" disabled={Boolean(busy)} onClick={() => setPublishing(false)}>Never mind</Button>
                <Button kind="primary" disabled={Boolean(blocked || busy)} onClick={async () => { await run('publish'); setPublishing(false) }}>Publish</Button>
              </div>
            </section>
          </div>
        </Modal>}
        <Button disabled={Boolean(busy)} onClick={() => onCorrect()}>Correct a round</Button>
        <Confirm kind="quiet" label="Undo the final" question="Undo the final result?" yes="Undo it" disabled={Boolean(busy)} onConfirm={() => run('undo_last')}><p className="bk-note">The final opens again with the same matchup and arena.</p></Confirm>
        <Confirm kind="quiet" label="End without publishing" question="End without a championship?" yes="End it here" disabled={Boolean(busy)} onConfirm={() => run('end_early')}><p className="bk-note">The rounds are kept, without a champion or awards. You can reopen it later.</p></Confirm>
      </div>
      {blocked && <p className="bk-note" role="status">{blocked}</p>}
      <div className="round-manage" ref={manageRef} />
    </div> : <p role="status" className="round-hint">Waiting for the host to publish.</p>}
  </div>
}

export function AwardResults({ view, playerId }) {
  const awards = view.championship?.awards || []
  if (!awards.length) return null
  return <section className="bk-stack" aria-label="Awards"><h3>Awards</h3><ul className="bk-ballots">
    {BALLOTS.map(([type, label]) => { const award = awards.find(a => a.type === type); return award && <li key={type}><VotingPanel awardId={award.awardId} label={label} playerId={playerId} isHost={false} /></li> })}</ul></section>
}

export const hasChampion = view => view.endedReason === 'published' && isResolved(view.rounds.at(-1))
