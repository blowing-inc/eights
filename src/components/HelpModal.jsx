import { ArrowLeft, ArrowRight, X } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { useBrowseState } from '../navigation.js'
import Modal from './Modal.jsx'
import { btn } from '../styles.js'

const SECTIONS = [
  {
    title: 'The basics',
    content: `One player creates a room and shares the code. Everyone joins and drafts a roster of combatants — made-up characters, inside jokes, real people, anything goes.

Each round, one combatant per player is matched up. Players vote on the winner. The host confirms the result. Repeat until all rounds are played.`
  },
  {
    title: 'Creating a room',
    content: `Hit "Create a room" on the home screen and set your options:

· Roster size — how many combatants each player drafts (3–12). Default is 8.
· Allow spectators — lets people watch without playing.
· Anonymous combatants — hides owner names during voting.
· Blind voting — votes are hidden until everyone has picked.
· Bios required — forces players to write a bio for each combatant.

Share the room code or spectator link with your group.`
  },
  {
    title: 'The draft',
    content: `Fill your own roster and wait for Draft saved before leaving. In Classic, drafts and blind picks are hidden on screen but readable in room data. Keep sensitive information out of the game.

If you've played a previous game in a series, your champions from the last game are required — you must place them in a slot before you can lock in your roster.

The host can force-start an incomplete draft once at least two human players are ready.`
  },
  {
    title: 'Brackets',
    content: `Choose Brackets when you create a room. The table fills one field of combatants together, then plays it down to a champion. You keep voting after your last creation goes out.

Pass off an assignment you can't finish and it goes on The Block for someone else. Only the host sees the field before the opening.

A winner can evolve and carry on. A tie can become a merge, or the host picks a winner. Only the final can end in a draw.

The host can correct any round until the championship is published. Titles and statistics count from then on.`
  },
  {
    title: 'Voting',
    content: `Each round shows one combatant per player. Everyone votes for who they think should win. The host makes the final call. In a draw, the host chooses whether the tied combatants advance and, if enabled, whether they merge. With three or more, the host first chooses who tied.

When confirming a winner, the host can choose to evolve them and give them a new name and updated bio to mark how the victory changed them.`
  },
  {
    title: 'Evolution',
    content: `When a combatant wins a round, the host can evolve them instead of just confirming. Evolution is a narrative moment — it documents what changed.

The host can write the evolution themselves, or hand it to the combatant's owner. Either way, you pick a new name and write (or update) the bio for the evolved form.

The original combatant's stats and bio are preserved. The evolved variant is a new entry in The Cast with its own record. In a series, the evolved form appears as a required pick in the next draft.`
  },
  {
    title: 'The Chronicles',
    content: `Every game is saved in The Chronicles. Tap a room to see round-by-round results, combatant rosters, reactions, and chat.

If you hosted a completed game, you'll see a "Continue series" option — this starts a new draft with the same players, carrying forward champions and evolved forms.

A series groups all connected games together and shows standings across every game played.`
  },
  {
    title: 'The Cast',
    content: `The Cast lists published combatants. Search by name, bio text, or player name.

Each combatant page shows their win/loss record, bio history, reactions, and — if they evolved — the full lineage of what they became and why.`
  },
  {
    title: 'Accounts & guests',
    content: `Enter a name to play. The same browser can restore a guest session for up to 30 days. Choose Log in / Register to keep your identity with a username and five-digit PIN. Use My open lobbies to resume.

A host can send a disconnected guest a one-use rejoin link. Share it privately. It grants access to that guest across games, including their creations. Use a spectator link to watch and react.`,
  },
  {
    title: 'When the host leaves',
    content: `After 60 seconds without a host heartbeat, a participating Super Host can choose Assist absent host. One helper runs rounds until the host returns. The helper cannot remove players, force-start an incomplete draft, end the game or transfer hosting.

For a lasting handoff, the host can choose Transfer game host and confirm another human player. Series, season and league ownership stays the same.`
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
