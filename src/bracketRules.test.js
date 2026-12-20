import { describe, expect, it } from 'vitest'
import {
  bracketAppearance, bracketCareer, bracketHeadline, championLineage, championPath, championsOf, defaultBracketSettings, finishLabel,
  isBracket, nextBracketSettings, normalizeBracketSettings, playerBracketCareer, playlistProblem, runnerUpOf, withFieldSize,
} from './bracketRules.js'

const fighter = (id, ownerId = 'mike') => ({ id, name: id.toUpperCase(), bio: '', ownerId })
const known = (id, fromRoundId) => ({ state: 'known', combatantId: id, fromRoundId })

// Four entries: A beat B and evolved into A2. C and D merged into CD. A2 beat CD.
function bracket(final = {}, extra = {}) {
  const a2 = fighter('a2'), cd = fighter('cd', 'ana')
  return {
    id: 'CUP1', code: 'CUP1', mode: 'brackets', phase: 'ended', endedReason: 'published', createdAt: 10,
    players: [{ id: 'mike' }, { id: 'ana' }, { id: 'zoe' }, { id: 'bot_1', isBot: true }],
    settings: { fieldSize: 4 },
    rounds: [
      { id: 'r1', number: 1, stage: 0, slot: 0, entrants: [known('a'), known('b')], combatants: [fighter('a'), fighter('b', 'ana')], winner: fighter('a'),
        evolution: { fromId: 'a', fromName: 'A', toId: 'a2', toName: 'A2', ownerId: 'mike', authorId: 'zoe' } },
      { id: 'r2', number: 2, stage: 0, slot: 1, entrants: [known('c'), known('d')], combatants: [fighter('c', 'ana'), fighter('d')],
        draw: { combatantIds: ['c', 'd'] }, drawOutcome: 'all_advance',
        merge: { fromIds: ['c', 'd'], fromNames: ['C', 'D'], toId: 'cd', toName: 'CD', primaryOwnerId: 'ana', authorId: 'ana' } },
      { id: 'r3', number: 3, stage: 1, slot: 0, entrants: [known('a2', 'r1'), known('cd', 'r2')], combatants: [a2, cd], ...final },
    ],
    ...extra,
  }
}
const won = { winner: fighter('a2') }
const ids = list => list.map(x => x.id)

describe('settings', () => {
  it('defaults to sixteen combatants and half as many arenas', () => {
    expect(normalizeBracketSettings()).toEqual(defaultBracketSettings)
    expect(normalizeBracketSettings({ fieldSize: 32 }).arenaCount).toBe(16)
  })
  it('keeps every choice within its limits', () => {
    const s = normalizeBracketSettings({ fieldSize: 6, arenaSource: 'mixed', arenaCount: 1, playerArenaCount: 9, arenaDeal: 'x', revealField: 'y' })
    expect(s).toMatchObject({ fieldSize: 16, arenaCount: 2, playerArenaCount: 1, arenaDeal: 'stage', revealField: 'announce' })
    expect(normalizeBracketSettings({ arenaCount: 500 }).arenaCount).toBe(64)
  })
  it('follows the field until the host picks a pool size', () => {
    expect(withFieldSize(defaultBracketSettings, 4).arenaCount).toBe(2)
    expect(withFieldSize({ ...defaultBracketSettings, arenaCount: 1 }, 32).arenaCount).toBe(1)
  })
  it('spots a Playlist that cannot fill its share', () => {
    const s = { ...defaultBracketSettings, arenaSource: 'playlist', playlistId: 'p' }
    expect(playlistProblem(defaultBracketSettings, 0)).toBe(null)
    expect(playlistProblem({ ...s, playlistId: null })).toEqual({ kind: 'missing', need: 8 })
    expect(playlistProblem(s)).toBe(null)
    expect(playlistProblem(s, 8)).toBe(null)
    expect(playlistProblem(s, 5)).toEqual({ kind: 'small', have: 5, need: 8 })
    expect(playlistProblem({ ...s, arenaSource: 'mixed', playerArenaCount: 3 }, 5)).toBe(null)
  })
  it('carries only settings into the next game', () => {
    expect(nextBracketSettings(bracket(won)).fieldSize).toBe(4)
    expect(isBracket({ settings: {} })).toBe(false)
  })
})

