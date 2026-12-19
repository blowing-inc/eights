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
    for (const text of ['class="portrait"', 'Portrait available', 'Hoots.']) expect(html).not.toContain(text)
  })
  it('marks only the illustrated combatant when some are drawn', () => {
    images = { c1: { src: '/nova.png' } }
    const html = render()
    expect(html.match(/Portrait available/g)).toHaveLength(1)
    expect(html).not.toContain('/nova.png')
  })
  it('shows every thumbnail when all are drawn', () => {
    images = { c0: { src: '/moss.png' }, c1: { src: '/nova.png' } }
    expect(render().match(/class="matchup-thumb"/g)).toHaveLength(2)
  })
  it('offers Vote only to someone who has a vote', () => {
    expect(render()).not.toContain('Vote for')
    const html = render({ onVote: () => {}, myPick: 'c0' })
    expect(html).toContain('aria-label="Your pick: Moss"')
    expect(html).toContain('aria-label="Vote for Nova"')
  })
})
