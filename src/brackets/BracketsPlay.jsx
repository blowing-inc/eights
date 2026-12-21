import { useEffect, useState } from 'react'
import ArenaPanel from '../components/ArenaPanel.jsx'
import ConnectionStatus from '../components/ConnectionStatus.jsx'
import MatchupGrid from '../components/MatchupGrid.jsx'
import { ChatCard, RoundEvents, RoundLayout } from '../components/RoundLayout.jsx'
import { RoundResult } from '../components/RoundRecord.jsx'
import SpectatorList from '../components/SpectatorList.jsx'
import { civilWars } from '../matchup.js'
import { deleteArenaReaction, getArenaReaction, getGroupsForCombatants, upsertArenaReaction } from '../supabase.js'
import { Button, Confirm, EndEarly, Problem } from './Bits.jsx'
import { bracketVoting, isResolved, nextRound, roundName, stageName } from './bracketLayout.js'
import Decision, { ChooseWriter, Pending, hasPendingResult } from './Decision.jsx'
import { useActions } from './useActions.js'
import Writing from './Writing.jsx'

function useArenaLike(arenaId, playerId) {
  const [like, setLike] = useState(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!arenaId) return
    let active = true
    getArenaReaction(arenaId, playerId).then(found => { if (active) setLike(found) })
    return () => { active = false }
  }, [arenaId, playerId])
  async function react(value) {
    setBusy(true)
    if (like === value) await deleteArenaReaction(arenaId, playerId)
    else await upsertArenaReaction(arenaId, playerId, value)
    setLike(like === value ? null : value)
    setBusy(false)
  }
  return { reaction: like, busy, onReact: react }
}

export function RoundRecord({ view, round, showSheet, open, titled }) {
  return <RoundResult room={view} round={round} voting={bracketVoting(round, view.players)} isHistory showSheet={showSheet} open={open} titled={titled} />
}

// The host can change the arena once while its round is the one on the table.
function ArenaChange({ view, round, send, busy, problem }) {
  const [step, setStep] = useState(null)
  const { arena } = round
  if (!arena || round.arenaEvolution || round.arenaEvolutionPending || !view.settings.arenaEvolutionEnabled) return null
  if (!step) return <div className="bk-row bk-center"><Button onClick={() => setStep('who')}>Evolve {arena.name}…</Button></div>
  if (step === 'who') return <><ChooseWriter view={view} question={'Who writes what ' + arena.name + ' became?'} busy={Boolean(busy)} onSelf={() => setStep('write')} onBack={() => setStep(null)}
    onAsk={writer => send('request_arena_evolution', { roundId: round.id, ...writer })} /><Problem problem={problem} /></>
  return <Writing kind="arena" id={[view.id, round.id, 'host-arena'].join(':')} from={arena} problem={problem} busy={busy} cancelLabel="Back"
    onSubmit={text => send('write_arena_evolution', { roundId: round.id, ...text })} onCancel={() => setStep('who')} />
}

// What comes next. Opponents are named only when the table already knows them.
function Next({ view, next, send, busy, problem }) {
  const { fieldSize } = view.settings
  const { canHost } = view.you
  const name = roundName(next, fieldSize)
  const known = next.entrants.map(e => next.combatants.find(c => c.id === e.combatantId)?.name)
  const isNewStage = next.slot === 0 && next.stage > 0 && next.status !== 'affected'
  const isRepair = next.status === 'affected'
  const [isRecording, setIsRecording] = useState(view.repair?.path === 'revise')
  const canRecord = isRepair && view.you.isHost && next.combatants.length === 2
  return <section className="bk-panel" aria-label="What happens next" data-tone={isRepair ? 'warning' : undefined}>
    <p className="round-eyebrow">{isRepair ? 'To repair' : isNewStage ? stageName(next.stage, fieldSize) + ' set' : 'Up next'}</p>
    <h3>{name}</h3>
    <p className="bk-note">{known.every(Boolean) ? known.join(' meets ') : known.some(Boolean) ? known.find(Boolean) + ' meets someone new' : 'Two new opponents'}</p>
    {canRecord && isRecording ? <>
      <Decision key={next.id} view={view} round={next} send={send} busy={busy} problem={problem} mode="revise" />
      <div className="bk-row bk-center"><Button kind="quiet" onClick={() => setIsRecording(false)}>Play it again instead</Button></div>
    </> : canHost ? <>
      <div className="bk-row">
        <Button kind="primary" disabled={Boolean(busy)} onClick={() => send('start_round', { roundId: next.id })}>{busy === 'start_round' ? 'Starting…' : (isRepair ? 'Replay ' : 'Start ') + name}</Button>
        {canRecord && <Button onClick={() => setIsRecording(true)}>Record the result</Button>}
      </div>
      <Problem problem={problem} />
    </> : <p role="status" className="bk-note">Waiting for the host.</p>}
  </section>
}

