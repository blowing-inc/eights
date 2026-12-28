import { test, expect } from '@playwright/test'
import { layoutIssues } from './visual-checks.js'

// Players write the names, and nothing limits a word to the width of a phone. Every page
// that shows them opens twice, with ordinary words and with words too long for a line. The
// page keeps its width either way, and the short labels beside a name stay in one piece.

const long = 'Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch'
const link = 'https://example.com/a/link/that/has/no/spaces/anywhere/in/it/at/all'
const words = {
  ordinary: { players: ['Robin', 'Morgan', 'Sage'], fighters: ['Moss', 'Nova', 'Wet Sock'], bio: 'Grows on the north side of every argument.',
    place: 'The Laundromat', season: 'Spring Cup', tag: 'damp', chat: 'Never trust a sock.' },
  long: { players: ['RobinTheUnreasonablyLongUsernameHolder', 'Morgan_the_magnificent_and_terrible', 'Sage'], fighters: [long, 'Moss' + long, 'Wet Sock'],
    bio: link + ' ' + long, place: 'Laundromat' + long, season: 'Season' + long, tag: long, chat: 'A' + 'a'.repeat(90) + 'h' },
}
const createdAt = Date.UTC(2026, 0, 10), resolvedAt = createdAt + 60_000

function build({ players: names, fighters: called, bio, place, season, tag, chat }) {
  const players = names.map((name, i) => ({ id: 'p' + i, name, color: '#73509c', isGuest: false }))
  const fighters = players.map((p, i) => ({ id: 'f' + i, name: called[i], bio, ownerId: p.id, ownerName: p.name, wins: 1, losses: 0, draws: 0, battles: [] }))
  const combatants = Object.fromEntries(fighters.map(c => [c.ownerId, [c]]))
  const tone = { tags: [tag, 'loud'], premise: bio }
  const arena = { id: 'a1', name: place, description: bio, houseRules: bio }
  const round = { id: 'r1', number: 1, createdAt, combatants: fighters, arena, picks: { p0: 'f0', p1: 'f0' },
    playerReactions: { p1: { f0: 'heart' } }, chat: [{ playerName: names[1], text: chat }] }
  const voting = { id: 'MOON', code: 'MOON', _revision: 1, host: 'p0', phase: 'voting', players, spectators: [{ id: 's', name: names[2] }],
    currentRound: 1, rounds: [round], combatants, settings: { rosterSize: 1, isPublic: true }, tone, seriesId: 'SKY', seriesIndex: 1, createdAt }
  const before = { ...voting, rounds: [], currentRound: 0, combatants: {} }
  const won = { ...voting, phase: 'battle', rounds: [{ ...round, winner: fighters[0], resolvedAt, serverResolvedAt: resolvedAt,
    evolution: { fromId: 'f0', fromName: called[0], toId: 'f3', toName: 'Old' + called[0], toBio: bio, ownerId: 'p0', ownerName: names[0], authorId: 'p0' } }] }
  const ended = { ...won, phase: 'ended', seasonId: 'S1' }
  const rows = fighters.map(c => ({ ...c, owner_id: c.ownerId, owner_name: c.ownerName, status: 'published', tags: [tag], created_at: '2026-01-10' }))
  return { players, rows, voting, won, ended, lobby: { ...before, phase: 'lobby' }, drafting: { ...before, phase: 'draft', combatants: { p0: [fighters[0]] } },
    child: { ...rows[0], id: 'f3', name: 'Old' + called[0], lineage: { rootId: 'f0', parentId: 'f0', generation: 1,
      bornFrom: { gameCode: 'MOON', roundNumber: 1, parentName: called[0], opponentName: called[1] } } },
    season: { id: 'S1', owner_id: 'p0', name: season, status: 'active', players: names.map(name => ({ name })), series_count: 3, series_played: 1, created_at: '2026-01-10' } }
}

async function open(page, data, entry, room = data.ended) {
  await page.routeWebSocket('**/realtime/**', () => {})
  await page.route('**/rest/v1/**', route => {
    const url = new URL(route.request().url())
    const endpoint = url.pathname.split('/').pop(), asks = key => url.searchParams.get(key)?.startsWith(key === 'or' ? '(' : 'eq.')
    const status = { revision: 1, host_id: 'p0', acting_host_id: null }
    const users = data.players.map(p => ({ id: p.id, username: p.name, created_at: '2026-01-10', favorite_combatant_id: 'f0', favorite_combatant_name: data.rows[0].name }))
    return route.fulfill({ json: {
      eights_session: entry.page === 'spectate' ? { id: 's', username: data.players[2].name } : { id: 'p0', username: data.players[0].name }, eights_room_heartbeat: status, eights_spectator_host_status: status,
      // Lists read in pages until one comes back empty.
      rooms: url.searchParams.get('id')?.startsWith('gt.') ? [] : [{ id: room.id, data: room, updated_at: '2026-01-10' }],
      seasons: asks('id') ? data.season : [data.season],
      users: asks('id') ? users[0] : users,
      combatants: asks('id') ? data.rows[0] : asks('or') ? [data.rows[0], data.child] : data.rows,
    }[endpoint] ?? [] })
  })
  await page.addInitScript(state => {
    localStorage.setItem('eights_session_token', 'fixture')
    if (!history.state) history.replaceState({ eights: { index: 1, ...state } }, '')
  }, entry)
  await page.goto('/')
}

// [name, entry, the text that says the page has loaded, the room to serve]
const pages = [
  ['lobby', { page: 'game', id: 'MOON' }, 'fullName', 'lobby'],
  ['spectated lobby', { page: 'spectate', id: 'MOON' }, 'fullName', 'lobby'],
  ['draft', { page: 'game', id: 'MOON' }, 'Draft submitted!', 'drafting'],
  ['round', { page: 'game', id: 'MOON' }, 'fighter', 'voting'],
  ['result', { page: 'game', id: 'MOON' }, 'fighter', 'won'],
  ['open games', { page: 'lobbies' }, 'fullName', 'drafting'],
  ['joining', { page: 'join' }, 'Your room', 'lobby'],
  ['archive', { page: 'archive' }, 'fighter'],
  ['record', { page: 'fighter', id: 'f0' }, 'latest'],
  ['workshop', { page: 'workshop' }, 'fighter'],
  ['players', { page: 'players' }, 'fullName'],
  ['profile', { page: 'profile', id: 'p0' }, 'fighter'],
  ['chronicles', { page: 'chronicles' }, 'fullName'],
  ['past game', { page: 'history-room', id: 'MOON' }, 'fighter'],
  ['seasons', { page: 'seasons' }, 'season'],
  ['season', { page: 'season', id: 'S1' }, 'season'],
]

for (const kind of ['ordinary', 'long']) test.describe(kind + ' words', () => {
  for (const [name, entry, ready, room] of pages) test(name, async ({ page, isMobile }) => {
    const data = build(words[kind])
    await open(page, data, entry, data[room])
    const text = { fullName: data.players[1].name, fighter: data.rows[0].name, season: data.season.name }[ready] || ready
    await expect(page.getByText(text).first()).toBeVisible()
    for (const width of isMobile ? [320, 390] : [1280]) {
      await page.setViewportSize({ width, height: 800 })
      expect.soft(await page.evaluate(layoutIssues), width + ' px').toEqual([])
    }
  })
})
