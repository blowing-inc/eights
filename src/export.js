// File download helpers used by AdminScreen and HistoryRoomDetail.
import { AWARD_TYPE_LABELS } from './awards.js'
import { stagesOf } from './brackets/bracketLayout.js'
import { bracketHeadline, isBracket } from './bracketStory.js'
import { tallyReactions } from './gameLogic.js'
import { buildChainEvolutionStory } from './lineage.js'
import { roundOutcome } from './narrative.js'

export function downloadFile(filename, content, mimeType = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mimeType })
  const url  = URL.createObjectURL(blob)
  const a    = document.createElement('a')
  a.href = url; a.download = filename
  document.body.appendChild(a); a.click()
  document.body.removeChild(a); URL.revokeObjectURL(url)
}

/** A bracket as the whole table may read it, without anything the server added for one viewer. */
export function publicRecord(view) {
  const isPrivate = key => ['you', 'draft', 'repair', 'actingHost'].includes(key)
  return Object.fromEntries(Object.entries(view).filter(([key]) => !isPrivate(key)))
}

const isDecided = round => Boolean(round.winner || round.draw || round.merge)

/** A record as its owner reads it. Draws appear only when there are some. */
const tally = c => `${c.wins || 0}W ${c.losses || 0}L${c.draws ? ` ${c.draws}D` : ''}`

/** The event that made a form: who it beat, or who merged into it. */
function origin(bornFrom, place) {
  const cause = bornFrom.type === 'merge' ? `${(bornFrom.parentNames || []).join(' and ')} merged` : `Beat ${bornFrom.opponentName || 'opponent'}`
  return `⚡ ${cause} in ${place} R${bornFrom.roundNumber} →`
}

// ─── Combatant export ─────────────────────────────────────────────────────────

/**
 * Formats a combatant's full history as plain text.
 * lineageTree   — raw array from getLineageTree for the heritage chain (rootId → all descendants)
 * ownChainTree  — raw array from getLineageTree(c.id) when the combatant is itself a standalone root
 *                 (only non-empty when c is both a variant in one chain AND a root in another)
 */
export function formatCombatantHistory(combatant, lineageTree = [], ownChainTree = []) {
  const lines = []

  lines.push(`EIGHTS — COMBATANT HISTORY`)
  lines.push(`${combatant.name}  ·  by ${combatant.owner_name || '?'}`)
  lines.push('')

  // ── Heritage chain (where this combatant sits within its ancestral tree) ──
  const heritageNodes = [...lineageTree].sort((a, b) =>
    (a.lineage?.generation ?? 0) - (b.lineage?.generation ?? 0)
  )
  if (heritageNodes.length > 1) {
    lines.push('=== HERITAGE CHAIN ===')
    heritageNodes.forEach(node => {
      const gen = node.lineage?.generation ?? 0
      const bf  = node.lineage?.bornFrom
      if (bf) {
        lines.push('  ' + origin(bf, bf.gameCode))
      }
      const marker = node.id === combatant.id ? ' ◀ this form' : ''
      lines.push(`  Gen ${gen}: ${node.name}${marker}`)
      if (node.bio) lines.push(`    "${node.bio}"`)
    })
    lines.push('')
  } else if (combatant.bio) {
    lines.push(`"${combatant.bio}"`)
    lines.push('')
  }

  // ── Own chain (variants this combatant spawned as a standalone root) ──
  const ownNodes = [...ownChainTree].sort((a, b) =>
    (a.lineage?.generation ?? 0) - (b.lineage?.generation ?? 0)
  )
  if (ownNodes.length > 1) {
    lines.push('=== STANDALONE EVOLUTION ===')
    ownNodes.forEach(node => {
      const gen = node.lineage?.generation ?? 0
      const bf  = node.lineage?.bornFrom
      if (bf) {
        lines.push('  ' + origin(bf, bf.gameCode))
      }
      const marker = node.id === combatant.id ? ' ◀ this form' : ''
      lines.push(`  Gen ${gen}: ${node.name}${marker}`)
      if (node.bio) lines.push(`    "${node.bio}"`)
    })
    lines.push('')
  }

  const total = (combatant.wins || 0) + (combatant.losses || 0) + (combatant.draws || 0)
  lines.push('=== RECORD ===')
  lines.push(`  ${tally(combatant)}  ·  ${total} round${total !== 1 ? 's' : ''}`)

  const heart = combatant.reactions_heart || 0
  const angry = combatant.reactions_angry || 0
  const cry   = combatant.reactions_cry   || 0
  if (heart + angry + cry > 0) {
    lines.push(`  Reactions: ❤️ ${heart}  😡 ${angry}  😂 ${cry}`)
  }

  return lines.join('\n')
}

