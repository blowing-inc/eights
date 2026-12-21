import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { bracket, fighter } from '../bracketFixture.js'
import { bracketCareer, playerBracketCareer } from '../bracketRules.js'
import { Career, CombatantCareer } from './Career.jsx'

vi.mock('../supabase.js', () => ({ getPublishedBrackets: async () => [] }))

const rooms = [bracket({ winner: fighter('a2') })]
const render = (brackets, props) => renderToStaticMarkup(
  <Career overall={{ wins: 5, losses: 1, draws: 0 }} classic={{ wins: 4, losses: 1, draws: 0 }} brackets={brackets} {...props} />)

describe('Career', () => {
  it('splits the modes and names the champion', () => {
    const html = render(bracketCareer(rooms, 'a2'), { onViewRoom() {} })
    for (const text of ['Overall', 'Classic', 'Brackets', 'Championships', 'Champion', 'field of 4', '<button']) expect(html).toContain(text)
    expect(html).not.toContain('lineage')
  })
  it('credits an earlier form with lineage and not the title', () => {
    const html = render(bracketCareer(rooms, 'a'))
    expect(html).toContain('Part of the champion’s lineage')
    expect(html).toContain('Became A2')
    expect(html).toContain('<dt>Championships</dt><dd>0</dd>')
    expect(html).not.toContain('<button')
  })
  it('lists writing for someone else apart from a player’s own results', () => {
    expect(render(playerBracketCareer(rooms, 'zoe'))).toContain('Also wrote A2')
  })
  it('stays out of the way for a combatant who never entered one', () => {
    expect(renderToStaticMarkup(<CombatantCareer combatant={{ id: 'x', wins: 3 }} />)).toBe('')
  })
})
