import { describe, expect, it } from 'vitest'
import {
  checkExistingSeedData,
  collectSeedIds,
  escapeLike,
  formatSummary,
  parseLocalConfig,
  playStory,
} from './dev-seed.js'
import { STORY } from './seed/story.js'
import { diffStats, recalcStatsFromRooms } from '../src/adminLogic.js'
import { computeGameAutoAwards, computeSeriesAutoAwards } from '../src/awards.js'
import { computeSeriesStandings, getEphemeralBadges, isDraftComplete, roundResultFor } from '../src/gameLogic.js'
import { buildChainEvolutionStory, buildStoryFromLineageTree, getLineageStats } from '../src/lineage.js'
import { civilWars, sprungTrap, votingStatus } from '../src/matchup.js'

function makeJwt(payload) {
  const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url')
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.sig`
}

const ANON_KEY = makeJwt({ role: 'anon' })
const SERVICE_ROLE_KEY = makeJwt({ role: 'service_role' })

function createMemoryApi(existing = {}, { failAdmin = false } = {}) {
  let seq = 0
  const users = new Map()
  const arenas = new Map()
  const playlists = new Map()
  const groups = new Map()
  const groupMembers = new Map()
  const combatants = new Map()
  const rooms = new Map()
  const ballots = new Map()
  const arenaLikes = new Map()

  const applyRoundStats = (round, sign) => {
    const seen = new Set()
    for (const rc of round.combatants || []) {
      if (!rc.id || seen.has(rc.id)) continue
      seen.add(rc.id)
      const result = roundResultFor(round, rc.id)
      if (!result) continue
      const row = combatants.get(rc.id)
      if (!row) continue
      if (result === 'win') row.wins += sign
      else if (result === 'loss') row.losses += sign
      else if (result === 'draw') row.draws += sign
      for (const reactions of Object.values(round.playerReactions || {})) {
        const emoji = reactions[rc.id]
        if (emoji === 'heart') row.reactions_heart += sign
        else if (emoji === 'angry') row.reactions_angry += sign
        else if (emoji === 'cry') row.reactions_cry += sign
      }
    }
  }

  const publishIfComplete = (room) => {
    const size = room.settings?.rosterSize ?? 8
    const totalResolved = (room.rounds || []).filter(r => r.winner || r.draw || r.merge).length
    const complete = room.phase === 'ended' || (room.phase === 'battle' && totalResolved >= size)
    if (!complete) return
    for (const list of Object.values(room.combatants || {})) {
      if (list.length !== size) continue
      for (const c of list) {
        const row = combatants.get(c.id)
        if (row) row.status = 'published'
      }
    }
    for (const rd of room.rounds || []) {
      if (rd.evolution?.toId && combatants.has(rd.evolution.toId)) combatants.get(rd.evolution.toId).status = 'published'
      if (rd.merge?.toId && combatants.has(rd.merge.toId)) combatants.get(rd.merge.toId).status = 'published'
      if (rd.arena?.id && arenas.has(rd.arena.id)) arenas.get(rd.arena.id).status = 'published'
    }
    if (room.settings?.arenaMode === 'playlist') {
      const playlist = playlists.get(room.settings.arenaConfig?.playlistId)
      if (playlist && playlist.status === 'stashed' && playlist.owner_id === room.host) {
        playlist.status = 'published'
      }
    }
  }

  const mergeUnique = (a, b) => [...new Set([...a, ...(b || [])])]

  return {
    state: { users, arenas, playlists, groups, groupMembers, combatants, rooms, ballots, arenaLikes },
    async findExisting(ids) {
      const lowerUsers = new Set([...users.values()].map(u => u.username?.toLowerCase()).filter(Boolean))
      const lowerPlaylists = new Set([...playlists.values()].map(p => p.name?.toLowerCase()).filter(Boolean))
      return {
        usernames: mergeUnique((ids.usernames || []).filter(u => lowerUsers.has(u.toLowerCase())), existing.usernames),
        roomCodes: mergeUnique((ids.roomCodes || []).filter(id => rooms.has(id)), existing.roomCodes),
        arenaIds: mergeUnique((ids.arenaIds || []).filter(id => arenas.has(id)), existing.arenaIds),
        playlistNames: mergeUnique((ids.playlistNames || []).filter(n => lowerPlaylists.has(n.toLowerCase())), existing.playlistNames),
        groupIds: mergeUnique((ids.groupIds || []).filter(id => groups.has(id)), existing.groupIds),
        combatantIds: mergeUnique((ids.combatantIds || []).filter(id => combatants.has(id)), existing.combatantIds),
      }
    },
    async createSession(player) {
      const id = `u-${++seq}`
      const actor = { id, name: player.name, username: player.username || null, isGuest: Boolean(player.isGuest), isSuperHost: false }
      users.set(id, actor)
      return actor
    },
    async verifyAdmin() {
      if (failAdmin) throw new Error('Could not verify ADMIN_PIN with local verify-admin-pin function.')
      return 'mock-admin-token'
    },
    async grantSuperHost(userId, adminToken) {
      if (adminToken !== 'mock-admin-token') throw new Error('Invalid admin token')
      users.get(userId).isSuperHost = true
    },
    async createArena(actorId, arena) {
      arenas.set(arena.id, { ...arena, owner_id: actorId, status: 'stashed', pools: [] })
    },
    async createPlaylist(actorId, playlist) {
      const id = `pl-${++seq}`
      playlists.set(id, { ...playlist, id, owner_id: actorId, status: 'stashed' })
      return id
    },
    async createGroup(actorId, group) {
      groups.set(group.id, { ...group, owner_id: actorId })
      groupMembers.set(group.id, [])
    },
    async setGroupCombatants(_actorId, groupId, combatantIds) {
      groupMembers.set(groupId, [...new Set(combatantIds)])
    },
    async saveWorkshopCombatant(actorId, fighter) {
      combatants.set(fighter.id, {
        id: fighter.id, name: fighter.name, bio: fighter.bio || '',
        owner_id: actorId, source: 'created', status: 'stashed', tags: [...(fighter.tags || [])],
        lineage: null, mvp_record: [], wins: 0, losses: 0, draws: 0, reactions_heart: 0, reactions_angry: 0, reactions_cry: 0,
      })
      for (const gid of fighter.groupIds || []) {
        const list = groupMembers.get(gid) || []
        if (!list.includes(fighter.id)) list.push(fighter.id)
        groupMembers.set(gid, list)
      }
    },
    async upsertDraftCombatant(actorId, fighter) {
      if (combatants.has(fighter.id)) return
      combatants.set(fighter.id, {
        id: fighter.id, name: fighter.name, bio: fighter.bio || '',
        owner_id: actorId, owner_name: fighter.ownerName, source: 'game', status: 'stashed', tags: [],
        lineage: null, mvp_record: [], wins: 0, losses: 0, draws: 0, reactions_heart: 0, reactions_angry: 0, reactions_cry: 0,
      })
    },
    async saveRoom(_actorId, room) {
      const prev = rooms.get(room.id)
      const nextRev = prev ? prev._revision + 1 : 0
      const saved = structuredClone({ ...room, _revision: nextRev })
      // Mirror trigger stats on newly resolved rounds.
      if (prev && saved.rounds.length === prev.rounds.length) {
        const idx = saved.currentRound - 1
        const oldRd = prev.rounds[idx]
        const newRd = saved.rounds[idx]
        const wasResolved = Boolean(oldRd?.winner || oldRd?.draw || oldRd?.merge)
        const isResolved = Boolean(newRd?.winner || newRd?.draw || newRd?.merge)
        if (!wasResolved && isResolved) applyRoundStats(newRd, 1)
      }
      rooms.set(room.id, saved)
      publishIfComplete(saved)
      return structuredClone(saved)
    },
    async saveRoomVariant(_actorId, room, variant) {
      combatants.set(variant.id, {
        id: variant.id, name: variant.name, bio: variant.bio || '',
        owner_id: variant.ownerId, owner_name: variant.ownerName, source: 'game', status: 'stashed', tags: [],
        lineage: structuredClone(variant.lineage), mvp_record: [],
        wins: 0, losses: 0, draws: 0, reactions_heart: 0, reactions_angry: 0, reactions_cry: 0,
      })
      const parentIds = [variant.lineage.parentId, ...(variant.lineage.coParentIds || [])]
      for (const [_gid, members] of groupMembers.entries()) {
        if (parentIds.some(pid => members.includes(pid)) && !members.includes(variant.id)) {
          members.push(variant.id)
        }
      }
      return this.saveRoom(_actorId, room)
    },
    async getCombatant(id) {
      return structuredClone(combatants.get(id) ?? null)
    },
    async pickRound(actorId, roomId, roundId, fighterId) {
      const room = structuredClone(rooms.get(roomId))
      const rd = room.rounds.find(r => r.id === roundId)
      rd.picks = { ...(rd.picks || {}), [actorId]: fighterId }
      room._revision += 1
      rooms.set(roomId, room)
      return structuredClone(room)
    },
    async openRoomBallot(_actorId, room, kind, pool) {
      const awardId = `aw-${++seq}`
      const voterCount = room.players.filter(p => !p.isBot).length
      ballots.set(awardId, { roomId: room.id, kind, pool, voterCount, votes: [], resolved: false })
      const saved = structuredClone({ ...room, _revision: room._revision + 1, mvpVote: { awardId, pool } })
      rooms.set(room.id, saved)
      return structuredClone(saved)
    },
    async submitBallot(actorId, awardId, _phase, nomineeId) {
      const ballot = ballots.get(awardId)
      ballot.votes.push({ actorId, nomineeId })
      if (ballot.kind === 'mvp' && ballot.votes.length >= ballot.voterCount && !ballot.resolved) {
        const counts = {}
        for (const v of ballot.votes) counts[v.nomineeId] = (counts[v.nomineeId] || 0) + 1
        const max = Math.max(...Object.values(counts))
        const winners = Object.keys(counts).filter(id => counts[id] === max)
        const voteShare = Math.round((max / ballot.votes.length) * 100)
        for (const id of winners) {
          const row = combatants.get(id)
          if (row) row.mvp_record.push({ gameCode: ballot.roomId, voteShare, coMvp: winners.length > 1 })
        }
        ballot.resolved = true
      }
      return { ok: true }
    },
    async continueSeries(_actorId, previousRoom, newRoom) {
      const prev = structuredClone(rooms.get(previousRoom.id))
      prev.phase = 'ended'
      prev.nextRoomId = newRoom.id
      prev.seriesId = prev.seriesId || prev.id
      prev.seriesIndex = prev.seriesIndex || 1
      prev.seriesOwnerId = prev.seriesOwnerId || prev.host
      prev._revision += 1
      rooms.set(prev.id, prev)
      const created = structuredClone({ ...newRoom, _revision: 0 })
      rooms.set(created.id, created)
      return structuredClone(created)
    },
    async setArenaPools(_actorId, arenaId, pools) {
      if (arenas.get(arenaId)?.status !== 'published') throw new Error('Arena must be published')
      arenas.get(arenaId).pools = [...pools]
    },
    async setCombatantTags(_actorId, combatantId, tags) {
      if (combatants.get(combatantId)?.status !== 'published') throw new Error('Combatant must be published')
      combatants.get(combatantId).tags = [...tags]
    },
    async inductHoF(_actorId, combatantId, note) {
      const row = combatants.get(combatantId)
      if (row?.status !== 'published') throw new Error('Combatant must be published')
      row.hall_of_fame = true
      row.induction_note = note
    },
    async likeArena(actorId, arenaId) {
      arenaLikes.set(`${actorId}:${arenaId}`, true)
    },
  }
}

describe('escapeLike', () => {
  it('escapes backslashes, percent signs, and underscores', () => {
    expect(escapeLike('100%_a\\b')).toBe('100\\%\\_a\\\\b')
    expect(escapeLike('maya')).toBe('maya')
  })
})

describe('parseLocalConfig', () => {
  const adminEnv = 'ADMIN_PIN=98765\nADMIN_SIGNING_SECRET=abc\n'

  it('accepts loopback http/https URLs with an anon JWT', () => {
    for (const url of [
      'http://127.0.0.1:54321',
      'https://127.0.0.1:54321',
      'http://localhost:54321',
      'http://[::1]:54321',
    ]) {
      const cfg = parseLocalConfig(`VITE_SUPABASE_URL=${url}\nVITE_SUPABASE_ANON_KEY=${ANON_KEY}\n`, adminEnv)
      expect(cfg.url).toBe(url)
      expect(cfg.anonKey).toBe(ANON_KEY)
      expect(cfg.adminPin).toBe('98765')
    }
  })

  it('refuses hosted, spoofed, non-http, blank, or invalid URLs and never leaks ADMIN_PIN', () => {
    for (const url of [
      'https://example.supabase.co',
      'http://localhost@evil.com',
      'ftp://localhost:54321',
      '',
      'not-a-url',
    ]) {
      let message = ''
      try {
        parseLocalConfig(`VITE_SUPABASE_URL=${url}\nVITE_SUPABASE_ANON_KEY=${ANON_KEY}\n`, adminEnv)
      } catch (e) {
        message = e.message
      }
      expect(message.length, `expected rejection for ${url}`).toBeGreaterThan(0)
      expect(message).not.toContain('98765')
    }
    expect(() => parseLocalConfig('VITE_SUPABASE_URL=http://127.0.0.1:54321\n', adminEnv)).toThrow(/VITE_SUPABASE_ANON_KEY/)
    expect(() => parseLocalConfig(`VITE_SUPABASE_URL=http://127.0.0.1:54321\nVITE_SUPABASE_ANON_KEY=${SERVICE_ROLE_KEY}\n`, adminEnv)).toThrow(/public anon key/)
    expect(() => parseLocalConfig('VITE_SUPABASE_URL=http://127.0.0.1:54321\nVITE_SUPABASE_ANON_KEY=not-a-jwt\n', adminEnv)).toThrow(/public anon key/)
    expect(() => parseLocalConfig(`VITE_SUPABASE_URL=http://127.0.0.1:54321\nVITE_SUPABASE_ANON_KEY=${ANON_KEY}\n`, '')).toThrow(/ADMIN_PIN/)
  })
})