// ─── Single-game export ───────────────────────────────────────────────────────

export function formatRoomAsText(room) {
  if (isBracket(room)) return formatBracketAsText(room)
  const players         = (room.players || []).filter(p => !p.isBot)
  const allRounds       = room.rounds || []
  const completedRounds = allRounds.filter(isDecided)
  const date = new Date(room.createdAt).toLocaleDateString(undefined, {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
  })
  const lines = []

  // Header
  const seriesPart = room.seriesId
    ? ` · Game ${room.seriesIndex || 1} of series ${room.seriesId}`
    : ''
  lines.push(`EIGHTS — ROOM ${room.code}${seriesPart}`)
  lines.push(`Date:    ${date}`)
  lines.push(`Players: ${players.map(p => p.name).join(', ')}`)

  const s = room.settings || {}
  const settingParts = [
    `${s.rosterSize ?? 8} combatants`,
    s.biosRequired        ? 'bios required'        : null,
    s.anonymousCombatants ? 'anonymous combatants' : null,
    s.blindVoting         ? 'blind voting'          : null,
    s.allowSpectators     ? 'spectators allowed'    : null,
  ].filter(Boolean)
  lines.push(`Settings: ${settingParts.join(', ')}`)
  if (room.prevRoomId) lines.push(`Follows:  room ${room.prevRoomId}`)
  if (room.nextRoomId) lines.push(`Continued as: room ${room.nextRoomId}`)
  if (room.devMode)    lines.push('(Dev mode)')
  lines.push('')

  // Results summary
  if (completedRounds.length > 0) {
    lines.push('=== RESULTS ===')
    completedRounds.forEach(r => {
      if (!r.winner) { lines.push(`  Round ${r.number}: ${roundOutcome(r).title}`); return }
      const ownerName = players.find(p => p.id === r.winner.ownerId)?.name || r.winner.ownerName || '?'
      const evoPart   = r.evolution ? ` → evolved to ${r.evolution.toName}` : ''
      lines.push(`  Round ${r.number}: ${r.winner.name} (by ${ownerName})${evoPart}`)
    })
    lines.push('')
  }

  // Per-round detail
  allRounds.forEach(r => {
    lines.push(`=== ROUND ${r.number} ===`)
    ;(r.combatants || []).forEach(c => {
      const ownerName = players.find(p => p.id === c.ownerId)?.name || c.ownerName || '?'
      lines.push(`  ${c.name} (by ${ownerName})`)
      if (c.bio) lines.push(`    "${c.bio}"`)
    })
    lines.push('')
    if (r.winner) lines.push(`  Winner: ${r.winner.name}`)
    else {
      const { title, story, quotes } = roundOutcome(r, true)
      lines.push('  ' + title + (story ? '. ' + story : ''))
      quotes.forEach(quote => lines.push(`    "${quote}"`))
    }
    lines.push('')

    const picks     = r.picks || {}
    const voteLines = Object.entries(picks).map(([pid, cid]) => {
      const pname = players.find(p => p.id === pid)?.name || '?'
      const cname = (r.combatants || []).find(c => c.id === cid)?.name || '?'
      return `    ${pname} → ${cname}`
    })
    if (voteLines.length) {
      lines.push('  Votes:')
      voteLines.forEach(v => lines.push(v))
      lines.push('')
    }

    const pr = r.playerReactions || {}
    const reactionLines = (r.combatants || []).flatMap(c => {
      const heart = Object.values(pr).filter(m => m[c.id] === 'heart').length
      const angry = Object.values(pr).filter(m => m[c.id] === 'angry').length
      const cry   = Object.values(pr).filter(m => m[c.id] === 'cry').length
      return heart + angry + cry > 0
        ? [`    ${c.name}: ❤️ ${heart}  😡 ${angry}  😂 ${cry}`]
        : []
    })
    if (reactionLines.length) {
      lines.push('  Reactions:')
      reactionLines.forEach(l => lines.push(l))
      lines.push('')
    }

    if (r.evolution) {
      const ev        = r.evolution
      const opponents = (r.combatants || []).filter(c => c.id !== ev.fromId).map(c => c.name)
      const fightDesc = opponents.length ? `after the fight with ${opponents.join(' and ')}` : 'after this fight'
      lines.push('  ⚡ Evolution:')
      lines.push(`    ${ev.fromName} evolved to ${ev.toName} ${fightDesc}.`)
      if (ev.toBio) lines.push(`    "${ev.toBio}"`)
      lines.push('')
    }

    const chat = r.chat || []
    if (chat.length) {
      lines.push('  Chat:')
      chat.forEach(m => lines.push(`    ${m.playerName}: ${m.text}`))
      lines.push('')
    }

    lines.push('')
  })

  // Combatant roster
  const allCombatants = Object.values(room.combatants || {}).flat().filter(c => !c.isBot)
  if (allCombatants.length) {
    lines.push('=== COMBATANT ROSTER ===')
    const evolvedTo = {}
    allRounds.forEach(r => { if (r.evolution) evolvedTo[r.evolution.fromId] = r.evolution })

    allCombatants.sort((a, b) => b.wins - a.wins).forEach(c => {
      const owner = players.find(p => p.id === c.ownerId)
      const gen   = c.lineage?.generation ? ` [gen ${c.lineage.generation}]` : ''
      lines.push(`  ${c.name}${gen} — ${tally(c)} (by ${owner?.name || c.ownerName || '?'})`)
      if (c.bio) lines.push(`    "${c.bio}"`)
      if (c.trapTarget) {
        const triggered = c.trapTriggered ? ' (triggered)' : ' (not triggered)'
        lines.push(`    🪤 Trap set against: ${c.trapTarget.targetName}${triggered}`)
      }
      const evo = evolvedTo[c.id]
      if (evo) {
        const evoRound   = allRounds.find(r => r.evolution?.fromId === c.id)
        const opponents  = (evoRound?.combatants || []).filter(x => x.id !== c.id).map(x => x.name)
        const fightPart  = opponents.length ? ` after beating ${opponents.join(' and ')}` : ''
        lines.push(`    ⚡ Evolved to: ${evo.toName}${fightPart} (round ${evoRound?.number ?? '?'})`)
        if (evo.toBio) lines.push(`       New bio: "${evo.toBio}"`)
      }
      const mergeRound = allRounds.find(r => r.merge?.fromIds?.includes(c.id))
      if (mergeRound) lines.push(`    ⚡ Merged into: ${mergeRound.merge.toName} (round ${mergeRound.number})`)
    })
    lines.push('')
  }

  // Evolutions summary
  const evoRounds = allRounds.filter(r => r.evolution)
  if (evoRounds.length) {
    lines.push('=== EVOLUTIONS ===')
    evoRounds.forEach(r => {
      const ev  = r.evolution
      const opp = (r.combatants || []).filter(c => c.id !== ev.fromId).map(c => c.name)
      const vs  = opp.length ? ` (beat ${opp.join(', ')})` : ''
      lines.push(`  Round ${r.number}: ${ev.fromName} → ${ev.toName}${vs}`)
      if (ev.toBio) lines.push(`    New bio: "${ev.toBio}"`)
    })
  }

  return lines.join('\n')
}

