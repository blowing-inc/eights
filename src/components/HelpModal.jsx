import { ArrowLeft, ArrowRight, X } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { useBrowseState } from '../navigation.js'
import Modal from './Modal.jsx'
import { btn } from '../styles.js'

const SECTIONS = [
  {
    title: 'The basics',
    content: `One player creates a room and shares the code. Everyone invents combatants — made-up characters, inside jokes, real people, anything goes — argues their case, and votes. The host makes the call.

Play Classic (everyone drafts a roster, one combatant each per round) or Brackets (one shared field fought down to a champion). The Chronicles keep the whole story so you can still explain why a traffic cone beat the moon.`
  },
  {
    title: 'Creating a room',
    content: `Choose "Create a room" on the home screen, pick Classic or Brackets, and set the table rules. Classic options:

· Roster size — combatants each player drafts (3–12, default 8).
· Open lobby — let anyone browse and join without a code.
· Allow spectators — let friends watch and react without playing.
· Anonymous combatants — hide owner names during voting.
· Blind voting — hide picks until everyone has voted.
· Bios required — require a bio before locking a draft.
· Allow evolutions, draws & merges — shape how rounds resolve.
· Arenas — none, single, random pool, or Playlist, plus optional arena evolution.

Share the 4-character code, invite link, or spectator link.`
  },
  {
    title: 'The draft',
    content: `Fill The Fight Card and wait for Draft saved before leaving. Tap Draw portrait on any slot to sketch your fighter — drawings are optional and never hold up play.

Logged-in players see their Workshop Stash in autocomplete. In Classic, drafts and blind picks are hidden on screen but readable in room data, so keep personal secrets out of the game.

In a series, your champions from the last game (or their latest evolved form) are required picks. The host can force-start an incomplete draft once at least two human players are ready.`
  },
  {
    title: 'Brackets',
    content: `Choose Brackets when you create a room. Set a field of 4, 8, 16, or 32 and choose player-created arenas, a Playlist, or a mix. The table fills the field together, and everyone keeps voting even after their creations go out.

Pass off an assignment you can't finish to The Block for someone else to take on. Only the host sees the full field before the opening. Live bios can be edited during a round without rewriting earlier rounds.

A winner can evolve and carry on. A tie can become a merge, or the host picks a winner. Only the final can end in a draw. The host can Revise results or Replay rounds until Publish championship — titles and stats count from that moment.`
  },
  {
    title: 'Voting',
    content: `Each round shows one combatant per player. Tap a card to vote for it, and tap it again to take your vote back. React along the bottom, and tap the arrow for the full bio, drawing, and Stats. Spectators can open cards and react too.

Blind voting hides who picked whom until all human players lock in. Arenas sit below the matchup with their rules; if arena evolution is on, the host can evolve the arena forward after a round resolves.

The host makes the final call. For draws, two combatants open straight at What happens? (regular draw, shared win, or merge); with three or more, pick who tied first. Undo reverses the last result before the next round starts. After the final round, the host can run an optional MVP ballot.`
  },
  {
    title: 'Evolution',
    content: `When a combatant wins, the host can evolve them instead of confirming as-is. Evolution is the joke turning into lore — it records who they beat and what they became.

The host can write it themselves or hand it to the owner. Either side can skip, take back, or decline so nobody gets stuck. Give the new form a unique name and updated bio.

The original keeps its stats and bio. The evolved variant is a new entry in The Cast with its full lineage. In a Classic series, the latest evolved form carries forward as a required pick in the next draft.`
  },
  {
    title: 'The Chronicles',
    content: `Every game lives in The Chronicles. Open a room to step through rounds, votes, reactions, chat, arenas, and rosters.

Series group connected games together with cumulative standings. If you hosted a completed Classic game, choose Continue series to start the next draft with returning champions and evolved forms.

Seasons group multiple series under one run with standings, optional season tone, and automatic and voted awards.`
  },
  {
    title: 'The Archive',
    content: `Browse the world your games have built inside The Archive: The Cast (every published combatant, its record, bio history, lineage, and awards), Groups, Arenas, Tags, and the Hall of Fame.

Use The Workshop to create and stash combatants, groups, arenas, Playlists, and drawings before a game. Stashed items auto-publish when they finish a Classic game. In Brackets, creations stay secret until revealed and return to your Stash if sent back.`
  },
  {
    title: 'Accounts & guests',
    content: `Enter a name to play right away. The same browser keeps a guest session for up to 30 days. Choose Log in / Register to save your identity with a username and five-digit PIN — signing in from a guest seat links that seat and its creations from the game.

Use My open lobbies to jump back into active games. A host can send a disconnected guest a one-use rejoin link (and revoke it later). Share it privately — it restores that guest across games. Use a spectator link for someone who just wants to watch.`
  },
  {
    title: 'When the host leaves',
    content: `After 60 seconds without a host heartbeat, a participating Super Host can choose Assist absent host. One helper keeps play moving until the host returns. They cannot remove players, force-start a draft, end the game, or transfer hosting — and in Brackets, they run rounds and ballots only.

For a lasting handoff, the host can choose Transfer game host and confirm another human player. Series, season, and league ownership stays the same.`
  },
]

