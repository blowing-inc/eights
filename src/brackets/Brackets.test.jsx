import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { bracket, fighter } from '../bracketFixture.js'
import BracketTree from './BracketTree.jsx'
import Decision, { Pending } from './Decision.jsx'
import { Champions } from './Championship.jsx'
import BracketHistory from './BracketHistory.jsx'

vi.mock('../supabase.js', () => ({ supabase: {}, getPortraits: async () => [] }))
vi.mock('./Sheets.jsx', () => ({ BracketSheet: () => null, RoundSheet: ({ roundId }) => <div>Round sheet: {roundId}</div> }))

const players = [{ id: 'mike', name: 'Mike' }, { id: 'ana', name: 'Ana' }, { id: 'bot_1', name: 'Bot Alpha', isBot: true }]
const settings = { fieldSize: 4, allowEvolutions: true, allowMerges: true, blindVoting: false }
const view = (you = {}, change = {}) => ({ id: 'CUP1', players, settings: { ...settings, ...change }, you: { id: 'mike', role: 'player', isHost: true, canHost: true, writing: [], ...you } })
const live = (change = {}) => ({ id: 'r1', number: 1, stage: 0, slot: 0, status: 'live', voteNumber: 1, picks: {}, combatants: [fighter('a'), fighter('b', 'ana')], ...change })

describe('BracketTree', () => {
  const entrants = [{ state: 'hidden' }, { state: 'pending' }]
  it('says what is unknown without naming anyone', () => {
    const html = renderToStaticMarkup(<BracketTree fieldSize={4} rounds={[{ id: 'r1', number: 1, stage: 0, slot: 0, status: 'waiting', entrants, combatants: [] }]} onOpen={() => {}} />)
    expect(html).toContain('Hidden until they meet')
    expect(html).toContain('To be decided')
    expect(html).not.toContain('<button')
  })
  it('shows who advanced and the form that left the round', () => {
    const html = renderToStaticMarkup(<BracketTree fieldSize={4} rounds={bracket().rounds} affectedIds={['r3']} />)
    for (const text of ['↳ A2', '↳ CD', 'Needs repair']) expect(html).toContain(text)
  })
})

describe('Decision settings gates', () => {
  const render = (change, round = live(), mode) => renderToStaticMarkup(<Decision view={view({}, change)} round={round} mode={mode} send={() => {}} />)
  it('offers a merge only when the table allows it', () => {
    expect(render()).toContain('Draw and merge')
    expect(render({ allowMerges: false })).not.toContain('Draw and merge')
  })
  it('allows a plain draw only in the final', () => {
    expect(render()).not.toContain('>Draw…<')
    expect(render({}, live({ stage: 1 }))).toContain('>Draw…<')
  })
  it('never calls a vote while recording a correction', () => {
    expect(render()).toContain('Call another vote')
    expect(render({}, live(), 'revise')).not.toContain('Call another vote')
  })
  it('points out a tie', () => {
    expect(render({}, live({ picks: { mike: 'a', ana: 'b' } }))).toContain('The vote is tied')
  })
})

describe('Pending', () => {
  const round = live({ evolutionPending: { winnerId: 'a', writerId: 'ana' } })
  const render = (you, from = round) => renderToStaticMarkup(<Pending view={view(you)} round={from} send={() => {}} />)
  it('gives the host a way to reclaim it', () => {
    expect(render()).toContain('Ana is writing what A became.')
    expect(render()).toContain('Take it back')
  })
  it('gives the writer the form and a way out', () => {
    const html = render({ id: 'ana', isHost: false, canHost: false, writing: [{ roundId: 'r1', kind: 'evolution' }] })
    expect(html).toContain('Confirm evolution')
    expect(html).toContain('Pass it back')
  })
  it('tells everyone else without offering control', () => {
    const html = render({ id: 'zoe', isHost: false, canHost: false })
    expect(html).toContain('is writing')
    expect(html).not.toContain('<button')
  })
  it('never names a maker the server has withheld', () => {
    expect(render({}, live({ evolutionPending: { winnerId: 'a' } }))).toContain('Its maker is writing')
  })
})

describe('Champions', () => {
  it('crowns one champion with a runner-up', () => {
    const html = renderToStaticMarkup(<Champions view={bracket({ winner: fighter('a2') })} />)
    expect(html).toContain('Runner-up')
    expect(html).not.toContain('Co-champion')
  })
  it('lets a drawn final share the title', () => {
    const html = renderToStaticMarkup(<Champions view={bracket({ draw: { combatantIds: ['a2', 'cd'] } })} />)
    expect(html).toContain('Co-champion')
    expect(html).not.toContain('Runner-up')
  })
})

describe('Bracket history links', () => {
  const render = props => renderToStaticMarkup(<BracketHistory view={bracket({ winner: fighter('a2') })} {...props} />)
  it('opens the linked round number without an app sheet handler', () => {
    expect(render({ initialRound: 2 })).toContain('Round sheet: r2')
  })
  it('opens the initial round even when the app supplies a sheet handler', () => {
    expect(render({ initialRound: 2, showSheet: () => {} })).toContain('Round sheet: r2')
  })
  it('does not open a missing round', () => {
    expect(render({ initialRound: 20 })).not.toContain('Round sheet:')
  })
})