// A bracket reads as a path to the final, so it follows stages instead of rosters.
export function formatBracketAsText(room) {
  const { settings: s, championship } = room
  const players = (room.players || []).filter(p => !p.isBot).map(p => p.name)
  const lines = [
    'EIGHTS — BRACKET ' + room.code,
    'Date:    ' + new Date(room.createdAt).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
    'Players: ' + players.join(', '),
    `Field:   ${s.fieldSize} combatants, ${s.arenaCount} arena${s.arenaCount === 1 ? '' : 's'}`,
    '', bracketHeadline(room), '',
  ]
  const by = c => c.ownerName ? ` (by ${c.ownerName})` : ''
  const name = pid => room.players?.find(p => p.id === pid)?.name || '?'

  function addRound(round) {
    const { title, story, quotes } = roundOutcome(round, room.phase === 'ended')
    const fighters = round.combatants || []
    for (const c of fighters) {
      lines.push('  ' + c.name + by(c))
      if (c.bio) lines.push('    "' + c.bio + '"')
    }
    if (round.arena) lines.push('  Arena: ' + round.arena.name)
    lines.push('  ' + title + (story ? '. ' + story : ''))
    quotes.forEach(quote => lines.push('    "' + quote + '"'))
    if (round.arenaEvolution?.toName) lines.push(`  ${round.arenaEvolution.fromName} became ${round.arenaEvolution.toName}.`)
    for (const [pid, id] of Object.entries(round.picks || {})) lines.push(`    ${name(pid)} → ${fighters.find(c => c.id === id)?.name || '?'}`)
    for (const c of fighters) {
      const { heart, angry, cry } = tallyReactions(round.playerReactions, c.id)
      if (heart + angry + cry) lines.push(`    ${c.name}: ❤️ ${heart}  😡 ${angry}  😂 ${cry}`)
    }
    ;(round.chat || []).forEach(m => lines.push(`    ${m.playerName}: ${m.text}`))
  }

  for (const stage of stagesOf((room.rounds || []).filter(round => round.combatants?.length), s.fieldSize)) {
    if (!stage.rounds.length) continue
    lines.push('=== ' + stage.name.toUpperCase() + ' ===')
    for (const round of stage.rounds) {
      lines.push('Round ' + round.number + (round.isRevision ? ' (host revision)' : ''))
      addRound(round)
      for (const earlier of round.superseded || []) {
        lines.push('  Earlier version, since corrected:')
        addRound({ ...earlier, combatants: earlier.combatants || [] })
      }
      lines.push('')
    }
  }
  const awards = championship?.publishedAt ? (championship.awards || []).filter(a => a.recipients?.length) : []
  if (awards.length) {
    lines.push('=== AWARDS ===')
    awards.forEach(a => lines.push(`  ${AWARD_TYPE_LABELS[a.type] || a.type}: ${a.recipients.map(r => r.name).join(' and ')}`))
  }
  return lines.join('\n')
}