describe('checkExistingSeedData and summary', () => {
  it.each([
    [{ usernames: ['maya'] }, /players: maya/],
    [{ roomCodes: ['SER1'] }, /rooms: SER1/],
    [{ arenaIds: ['seed-arena-dmv'] }, /arenas: seed-arena-dmv/],
    [{ playlistNames: ['The Civic Circuit'] }, /playlists: The Civic Circuit/],
    [{ groupIds: ['seed-group-municipal'] }, /groups: seed-group-municipal/],
    [{ combatantIds: ['seed-c-goose'] }, /combatants: 1/],
  ])('refuses without writing when %j already exists', async (existing, expected) => {
    const api = createMemoryApi(existing)
    await expect(checkExistingSeedData(STORY, api)).rejects.toThrow(expected)
    await expect(checkExistingSeedData(STORY, api)).rejects.toThrow(/npm run supabase:reset/)
    expect(api.state.users.size).toBe(0)
    expect(api.state.rooms.size).toBe(0)
  })

  it('prints usernames, shared test PIN, and room codes without any admin secret', () => {
    const text = formatSummary(STORY)
    expect(text).toContain('maya (Super Host)')
    expect(text).toContain('devon')
    expect(text).toContain('priya')
    expect(text).toContain(STORY.testPin)
    for (const code of ['SER1', 'SER2', 'LIVE', 'OPEN', 'DRFT']) expect(text).toContain(code)
    expect(text).toContain('3 published arenas in "The Civic Circuit", 1 stashed arena')
    expect(text).toContain('1 published group, 1 stashed group')
    expect(text).toContain('3 stashed Workshop combatants')
    expect(text).not.toContain('ADMIN_PIN')
  })

  it('collects fixed 4-char uppercase room codes and playlist name', () => {
    const ids = collectSeedIds(STORY)
    expect(ids.roomCodes).toEqual(['SER1', 'SER2', 'LIVE', 'OPEN', 'DRFT'])
    for (const code of ids.roomCodes) expect(code).toMatch(/^[A-Z0-9]{4}$/)
    expect(ids.playlistNames).toEqual(['The Civic Circuit'])
  })
})