export default function HelpModal({ onClose }) {
  const [section, setSection] = useBrowseState('section', 0)
  const s = SECTIONS[section]
  const activeTopic = useRef(null)

  useLayoutEffect(() => {
    function revealTopic() {
      activeTopic.current?.scrollIntoView({ block: 'nearest', inline: 'center' })
    }
    revealTopic()
    window.addEventListener('resize', revealTopic)
    return () => window.removeEventListener('resize', revealTopic)
  }, [section])

  return (
    <Modal label="How to play" onDismiss={onClose}>
    <div
      onClick={onClose}
      className="sheet-backdrop help-backdrop"
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{ background: 'var(--color-background-primary)', width: '100%', maxHeight: '85dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
      >
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px 12px', borderBottom: '0.5px solid var(--color-border-tertiary)' }}>
          <span style={{ fontSize: 16, fontWeight: 500, color: 'var(--color-text-primary)' }}>How to play</span>
          <button aria-label="Close help" onClick={onClose} style={{ background: 'transparent', border: 'none', fontSize: 20, color: 'var(--color-text-tertiary)', cursor: 'pointer', padding: '0 4px', lineHeight: 1 }}><X /></button>
        </div>

        {/* Section tabs */}
        <div className="help-tabs" style={{ display: 'flex', gap: 6, overflowX: 'auto', padding: '10px 16px', borderBottom: '0.5px solid var(--color-border-tertiary)', flexShrink: 0 }}>
          {SECTIONS.map((sec, i) => (
            <button
              key={i}
              ref={i === section ? activeTopic : null}
              aria-current={i === section ? 'step' : undefined}
              onClick={() => setSection(i)}
              style={{
                whiteSpace: 'nowrap', fontSize: 12, padding: '4px 10px', borderRadius: 99, border: '0.5px solid', cursor: 'pointer', flexShrink: 0,
                background:   i === section ? 'var(--color-background-info)' : 'transparent',
                color:        i === section ? 'var(--color-text-info)'       : 'var(--color-text-secondary)',
                borderColor:  i === section ? 'var(--color-border-info)'     : 'var(--color-border-tertiary)',
              }}
            >
              {sec.title}
            </button>
          ))}
        </div>

        {/* Content */}
        <div key={section} style={{ overflowY: 'auto', padding: '16px', flex: 1 }}>
          <h3 style={{ fontSize: 17, fontWeight: 500, color: 'var(--color-text-primary)', margin: '0 0 12px' }}>{s.title}</h3>
          {s.content.split('\n\n').map((para, i) => (
            <p key={i} style={{ fontSize: 14, color: 'var(--color-text-secondary)', lineHeight: 1.6, margin: '0 0 12px', whiteSpace: 'pre-line' }}>{para}</p>
          ))}
        </div>

        {/* Prev / Next */}
        <div style={{ display: 'flex', gap: 8, padding: '12px 16px', borderTop: '0.5px solid var(--color-border-tertiary)', flexShrink: 0 }}>
          <button
            onClick={() => setSection(i => i - 1)}
            disabled={section === 0}
            style={{ ...btn('ghost'), flex: 1, fontSize: 13, padding: '8px' }}
          ><ArrowLeft /> Prev</button>
          <button
            onClick={() => section === SECTIONS.length - 1 ? onClose() : setSection(i => i + 1)}
            style={{ ...btn('primary'), flex: 2, fontSize: 13, padding: '8px' }}
          >{section === SECTIONS.length - 1 ? 'Got it' : <>Next <ArrowRight /></>}</button>
        </div>
      </div>
    </div>
    </Modal>
  )
}