// ─── Series export ────────────────────────────────────────────────────────────

// Accepts all rooms in a series sorted by seriesIndex (oldest first).
export function formatSeriesAsText(rooms) {
  if (!rooms.length) return ''

  const seriesId  = rooms[0].seriesId || rooms[0].id
  const allPlayers = [...new Map(
    rooms.flatMap(r => (r.players || []).filter(p => !p.isBot).map(p => [p.id, p]))
  ).values()]

  const firstDate = new Date(rooms[0].createdAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })
  const lastDate  = rooms.length > 1
    ? new Date(rooms[rooms.length - 1].createdAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })
    : null

  const lines = []

  // ── Series header ──────────────────────────────────────────────────────────
  lines.push(`EIGHTS — SERIES ${seriesId}`)
  lines.push(`Games:   ${rooms.length}`)
  lines.push(`Players: ${allPlayers.map(p => p.name).join(', ')}`)
  lines.push(`Dates:   ${lastDate ? `${firstDate} – ${lastDate}` : firstDate}`)
  lines.push('')

  // ── Per-game summaries ─────────────────────────────────────────────────────
  rooms.forEach((room, i) => {
    const gameNum   = room.seriesIndex || i + 1
    const players   = (room.players || []).filter(p => !p.isBot)
    const completed = (room.rounds || []).filter(isDecided)
    const evoRounds = (room.rounds || []).filter(r => r.evolution)
    const date = new Date(room.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })

    lines.push(`${'─'.repeat(60)}`)
    lines.push(`GAME ${gameNum} — ROOM ${room.code} — ${date}`)
    lines.push(`${'─'.repeat(60)}`)

    // What each round came to
    if (completed.length) {
      completed.forEach(r => {
        if (!r.winner) { lines.push(`  Round ${r.number}: ${r.merge ? '⚡' : '🤝'} ${roundOutcome(r).title}`); return }
        const ownerName = players.find(p => p.id === r.winner.ownerId)?.name || r.winner.ownerName || '?'
        const evoPart   = r.evolution ? ` → evolved to ${r.evolution.toName}` : ''
        lines.push(`  Round ${r.number}: 🏆 ${r.winner.name} (${ownerName})${evoPart}`)
      })
    } else {
      lines.push('  No rounds completed.')
    }

    // Evolution callouts for this game
    if (evoRounds.length) {
      lines.push('')
      evoRounds.forEach(r => {
        const ev  = r.evolution
        const opp = (r.combatants || []).filter(c => c.id !== ev.fromId).map(c => c.name)
        const vs  = opp.length ? ` after beating ${opp.join(' and ')}` : ''
        lines.push(`  ⚡ ${ev.fromName} → ${ev.toName}${vs}`)
        if (ev.toBio) lines.push(`     "${ev.toBio}"`)
      })
    }

    lines.push('')
  })

  // ── Combatant lineage across the series ───────────────────────────────────
  // Find all lineage roots: combatants that changed but were never themselves
  // the product of a change (i.e. not in any toId set). A merged form belongs to
  // its primary owner's combatant, so it is told once.
  const primaryParent = {} // merged form's id → the parent whose story carries on through it
  const changes = rooms.flatMap(r => (r.rounds || []).flatMap(({ evolution, merge, combatants }) => {
    if (evolution) return [{ fromId: evolution.fromId, toId: evolution.toId }]
    if (!merge?.fromIds?.length) return []
    const primary = (combatants || []).find(c => merge.fromIds.includes(c.id) && c.ownerId === merge.primaryOwnerId)
    primaryParent[merge.toId] = primary?.id ?? merge.fromIds[0]
    return [{ fromId: primaryParent[merge.toId], toId: merge.toId }]
  }))

  if (changes.length) {
    const toIds   = new Set(changes.map(e => e.toId))
    const rootIds = [...new Set(changes.map(e => e.fromId).filter(id => !toIds.has(id)))]

    lines.push(`${'─'.repeat(60)}`)
    lines.push('COMBATANT LINEAGE')
    lines.push(`${'─'.repeat(60)}`)

    rootIds.forEach(rootId => {
      // The chain follows a merger from any parent. Another parent's story ends before it.
      const chain = buildChainEvolutionStory(rooms, rootId)
      const leaves = chain.findIndex((node, i) => node.combatantId in primaryParent &&
        !chain.slice(0, i).some(earlier => earlier.combatantId === primaryParent[node.combatantId]))
      const story = leaves === -1 ? chain : chain.slice(0, leaves)
      if (story.length < 2) return

      // Find the owner name from the roster of the first game
      const ownerName = (() => {
        for (const room of rooms) {
          const flat = Object.values(room.combatants || {}).flat()
          const c = flat.find(x => x.id === rootId)
          if (c) return c.ownerName || (room.players || []).find(p => p.id === c.ownerId)?.name || '?'
        }
        return '?'
      })()

      lines.push('')
      lines.push(`  ${story[0].name}  (by ${ownerName})`)

      story.forEach((node, i) => {
        const indent = '    ' + '  '.repeat(i)
        if (i === 0) {
          lines.push(`${indent}Gen 0: ${node.name}`)
        } else {
          const bf = node.bornFrom
          if (bf) {
            const gameLabel = (() => {
              const room = rooms.find(r => r.code === bf.gameCode)
              return room ? `Game ${room.seriesIndex || '?'}` : bf.gameCode
            })()
            lines.push(`${indent.slice(2)}    ${origin(bf, gameLabel)}`)
          }
          lines.push(`${indent}Gen ${node.generation}: ${node.name}`)
        }
      })
    })

    lines.push('')
  }

  return lines.join('\n')
}
