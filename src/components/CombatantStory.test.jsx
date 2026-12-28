import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import CombatantStory from './CombatantStory.jsx'

const moment = (number, extra) => ({ room: { code: 'MOON' }, round: { number }, at: Date.UTC(2026, 2, number, 12),
  result: 'win', opponents: ['Moss'], winners: [], tied: [], ...extra })
const run = end => ({ length: 3, first: moment(1), last: moment(4), end })
const render = story => renderToStaticMarkup(<CombatantStory story={story} onViewRoom={() => {}} />)
const ending = end => render({ debut: moment(1), best: run(end && moment(5, end)), current: null })

describe('CombatantStory', () => {
  it('shows nothing without a story', () => {
    expect(render(null)).toBe('')
  })
  it('shows only the debut before a run', () => {
    const html = render({ debut: moment(1, { result: 'loss', opponents: ['Moss', 'Kevin'] }), best: null, current: null })
    expect(html).toContain('Fought Moss and Kevin, and lost')
    expect(html).toContain('MOON round 1')
    expect(html).not.toContain('run')
  })
  it('does not claim a victory over a combatant that merged or advanced with it', () => {
    const debut = round => render({ debut: moment(1, { opponents: ['Moss', 'Kevin'], winners: ['Moss'], round: { number: 1, ...round } }), best: null, current: null })
    expect(debut({ merge: { toName: 'The Damp Garden' } })).toContain('Merged with Moss into The Damp Garden')
    expect(debut({ merge: {} })).toContain('Merged with Moss<')
    expect(debut({ drawOutcome: 'all_advance' })).toContain('Shared a win with Moss')
    expect(debut({})).not.toContain('and won')
  })
  it('says how the best run ended', () => {
    expect(ending({ result: 'loss', winners: ['Gravy Boat Captain'] })).toContain('Beaten by Gravy Boat Captain')
    expect(ending({ result: 'loss', winners: ['Moss', 'Kevin'] })).toContain('Beaten by Moss and Kevin')
    expect(ending({ result: 'loss', tied: ['Moss', 'Kevin'] })).toContain('Lost a round nobody won')
    expect(ending({ result: 'draw', tied: ['Moss'] })).toContain('Ended in a draw with Moss')
  })
  it('offers no round to open for a run nobody has ended', () => {
    const html = ending(null)
    expect(html).toContain('Still going')
    expect(html.match(/<button/g)).toHaveLength(2)
  })
  it('leaves out a date it does not have', () => {
    const undated = { ...run(null), last: moment(4, { at: null }) }
    const html = render({ debut: moment(1, { at: null }), best: undated, current: null })
    expect(html).toContain('<small>MOON round 1</small>')
    expect(html).toContain('<small>Mar 1, 2026 · from MOON round 1</small>')
    expect(html).not.toContain('Invalid Date')
  })
  it('adds a current run apart from the best', () => {
    const html = render({ debut: moment(1), best: run(moment(5, { result: 'loss', winners: ['Moss'] })), current: { ...run(null), length: 2 } })
    expect(html).toContain('Won 3 in a row')
    expect(html).toContain('Current run')
    expect(html).toContain('Won 2 in a row')
  })
})
