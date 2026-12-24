import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import MatchupGrid from './MatchupGrid.jsx'

let images
vi.mock('../portraitStore.js', () => ({ usePortraits: ids => ids.map(id => images[id] || null) }))
vi.mock('./AvatarWithHover.jsx', () => ({ default: () => null }))

const combatants = ['Moss', 'Nova'].map((name, i) => ({ id: 'c' + i, name, bio: 'Hoots.', ownerId: 'p' + i, ownerName: 'Robin' }))
const voting = { hidden: false, pickers: {} }
const render = props => renderToStaticMarkup(<MatchupGrid combatants={combatants} players={[]} playerId="p0" voting={voting} {...props} />)

describe('MatchupGrid render paths', () => {
  beforeEach(() => { images = {} })

  it('shows names and no empty pictures when nothing is drawn', () => {
    const html = render()
    expect(html).toContain('data-portraits="none"')
    expect(html).toContain('Moss')
    for (const text of ['class="portrait"', 'Portrait available', 'No bio yet.']) expect(html).not.toContain(text)
  })
  it('gives the bio once, open or closed', () => {
    for (const openIds of [[], ['c0']]) expect(render({ openIds }).match(/Hoots\./g)).toHaveLength(2)
  })
  it('marks only the illustrated combatant when some are drawn', () => {
    images = { c1: { src: '/nova.png' } }
    const html = render()
    expect(html.match(/Portrait available/g)).toHaveLength(1)
    expect(html).not.toContain('/nova.png')
  })
  it('shows one picture on every card when all are drawn, open or closed', () => {
    images = { c0: { src: '/moss.png' }, c1: { src: '/nova.png' } }
    for (const openIds of [[], ['c0']]) expect(render({ openIds }).match(/class="portrait"/g)).toHaveLength(2)
  })
  it('offers Vote only to someone who has a vote', () => {
    expect(render()).not.toContain('Vote for')
    const html = render({ onVote: () => {}, myPick: 'c0' })
    expect(html).toContain('aria-label="Your pick: Moss"')
    expect(html).toContain('aria-label="Vote for Nova"')
    expect(html.match(/✓ Your pick/g)).toHaveLength(1)
  })
  it('keeps reactions on a closed card', () => {
    expect(render({ onReact: () => {} }).match(/aria-label="React to/g)).toHaveLength(2)
  })
  it('shows how each one ended, with the link and tallies but no controls to change them', () => {
    const round = { combatants, winner: combatants[0], evolution: { toId: 'x', toName: 'Fern' } }
    const props = { round, openIds: ['c0'], reactions: { p0: { c0: 'heart' } } }
    const html = render({ ...props, onRecord: () => {} })
    expect(html.match(/data-result="win"/g)).toHaveLength(1)
    for (const text of ['🏆 Winner', '<button type="button" class="matchup-change"', 'Evolved into', '❤️ 1', 'View stats for Moss']) expect(html).toContain(text)
    for (const text of ['React to', 'Vote for', 'Your pick']) expect(html).not.toContain(text)
    // The winner is in front. The other card is turned away and out of reach until it comes forward.
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(1)
    expect(html).toMatch(/data-aside="true"[^>]*>(?:(?!<li).)*Nova/s)
    expect(html).toContain('aria-label="Bring Nova to the front"')
    expect(html).toContain('aria-label="Bring to the front"')
    // Without a record to open, the new form is still named.
    expect(render(props)).toContain('<p class="matchup-change">Evolved into <strong>Fern</strong></p>')
  })
  it('starts every card settled, open or closed', () => {
    const html = render({ openIds: ['c0'] })
    expect(html).not.toMatch(/data-moving|data-motion|inert|style="[^"]*--open/)
    expect(html.match(/<div class="matchup-details" id="[^"]*">/g)).toHaveLength(1)
    expect(html.match(/<div class="matchup-details" id="[^"]*" hidden=""><\/div>/g)).toHaveLength(1)
  })
  it('labels an old image and offers the switch only inside the open card', () => {
    const image = { src: '/then.png', label: 'Then', otherSrc: '/now.png' }
    images = { c0: image, c1: image }
    const html = render({ round: { combatants, winner: combatants[0] }, isListed: true, openIds: ['c0'] })
    // Moss's card is open, where the stylesheet hides the small label. It stays in place for a card that closes.
    expect(html.match(/ Then<\/span>/g)).toHaveLength(2)
    expect(html.match(/ Then ⇄<\/span>|Then ⇄/g)).toHaveLength(1)
    expect(html.match(/Show Moss as they look now/g)).toHaveLength(1)
    expect(html).not.toContain('Show Nova')
  })
  it('gives a merger a card of its own, whose owners stay hidden in an anonymous room', () => {
    const merge = { fromIds: ['c0', 'c1'], toId: 'm', toName: 'Wildfire', toBio: 'Nobody planned it.', primaryOwnerId: 'gone', primaryOwnerName: 'Quinn', coOwnerNames: ['Jules'] }
    const round = { combatants, draw: { combatantIds: ['c0', 'c1'] }, drawOutcome: 'all_advance', merge }
    const html = render({ round, openIds: ['m'] })
    for (const text of ['Wildfire', '⚡ New form', 'Nobody planned it.', 'Quinn with Jules']) expect(html).toContain(text)
    expect(html.indexOf('Nobody planned it.')).toBeLessThan(html.indexOf('>Moss<'))
    expect(render({ round, openIds: ['m'], anonymous: true })).not.toMatch(/Quinn|Jules/)
    // The bar hides a name that does not fit, so an open card spells out everyone, also when the first has a profile.
    const seated = render({ round: { ...round, merge: { ...merge, primaryOwnerId: 'p0', primaryOwnerName: 'Robin' } }, openIds: ['m'], players: [{ id: 'p0', name: 'Robin' }] })
    expect(seated).toMatch(/matchup-details[^]*<p>by Robin with Jules/)
    expect(render({ round: { ...round, merge: undefined } })).not.toContain('Wildfire')
  })
  it('keeps two rows for a tie with a loser, and one when nobody lost or a whole round is listed', () => {
    const three = [...combatants, { ...combatants[0], id: 'c2', name: 'Sock' }]
    const depths = (round, props) => [...render({ combatants: three, round: { combatants: three, ...round }, ...props }).matchAll(/data-depth="(\w+)"/g)].map(m => m[1])
    expect(depths({ draw: { combatantIds: ['c0', 'c2'] } })).toEqual(['front', 'back'])
    expect(depths({ draw: true })).toEqual([])
    expect(depths({ winner: three[0] }, { isListed: true })).toEqual(['front', 'back'])
  })
})
