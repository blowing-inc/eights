import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { RoundResult } from './RoundRecord.jsx'

vi.mock('../portraitStore.js', () => ({ usePortraits: ids => ids.map(() => null) }))
vi.mock('./AvatarWithHover.jsx', () => ({ default: () => null }))
vi.mock('./SpectatorList.jsx', () => ({ default: () => null }))

const players = ['Robin', 'Sage'].map((name, i) => ({ id: 'p' + i, name }))
const combatants = ['Moss', 'Nova'].map((name, i) => ({ id: 'c' + i, name, bio: name + ' hoots.', ownerId: 'p' + i, ownerName: players[i].name }))
const open = { id: 'r1', number: 1, combatants, picks: { p0: 'c0' }, winner: null }
const won = { ...open, winner: combatants[0] }
const room = { phase: 'battle', players, settings: { anonymousCombatants: true, blindVoting: true } }
const render = props => renderToStaticMarkup(<RoundResult room={room} round={won} {...props} />)

describe('RoundResult render paths', () => {
  it('leads with the outcome and opens the winner', () => {
    const html = render()
    for (const text of ['Moss wins', 'Moss beat Nova.', 'Moss hoots.']) expect(html).toContain(text)
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(1) // Nova stands behind, turned away
    expect(html).toMatch(/data-open="true"[^>]*data-result="win"/)
    expect(html).not.toContain('arena-panel')
  })
  it.each(['result', 'none', 'all'])('says who a merger made, once, with %s open', open => {
    const merge = { fromIds: ['c0', 'c1'], toId: 'm', toName: 'Wildfire', toBio: 'Oops.' }
    const html = render({ round: { ...won, winner: null, draw: { combatantIds: ['c0', 'c1'] }, merge }, open })
    expect(html.match(/Oops\./g)).toHaveLength(1)
  })
  it('keeps owners and unfinished blind picks hidden at the table', () => expect(render({ open: 'all' })).not.toMatch(/Robin|Sage/))
  it('shows both in the history of a resolved round', () => {
    const html = render({ open: 'all', isHistory: true })
    for (const text of ['Picked by Robin', 'Sage', 'Nova hoots.']) expect(html).toContain(text)
  })
  it('protects a round still being voted on, even in the history', () => {
    const html = render({ round: open, open: 'all', isHistory: true })
    expect(html).toContain('No result yet')
    expect(html).not.toMatch(/Robin|Sage/)
  })
  it('renders an old record without combatants', () => expect(render({ round: { id: 'r0', winner: combatants[0] }, isHistory: true })).toContain('Moss wins'))
})
