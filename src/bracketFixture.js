// A published four-entry bracket, shared by unit tests.
export const fighter = (id, ownerId = 'mike') => ({ id, name: id.toUpperCase(), bio: '', ownerId })
const known = (id, fromRoundId) => ({ state: 'known', combatantId: id, fromRoundId })

// Four entries: A beat B and evolved into A2. C and D merged into CD. A2 beat CD.
export function bracket(final = {}, extra = {}) {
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
