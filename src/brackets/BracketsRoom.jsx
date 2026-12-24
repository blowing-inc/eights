import { useEffect, useState } from 'react'
import { PageBack } from '../components/PageHeader.jsx'
import { trackRoomPresence } from '../supabase.js'
import BracketHistory from './BracketHistory.jsx'
import BracketsDraft from './BracketsDraft.jsx'
import BracketsLobby from './BracketsLobby.jsx'
import BracketsPlay from './BracketsPlay.jsx'
import { ChampionshipReview } from './Championship.jsx'
import Corrections from './Corrections.jsx'
import EditBio from './EditBio.jsx'
import Opening, { OpeningReplay } from './Opening.jsx'
import { BracketSheet, RoundSheet } from './Sheets.jsx'
import './Brackets.css'

/**
 * A live bracket for players, the host and spectators. The server decides what is in
 * `view`, so nothing here hides a secret. It only presents what it was given.
 *   act(action, payload)  resolves to the new view, or throws with a code and a sentence
 *   sheet, showSheet, onCloseSheet  the app's history-aware sheets. This screen draws
 *                         the kinds that start with "bracket"
 */
export default function BracketsRoom({ view, act, api, playerId, isGuest, holding, manageRef, sheet, showSheet, onCloseSheet, onDraw, onLogin, onBack, onHome, onNextGame, onViewPlayer }) {
  const { phase, you } = view
  const [presentIds, setPresentIds] = useState(null)
  const [isReplaying, setIsReplaying] = useState(false)
  useEffect(() => you.role ? trackRoomPresence(view.id, playerId, you.isHost ? 'host' : you.role, { onPresenceChange: setPresentIds }) : undefined,
    [view.id, playerId, you.role, you.isHost])

  const editing = sheet?.over || sheet // drawing keeps its editor open below
  const replay = () => setIsReplaying(true)
  const openRound = round => showSheet({ id: round.id }, 'bracket-round')
  const correct = roundId => showSheet({ id: roundId }, 'bracket-correct')
  const canCorrect = you.isHost && (phase === 'play' || phase === 'review')
  const common = { view, act, api, playerId, presentIds, isGuest, onLogin }

  if (phase === 'ended') return <><PageBack onClick={onBack} /><BracketHistory {...{ view, act, playerId, sheet, showSheet, onCloseSheet, onHome }} onNextGame={you.role === 'player' ? onNextGame : undefined} /></>
  return <>
    <PageBack onClick={phase === 'lobby' ? onBack : onHome} home={phase !== 'lobby'} />
    {phase === 'lobby' && <BracketsLobby {...common} manageRef={manageRef} onViewPlayer={onViewPlayer} />}
    {phase === 'draft' && <BracketsDraft {...common} holding={holding} onDraw={onDraw} manageRef={manageRef} />}
    {phase === 'opening' && <Opening view={view} act={act} onReplay={replay} onOpenRound={openRound} manageRef={manageRef} />}
    {phase === 'play' && <BracketsPlay {...common} manageRef={manageRef} showSheet={showSheet} onViewBracket={() => showSheet(null, 'bracket')} onCorrect={() => correct()} />}
    {phase === 'review' && <ChampionshipReview {...{ view, act, playerId, showSheet }} onOpenRound={openRound} onCorrect={() => correct()} manageRef={manageRef} />}

    {isReplaying && <OpeningReplay view={view} onClose={() => setIsReplaying(false)} />}
    {!isReplaying && sheet?.kind === 'bracket' && <BracketSheet view={view} onOpen={openRound} onReplay={replay} onClose={onCloseSheet} />}
    {sheet?.kind === 'bracket-round' && <RoundSheet key={sheet.id} view={view} roundId={sheet.id} showSheet={showSheet} onCorrect={canCorrect ? correct : undefined} onClose={onCloseSheet} />}
    {editing?.kind === 'bracket-bio' && <EditBio key={editing.id} view={view} act={act} combatantId={editing.id} roundId={editing.roundId} isCovered={Boolean(sheet.over)}
      playerId={playerId} onDraw={c => showSheet(c, 'draw', undefined, editing)} onClose={onCloseSheet} />}
    {sheet?.kind === 'bracket-correct' && canCorrect && <Corrections view={view} act={act} roundId={sheet.id} onClose={onCloseSheet} />}
  </>
}