// Play, one round at a time. The same screen serves players, the host and spectators.
export default function BracketsPlay({ view, act, playerId, presentIds, manageRef, showSheet, onViewBracket, onCorrect }) {
  const { run, busy, problem, dismiss } = useActions(act)
  // A slow reaction must not swallow a vote, so each waits only for itself.
  const votes = useActions(act)
  const faces = useActions(act)
  const { you, rounds, settings } = view
  const round = rounds.find(r => r.number === view.currentRound)
  const isLive = round?.status === 'live'
  // A correction can make the round on the table one that needs playing or recording again.
  const isToRepair = round?.status === 'affected'
  const isDone = isResolved(round) && !isToRepair
  const isPlayer = you.role === 'player'
  const voting = round && bracketVoting(round, view.players)
  const next = nextRound(rounds.filter(r => r.id !== round?.id || r.status === 'affected'))
  const [groups, setGroups] = useState({})
  const ids = round?.combatants.map(c => c.id).join()
  useEffect(() => {
    if (!ids) return
    let active = true
    getGroupsForCombatants(ids.split(',')).then(found => { if (active) setGroups(found) })
    return () => { active = false }
  }, [ids])
  const arenaLike = useArenaLike(round?.arena?.id, playerId)
  const send = (action, payload) => run(action, payload)
  // Votes and reactions name the matchup they are for, so a late one is refused.
  const pick = combatantId => votes.run('pick', { roundId: round.id, voteNumber: round.voteNumber, combatantId: you.pick === combatantId ? null : combatantId })
  const about = kind => problem && kind.includes(problem.action) ? problem : null
  const isArenaProblem = ['request_arena_evolution', 'write_arena_evolution'].includes(problem?.action)
  const decided = rounds.filter(isResolved).length

  const sidebar = <>
    <section className="round-card">
      <h3>The table</h3>
      <ConnectionStatus stacked players={view.players.filter(p => !p.left)} presentIds={presentIds} isHost={you.isHost} roomCode={view.code} pickedIds={isLive ? voting.pickedIds : []} />
      {you.isHost && <div className="bk-manage">
        {decided > 0 && <Confirm label="Undo the latest result" question="Undo the latest result?" yes="Undo it" disabled={Boolean(busy)} onConfirm={() => run('undo_last')}>
          <p className="bk-note">The round opens again with the same matchup and arena. Nothing is reshuffled.</p></Confirm>}
        {decided > 0 && <Button onClick={onCorrect}>Correct an earlier round</Button>}
        <EndEarly busy={busy} run={run}>The rounds so far are kept, without a champion.</EndEarly>
        <Problem problem={about(['undo_last', 'end_early'])} onDismiss={dismiss} />
      </div>}
      <div className="round-manage" ref={manageRef} />
    </section>
    {round && <ChatCard round={round} onSend={isPlayer && isLive ? async text => Boolean(await act('chat', { roundId: round.id, text, requestId: crypto.randomUUID() })) : undefined} />}
  </>

  if (!round) return <RoundLayout sidebar={sidebar}>{next && <Next key={next.id} {...{ view, next, send, busy, problem }} />}</RoundLayout>
  return <RoundLayout sidebar={sidebar}>
    <header className="round-heading bk-heading">
      <h2>{roundName(round, settings.fieldSize)} <span className="bk-nowrap">· {round.number} of {rounds.length}</span></h2>
      <div className="round-heading-tools"><SpectatorList spectators={view.spectators} /><button type="button" className="round-button" onClick={onViewBracket}>View Bracket</button></div>
      {isLive && <div className="round-progress">
        <span className="round-pips" aria-hidden="true">{Array.from({ length: voting.total }, (_, i) => <i key={i} data-picked={i < voting.picked} />)}</span>
        <span role="status">{voting.picked} of {voting.total} picked</span>
        {voting.hidden && <span>Votes hidden until everyone picks</span>}
        {round.voteNumber > 1 && <span>Vote {round.voteNumber}</span>}
      </div>}
    </header>

    {isDone ? <RoundRecord key={round.id} view={view} round={round} showSheet={showSheet} /> : <>
      <RoundEvents wars={civilWars(round.combatants, groups)} />
      {isToRepair ? <p className="round-hint">A correction changed what led here, so this round is open again. The old result is kept apart.</p> : isPlayer ? <p className="round-hint">Vote for the outcome you believe in, whoever made them.</p> : <p className="round-hint">Deliberation in progress. Open a combatant to react while you wait.</p>}
      <MatchupGrid key={round.id + round.voteNumber} combatants={round.combatants} players={view.players} playerId={playerId} reactions={round.playerReactions}
        voting={voting} groups={groups} myPick={you.pick} onRecord={showSheet}
        canEdit={c => isPlayer && isLive && Boolean(you.bios?.[c.id])} onEdit={c => showSheet(c, 'bracket-bio', round.id)}
        onDraw={isPlayer && isLive ? c => showSheet(c, 'draw') : undefined}
        onVote={isPlayer && isLive ? pick : undefined}
        onReact={isLive && you.role ? (combatantId, emoji) => faces.run('react', { roundId: round.id, combatantId, emoji }) : undefined} />
      <Problem problem={votes.problem} onDismiss={votes.dismiss} />
      <Problem problem={faces.problem} onDismiss={faces.dismiss} />
      <ArenaPanel arena={round.arena} evolution={round.arenaEvolution} {...(isPlayer && arenaLike)} />
    </>}

    <section className="round-actions" aria-label="Round actions">
      <Pending {...{ view, round, send, busy }} problem={about(['write_evolution', 'write_merge', 'write_arena_evolution', 'decline_writing', 'take_back'])} />
      {isLive && you.canHost && !hasPendingResult(round) && <Decision key={round.id + round.voteNumber} {...{ view, round, send, busy }}
        problem={about(['resolve', 'request_evolution', 'request_merge', 'call_vote'])} />}
      {isLive && !you.canHost && !hasPendingResult(round) && isPlayer && <p>{you.pick ? 'Your pick is in. Make your case, then the host decides.' : 'The table votes and the host decides.'}</p>}
      {you.canHost && !isToRepair && <ArenaChange key={round.id} {...{ view, round, send, busy }} problem={isArenaProblem ? problem : null} />}
      {(isDone || isToRepair) && next && <Next key={next.id + next.status} {...{ view, next, send, busy }} problem={about(['start_round', 'revise_round'])} />}
    </section>
  </RoundLayout>
}
