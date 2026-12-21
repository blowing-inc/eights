import { randomUUID } from 'node:crypto'
import { expect } from '@playwright/test'
import { defaultBracketSettings } from '../src/bracketRules.js'
import { api, button, ok } from './live-fixtures.js'

// Drives one bracket through the same calls as the app, so a story can start at the
// moment it is about. `as` is a page from the table fixture, or null for an outsider.
export function bracketTable(table, code) {
  const signed = (request, page) => page ? request.setHeader('x-eights-session', table.actor(page).token) : request
  const view = page => ok(signed(api.rpc('eights_bracket_view', { p_room_id: code }), page))
  const row = async () => (await ok(api.from('rooms').select('data').eq('id', code).single())).data

  async function send(page, action, payload = {}, { revision, requestId = randomUUID() } = {}) {
    const current = revision ?? (await view(page))._revision
    return signed(api.rpc('eights_bracket_act', {
      p_room_id: code, p_action: action, p_payload: payload, p_request_id: requestId, p_expected_revision: current,
    }), page)
  }
  const act = async (...args) => ok(await send(...args))
  async function refused(...args) {
    const { error } = await send(...args)
    expect(error, args[1] + ' should be refused').toBeTruthy()
    return error.details
  }

  async function create(seats, settings = {}) {
    const players = seats.map((page, i) => {
      const { id, name, isGuest } = table.actor(page)
      return { id, name, isGuest, color: ['#73509c', '#2f6f4f', '#8a4b2a'][i % 3] }
    })
    const data = {
      id: code, code, mode: 'brackets', host: players[0].id, players, phase: 'lobby', combatants: {}, rounds: [], currentRound: 0,
      spectators: [], settings: { ...defaultBracketSettings, ...settings }, createdAt: Date.now(),
    }
    await ok(signed(api.rpc('eights_save_room_authorized', { p_id: code, p_data: data, p_expected_revision: null }), seats[0]))
  }

  // Everyone submits what they were dealt. Names say whose turn it was, for reading failures.
  async function fill(seats, name = (kind, i) => (kind === 'arena' ? 'Place ' : 'Fighter ') + code + i) {
    const made = []
    for (const page of seats) {
      for (const slot of (await view(page)).draft.mine.filter(s => ['open', 'vetoed'].includes(s.status))) {
        const work = { name: name(slot.kind, made.length), bio: 'Bio of ' + name(slot.kind, made.length), houseRules: '', sourceId: null }
        await act(page, 'submit_slot', { slotId: slot.slotId, work })
        made.push({ ...work, kind: slot.kind, page })
      }
    }
    return made
  }

  async function toPlay(host, seats) {
    await act(host, 'start_draft')
    const made = await fill(seats)
    await act(host, 'approve_all')
    await act(host, 'begin_opening')
    await act(host, 'skip_opening')
    return made
  }

  const next = v => v.rounds.filter(r => !(r.winner || r.draw || r.merge) || r.status === 'affected').sort((a, b) => a.number - b.number)[0]
  async function startNext(host) {
    const round = next(await view(host))
    return (await act(host, 'start_round', { roundId: round.id })).rounds.find(r => r.id === round.id)
  }
  async function playNext(host, decide = round => ({ winnerId: round.combatants[0].id })) {
    const round = await startNext(host)
    return (await act(host, 'resolve', { roundId: round.id, ...decide(round) })).rounds.find(r => r.id === round.id)
  }

  // Play every round that is left. Returns who was meant to win each one.
  async function playOut(host) {
    const results = []
    while ((await view(host)).phase === 'play') {
      const { id, combatants: [winner, loser], arena } = await playNext(host)
      results.push({ id, winner: winner.id, loser: loser.id, arena: arena.id })
    }
    return results
  }

  // The published record against what the story did, not against the app's own totals.
  // `results` holds { id, winner, loser, arena } or { id, merged: [ids], arena } per round.
  // `made` holds { name, page }, with the page whose account should own that combatant.
  async function expectPublished(results, made, champion) {
    const published = await view(null)
    expect(published).toMatchObject({ phase: 'ended', endedReason: 'published' })
    expect(published.championship.champions.map(c => c.id)).toEqual([champion])
    expect(results).toHaveLength(published.rounds.length)
    const totals = new Map()
    const add = (id, key) => totals.set(id, { wins: 0, losses: 0, draws: 0, ...totals.get(id), [key]: (totals.get(id)?.[key] || 0) + 1 })
    for (const { id, winner, loser, merged, arena } of results) {
      const round = published.rounds.find(r => r.id === id)
      expect(round.arena.id).toBe(arena)
      expect(round.combatants.map(c => c.id).sort()).toEqual((merged || [winner, loser]).toSorted())
      if (merged) merged.forEach(parent => add(parent, 'wins')) // Both parents get the round.
      else {
        expect(round.winner.id).toBe(winner)
        add(winner, 'wins')
        add(loser, 'losses')
      }
    }
    for (const [id, record] of totals) expect(await career(id), id).toMatchObject({ ...record, status: 'published' })
    for (const { name, page } of made) {
      const rows = await ok(api.from('combatants').select('owner_id,status').eq('name', name))
      expect(rows, name).toEqual([{ owner_id: table.actor(page).id, status: 'published' }])
    }
  }

  async function enter(page, spectate) {
    await page.goto('/?' + (spectate ? 'spectate' : 'join') + '=' + code)
    const { name, isGuest } = table.actor(page)
    if (isGuest) await page.getByPlaceholder('Enter your name').fill(name)
    await button(page, 'Join room').click()
    if (spectate) await button(page, /Watch as spectator/).click()
  }
  return { view, row, send, act, refused, create, fill, toPlay, startNext, playNext, playOut, expectPublished, enter }
}

export const career = async id => (await ok(api.from('combatants').select('wins,losses,draws,status').eq('id', id).maybeSingle()))
