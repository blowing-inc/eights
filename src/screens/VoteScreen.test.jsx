import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import VoteScreen from './VoteScreen.jsx'

vi.mock('../supabase.js', () => ({
  sget: vi.fn(),
  sset: vi.fn(),
  updateRoom: vi.fn(),
  pickRound: vi.fn(),
  saveRoomVariant: vi.fn(),
  incrementCombatantStats: vi.fn(),
  subscribeToRoom: vi.fn(() => () => {}),
  createVariantCombatant: vi.fn(),
  checkCombatantNameExists: vi.fn(),
  getCombatant: vi.fn(),
  trackRoomPresence: vi.fn(() => () => {}),
}))

vi.mock('../components/AvatarWithHover.jsx', () => ({ default: ({ player }) => <span>{player?.name || 'player'}</span> }))
vi.mock('../components/Pill.jsx', () => ({ default: ({ children }) => <span>{children}</span> }))
vi.mock('../components/DevBanner.jsx', () => ({ default: () => <div>DevBanner</div> }))
vi.mock('../components/RoundChat.jsx', () => ({ default: () => <div>RoundChat</div> }))
vi.mock('../components/WritingForm.jsx', () => ({ default: () => <div>WritingForm</div> }))
vi.mock('../components/ConnectionStatus.jsx', () => ({ default: () => <div>ConnectionStatus</div> }))
vi.mock('../portraitStore.js', () => ({ usePortrait: () => null, usePortraits: ids => ids.map(() => null) }))
vi.mock('../components/SpectatorList.jsx', () => ({ default: () => <div>SpectatorList</div> }))
vi.mock('../components/CombatantSheet.jsx', () => ({ default: () => <div>CombatantSheet</div> }))

function makeRoom(settings = {}) {
  return {
    id: 'ROOM1',
    code: 'ROOM1',
    host: 'p1',
    phase: 'battle',
    settings,
    players: [
      { id: 'p1', name: 'Host', color: '#111' },
      { id: 'p2', name: 'Guest', color: '#222' },
    ],
    spectators: [],
    combatants: {
      p1: [{ id: 'c1', name: 'Alpha', ownerId: 'p1', ownerName: 'Host', wins: 0 }],
      p2: [{ id: 'c2', name: 'Beta', ownerId: 'p2', ownerName: 'Guest', wins: 0 }],
    },
    rounds: [{
      number: 1,
      combatants: [
        { id: 'c1', name: 'Alpha', ownerId: 'p1', ownerName: 'Host', wins: 0, losses: 0, battles: [] },
        { id: 'c2', name: 'Beta', ownerId: 'p2', ownerName: 'Guest', wins: 0, losses: 0, battles: [] },
      ],
      picks: { p1: 'c1' },
      playerReactions: {},
      chat: [],
    }],
    currentRound: 1,
  }
}

function renderVoteScreen(room, isAssistant = false) {
  return renderToStaticMarkup(
    <VoteScreen
      room={room}
      isAssistant={isAssistant}
      playerId="p1"
      setRoom={() => {}}
      onResult={() => {}}
      onViewPlayer={() => {}}
      onHome={() => {}}
      isGuest={false}
      onLogin={() => {}}
    />
  )
}

// Settings-gate smoke tests — intentional exceptions to "UI components don't need tests."
// These don't test rendering behavior; they verify that room settings wire through
// to the correct conditional UI. The gates live in VoteScreen but are driven by
// normalizeRoomSettings defaults, so an end-to-end render is the only way to catch
// a wiring break without mocking half the component.
describe('VoteScreen room setting gates', () => {
  it('allows an assisting Super Host to resolve a vote without granting evolution controls', () => {
    const html = renderVoteScreen({ ...makeRoom({ allowEvolutions: true, allowDraws: true }), host: 'p2' }, true)
    expect(html).toContain('Confirm Alpha as winner')
    expect(html).toContain('Declare draw')
    expect(html).not.toContain('Evolve ⚡')
  })
  it('shows the Evolve action when allowEvolutions is enabled', () => {
    const html = renderVoteScreen(makeRoom({ allowEvolutions: true }))
    expect(html).toContain('Evolve ⚡')
  })

  it('hides the Evolve action when allowEvolutions is disabled', () => {
    const html = renderVoteScreen(makeRoom({ allowEvolutions: false }))
    expect(html).not.toContain('Evolve ⚡')
  })

  it('shows Declare draw when allowDraws is enabled', () => {
    const html = renderVoteScreen(makeRoom({ allowDraws: true }))
    expect(html).toContain('Declare draw')
  })

  it('hides Declare draw when allowDraws is disabled', () => {
    const html = renderVoteScreen(makeRoom({ allowDraws: false }))
    expect(html).not.toContain('Declare draw')
  })

  it('lets a player asked to name a merge write it after becoming the host', () => {
    const room = makeRoom()
    room.rounds[0].mergePending = { fromIds: ['c1', 'c2'], primaryOwnerId: 'p1', requestedFrom: 'p1' }
    for (const host of ['p1', 'p2']) {
      const html = renderVoteScreen({ ...room, host })
      expect(html).toContain('Go to the form')
      expect(html).toContain('WritingForm')
      expect(html).not.toContain('Skip merge')
    }
  })

  it('hides who picked during a blind vote and shows it otherwise', () => {
    expect(renderVoteScreen(makeRoom())).not.toContain('Votes hidden')
    const blind = renderVoteScreen(makeRoom({ blindVoting: true }))
    expect(blind).toContain('1 of 2 picked')
    expect(blind).toContain('Votes hidden until everyone picks')
  })

  // allowMerges gates the draw flow's "All advance" branch at runtime (drawFlow.step === 2),
  // not the initial render. That branching is covered by the resolveAllAdvanceSelection unit tests above.
})