describe('playStory (in-memory, no database)', () => {
  it('verifies admin access before creating any session or user row', async () => {
    const api = createMemoryApi({}, { failAdmin: true })
    await expect(playStory(STORY, api)).rejects.toThrow(/verify-admin-pin/)
    expect(api.state.users.size).toBe(0)
    expect(api.state.rooms.size).toBe(0)
    expect(api.state.arenas.size).toBe(0)
  })

  it('plays the full scripted story cleanly through game logic', async () => {
    const api = createMemoryApi()
    let tick = 1700000000000
    const { actors, playlistId, rooms } = await playStory(STORY, api, { now: () => (tick += 1000) })
    const allRooms = [...api.state.rooms.values()]
    const allCombatants = [...api.state.combatants.values()]

    // 3 registered users (1 Super Host) + 1 guest.
    const users = [...api.state.users.values()]
    expect(users.filter(u => !u.isGuest)).toHaveLength(3)
    expect(users.filter(u => u.isSuperHost)).toHaveLength(1)
    expect(users.filter(u => u.isGuest)).toHaveLength(1)
    expect(actors.maya.isSuperHost).toBe(true)

    // No devMode rooms.
    expect(allRooms).toHaveLength(5)
    expect(allRooms.every(r => !r.devMode)).toBe(true)

    // Series chain: SER1 -> SER2.
    const ser1 = api.state.rooms.get('SER1')
    const ser2 = api.state.rooms.get('SER2')
    expect(ser1.phase).toBe('ended')
    expect(ser1.nextRoomId).toBe('SER2')
    expect(ser2.phase).toBe('ended')
    expect(ser2.prevRoomId).toBe('SER1')
    expect(ser2.prevWinners[actors.maya.id].map(w => w.id)).toContain('seed-evo-reginald')
    expect(ser2.prevWinners[actors.devon.id].map(w => w.id)).toContain('seed-c-goose')

    // Gen 0 -> Gen 1 evolution -> Gen 2 merge lineage.
    const chainStory = buildChainEvolutionStory([ser1, ser2], 'seed-c-reginald')
    expect(chainStory.map(n => [n.generation, n.combatantId])).toEqual([
      [0, 'seed-c-reginald'],
      [1, 'seed-evo-reginald'],
      [2, 'seed-merge-baron-lasagna'],
    ])
    const tree = ['seed-c-reginald', 'seed-evo-reginald', 'seed-merge-baron-lasagna'].map(id => api.state.combatants.get(id))
    expect(buildStoryFromLineageTree(tree)).toHaveLength(3)
    expect(getLineageStats('seed-c-reginald', allCombatants).forms).toBe(4) // root + evo + merge + co-parent lasagna

    // Group membership inheritance and stashed group link.
    const municipalMembers = api.state.groupMembers.get('seed-group-municipal')
    expect(municipalMembers).toContain('seed-evo-reginald')
    expect(municipalMembers).toContain('seed-merge-baron-lasagna')
    expect(api.state.groupMembers.get('seed-group-stash-appliances')).toContain('seed-stash-fax')

    // Civil War in SER1 Round 1.
    const groupMap = {}
    const municipal = api.state.groups.get('seed-group-municipal')
    for (const cid of municipalMembers) {
      (groupMap[cid] ||= []).push({ id: municipal.id, name: municipal.name })
    }
    expect(civilWars(ser1.rounds[0].combatants, groupMap)).toEqual(['Municipal Hazards'])

    // Partial draw in SER1 Round 2.
    expect(roundResultFor(ser1.rounds[1], 'seed-c-chair')).toBe('draw')
    expect(roundResultFor(ser1.rounds[1], 'seed-c-tupperware')).toBe('draw')
    expect(roundResultFor(ser1.rounds[1], 'seed-c-mittens')).toBe('loss')

    // MVP ballot opened and resolved on SER1 with 3 votes (2–1 for Goose).
    expect(ser1.mvpVote.pool).toBe('winners')
    expect(api.state.ballots.get(ser1.mvpVote.awardId).votes).toHaveLength(3)
    expect(api.state.combatants.get('seed-c-goose').mvp_record).toEqual([
      { gameCode: 'SER1', voteShare: 67, coMvp: false },
    ])

    // Trap springs in SER2 Round 2 and ends the Goose's undefeated streak.
    expect(sprungTrap(ser2.rounds[1], ser2.players)?.targetCombatant).toBe('A Goose With A Clipboard')
    const breadcrumbs = ser2.combatants[actors.priya.id].find(c => c.id === 'seed-c-breadcrumbs')
    expect(breadcrumbs.trapTriggered).toBe(true)
    expect(getEphemeralBadges(breadcrumbs)).toEqual([{ type: 'trapper' }])
    expect(api.state.combatants.get('seed-c-goose').wins).toBe(1)
    expect(api.state.combatants.get('seed-c-goose').losses).toBe(1)
    expect(api.state.combatants.get('seed-c-goose').hall_of_fame).toBe(true)
    expect(api.state.combatants.get('seed-c-goose').induction_note).toContain('won MVP')

    // Live game: Round 1 won by guest theo, Round 2 mid-round with 2 of 4 votes in, ferry arena snapshot.
    expect(rooms.live.phase).toBe('voting')
    expect(rooms.live.currentRound).toBe(2)
    expect(rooms.live.rounds[0].winner.id).toBe('seed-live-t1')
    expect(rooms.live.rounds[0].winner.ownerId).toBe(actors.theo.id)
    expect(rooms.live.rounds[0].arena.id).toBe('seed-arena-ferry')
    expect(rooms.live.rounds[1].arena.id).toBe('seed-arena-ferry')
    const liveStatus = votingStatus(rooms.live.rounds[1], rooms.live.players)
    expect(liveStatus.picked).toBe(2)
    expect(liveStatus.total).toBe(4)

    // Open public lobby contains guest theo.
    expect(rooms.open.phase).toBe('lobby')
    expect(rooms.open.settings.isPublic).toBe(true)
    expect(rooms.open.players.some(p => p.id === actors.theo.id && p.isGuest)).toBe(true)

    // Draft locked for maya and devon, waiting specifically on priya.
    expect(rooms.draft.phase).toBe('draft')
    expect(isDraftComplete(rooms.draft.players, rooms.draft.combatants, 3)).toBe(false)
    expect(Object.keys(rooms.draft.combatants).sort()).toEqual([actors.devon.id, actors.maya.id].sort())
    expect(rooms.draft.combatants[actors.priya.id]).toBeUndefined()

    // Workshop & Archive.
    const publishedArenas = [...api.state.arenas.values()].filter(a => a.status === 'published')
    expect(publishedArenas).toHaveLength(3)
    expect(api.state.arenas.get('seed-arena-stash-laundromat').status).toBe('stashed')
    expect(api.state.playlists.get(playlistId).status).toBe('published')
    expect(allCombatants.filter(c => c.source === 'created' && c.status === 'stashed')).toHaveLength(3)

    // Zero stats discrepancies across all rooms and combatants.
    expect(diffStats(recalcStatsFromRooms(allRooms), allCombatants)).toEqual([])

    // Auto awards compute cleanly and match standings.
    const ser1Awards = computeGameAutoAwards(ser1)
    const seriesAwards = computeSeriesAutoAwards([ser1, ser2], 'SER1')
    expect(ser1Awards.find(a => a.type === 'most_reactions')?.recipient_id).toBe('seed-c-goose')
    expect(seriesAwards.find(a => a.type === 'most_evolutions')?.recipient_id).toBe(actors.maya.id)
    expect(computeSeriesStandings([ser1, ser2])[0].wins).toBe(seriesAwards.find(a => a.type === 'most_wins').value)

    // Post-seed rerun check detects all six categories.
    await expect(checkExistingSeedData(STORY, api)).rejects.toThrow(
      /players:.*rooms:.*arenas:.*playlists: The Civic Circuit.*groups:.*combatants:/,
    )
  })
})