describe('final outcomes', () => {
  it('crowns an unchanged or evolved winner and names the runner-up', () => {
    expect(ids(championsOf(bracket(won)))).toEqual(['a2'])
    const evolved = bracket({ ...won, evolution: { fromId: 'a2', toId: 'a3', toName: 'A3', ownerId: 'mike' } })
    expect(ids(championsOf(evolved))).toEqual(['a3'])
    expect(runnerUpOf(evolved).id).toBe('cd')
  })
  it('crowns a merge with no runner-up', () => {
    const room = bracket({ draw: { combatantIds: ['a2', 'cd'] }, drawOutcome: 'all_advance', merge: { fromIds: ['a2', 'cd'], fromNames: ['A2', 'CD'], toId: 'all', toName: 'ALL' } })
    expect(ids(championsOf(room))).toEqual(['all'])
    expect(runnerUpOf(room)).toBe(null)
    expect(bracketHeadline(room)).toBe('A2 and CD merged into ALL and won it all.')
  })
  it('shares the title after a draw without a merge', () => {
    const room = bracket({ draw: { combatantIds: ['a2', 'cd'] }, drawOutcome: 'no_advance' })
    expect(ids(championsOf(room))).toEqual(['a2', 'cd'])
    expect(runnerUpOf(room)).toBe(null)
    expect(finishLabel(bracketAppearance(room, 'cd'))).toBe('Co-champion')
    expect(bracketHeadline(room)).toBe('A2 and CD share the championship.')
  })
  it('has no champion before the final is decided', () => {
    expect(championsOf(bracket())).toEqual([])
    expect(championPath(bracket())).toEqual([])
    expect(championLineage(bracket()).size).toBe(0)
  })
  it('says how it ended', () => {
    expect(bracketHeadline(bracket(won))).toBe('A2 beat CD in the final.')
    expect(bracketHeadline(bracket({}, { endedReason: 'early' }))).toContain('early')
    expect(bracketHeadline(bracket(won, { phase: 'review' }))).toContain('review')
    expect(bracketHeadline(bracket({}, { phase: 'play' }))).toBe('Still being played.')
  })
})

describe('the winning path', () => {
  it('follows the champion through an evolution', () => {
    expect(ids(championPath(bracket(won)))).toEqual(['r1', 'r3'])
    expect([...championLineage(bracket(won))]).toEqual(['a'])
  })
  it('follows both sides of nested merges', () => {
    const room = bracket({ draw: { combatantIds: ['a2', 'cd'] }, drawOutcome: 'all_advance', merge: { fromIds: ['a2', 'cd'], toId: 'all', toName: 'ALL' } })
    expect(ids(championPath(room))).toEqual(['r1', 'r2', 'r3'])
    expect([...championLineage(room)].sort()).toEqual(['a', 'a2', 'c', 'cd', 'd'])
  })
})

describe('careers', () => {
  it('counts each form only as far as it went', () => {
    const room = bracket(won)
    expect(bracketAppearance(room, 'a')).toMatchObject({ wins: 1, losses: 0, stageName: 'Semifinals', isLineage: true, isChampion: false, became: { id: 'a2', merged: false } })
    expect(bracketAppearance(room, 'c')).toMatchObject({ wins: 1, isLineage: false, became: { id: 'cd', merged: true } })
    expect(finishLabel(bracketAppearance(room, 'a2'))).toBe('Champion')
    expect(finishLabel(bracketAppearance(room, 'cd'))).toBe('Runner-up')
    expect(bracketAppearance(room, 'nobody')).toBe(null)
  })
  it('titles a form that was born in the final without giving it a round', () => {
    const room = bracket({ ...won, evolution: { fromId: 'a2', toId: 'a3', toName: 'A3', ownerId: 'mike' } })
    expect(bracketAppearance(room, 'a3')).toMatchObject({ wins: 0, isChampion: true, reachedFinal: false })
    expect(bracketAppearance(room, 'a2')).toMatchObject({ wins: 1, isChampion: false, isLineage: true, reachedFinal: true })
  })
  it('adds up published brackets only', () => {
    const rooms = [bracket(won), bracket(won, { id: 'CUP2', createdAt: 20, phase: 'review' }), bracket(won, { id: 'CUP3', endedReason: 'early' }), { id: 'old', rounds: [] }]
    expect(bracketCareer(rooms, 'a2')).toMatchObject({ entered: 1, wins: 1, finals: 1, championships: 1, bestFinish: 'Champion' })
    expect(bracketCareer(rooms, 'b')).toMatchObject({ entered: 1, losses: 1, finals: 0, championships: 0, bestFinish: 'Semifinals' })
    expect(bracketCareer([], 'b')).toMatchObject({ entered: 0, bestFinish: null })
  })
  it('credits creators and lists later contributors separately', () => {
    const rooms = [bracket(won)]
    expect(playerBracketCareer(rooms, 'mike')).toMatchObject({ entered: 1, wins: 3, finals: 1, championships: 1, contributions: [] })
    expect(playerBracketCareer(rooms, 'zoe')).toMatchObject({ entered: 1, wins: 0, championships: 0, bestFinish: null, contributions: [{ kind: 'evolution', name: 'A2' }] })
    expect(playerBracketCareer(rooms, 'bot_1').entered).toBe(0)
  })
})
