import { useState } from 'react'
import { RoundLayout } from '../components/RoundLayout.jsx'
import { Button, Confirm, Problem } from './Bits.jsx'
import BracketTree from './BracketTree.jsx'
import { SettingsSummary } from './BracketsSettings.jsx'
import { isResolved } from './bracketLayout.js'
import { AwardResults, ChampionPath, Champions, hasChampion } from './Championship.jsx'
import { OpeningReplay } from './Opening.jsx'
import { BracketSheet, RoundSheet } from './Sheets.jsx'
import { useActions } from './useActions.js'

// A finished or interrupted bracket, as anyone may read it back.
//   act         only for someone who can reopen an early end
//   onNextGame  starts a fresh bracket with the same settings
export default function BracketHistory({ view, act, playerId, sheet, showSheet, onCloseSheet, initialRound, onNextGame, onHome, children }) {
  const { run, busy, problem, dismiss } = useActions(act)
  const [isReplaying, setIsReplaying] = useState(false)
  const [localSheet, setLocalSheet] = useState(() => {
    const round = view.rounds.find(round => round.number === initialRound)
    return round ? { kind: 'bracket-round', id: round.id } : null
  })
  const activeSheet = sheet || localSheet
  const closeSheet = () => { setLocalSheet(null); if (sheet) onCloseSheet?.() }
  const isPublished = hasChampion(view)
  const decided = view.rounds.filter(isResolved).length
  const when = view.championship?.publishedAt || view.endedAt || view.createdAt
  const openRound = round => {
    setLocalSheet(showSheet ? null : { kind: 'bracket-round', id: round.id })
    showSheet?.({ id: round.id }, 'bracket-round')
  }
  const hasOpening = view.opening?.combatants?.length > 0 || view.opening?.arenas?.length > 0
  // A lobby that was closed never started, so there is nothing to go back to.
  const canReopen = view.endedReason === 'early' && act && view.you?.isHost

  return <>
    <RoundLayout label="About this bracket" sidebar={<>
      <section className="round-card"><h3>Around the table</h3><p className="bk-note">{view.players.map(p => p.name).join(', ')}</p></section>
      <section className="round-card"><h3>How it was played</h3><SettingsSummary settings={view.settings} /></section>
      {children}
    </>}>
      <header className="round-heading">
        <h2>Bracket {view.code}</h2>
        <div className="round-heading-tools">{hasOpening && <button type="button" className="round-button" onClick={() => setIsReplaying(true)}>Replay opening</button>}</div>
        {when && <p className="round-progress">{new Date(when).toLocaleDateString(undefined, { dateStyle: 'long' })}</p>}
      </header>
      {isPublished ? <>
        <Champions view={view} showSheet={showSheet} />
        {(onNextGame || onHome) && <div className="bk-row">{onNextGame && <Button kind="primary" onClick={onNextGame}>Next Game</Button>}{onHome && <Button onClick={onHome}>Home</Button>}</div>}
        <ChampionPath view={view} onOpenRound={openRound} />
        <AwardResults view={view} playerId={playerId} />
      </> : <section className="bk-panel" aria-label="Ended early">
        <h3>Ended early</h3>
        <p className="bk-note">{decided ? decided + ' of ' + view.rounds.length + ' rounds were decided. No champion was crowned.' : 'No rounds were decided.'}</p>
        <Problem problem={problem} onDismiss={dismiss} />
        <div className="bk-row">
          {canReopen && <Confirm kind="primary" label="Reopen this bracket" question="Pick up where the table left off?" yes="Reopen it" disabled={Boolean(busy)} onConfirm={() => run('reopen')}>
            <p className="bk-note">Every matchup, arena and result is as you left it.</p></Confirm>}
          {onHome && <Button onClick={onHome}>Home</Button>}
        </div>
      </section>}
      {view.rounds.length > 0 && <section className="bk-stack" aria-label="Full bracket"><h3 className="bk-title">The bracket</h3><BracketTree rounds={view.rounds} fieldSize={view.settings.fieldSize} onOpen={openRound} /></section>}
    </RoundLayout>
    {isReplaying && <OpeningReplay view={view} onClose={() => setIsReplaying(false)} />}
    {activeSheet?.kind === 'bracket' && <BracketSheet view={view} onOpen={openRound} onClose={closeSheet} />}
    {activeSheet?.kind === 'bracket-round' && <RoundSheet key={activeSheet.id} view={view} roundId={activeSheet.id} showSheet={showSheet} onClose={closeSheet} />}
  </>
}
