import { ChevronDown, ChevronUp, Download } from 'lucide-react'
import { PageBack } from '../components/PageHeader.jsx'
import { useBrowseState } from '../navigation.js'
import { useState, useEffect } from 'react'
import ContextStrip from '../components/ContextStrip.jsx'
import RoundHistory from '../components/RoundHistory.jsx'
import { ChatCard, RoundLayout } from '../components/RoundLayout.jsx'
import { btn, tab } from '../styles.js'
import { totalRoundsFor, groupRoomsForHistory, computeSeriesStandings, computeSeasonToneDisplay } from '../gameLogic.js'
import { roundOutcome } from '../narrative.js'
import { AWARD_TYPE_LABELS } from '../awards.js'
import { slist, getAwardsForScope } from '../supabase.js'
import { downloadFile, formatRoomAsText, formatSeriesAsText } from '../export.js'

import { bracketHeadline, isBracket } from '../bracketStory.js'
import { revealedHistory } from '../revealedHistory.js'

// NOTE: The round display logic in ChroniclesRoomDetail is partially duplicated with RoundCard
// in GameSummaryScreen.jsx. If you're updating either, consider extracting a shared component.
export function ChroniclesRoomDetail({ room: source, showSheet, onBack, setViewCombatant, playerId, onNextGame }) {
  const room = revealedHistory(source)
  const allRounds = room.rounds || []
  const resolved = allRounds.filter(r => r.winner || r.draw)
  const players = (room.players || []).filter(p => !p.isBot)
  const allCombatants = Object.values(room.combatants || {}).flat().filter(c => !c.isBot)
  const dateStr = new Date(room.createdAt).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
  const [roundIdx, setRoundIdx] = useBrowseState('round', 0)
  const [rosterPlayer, setRosterPlayer] = useBrowseState('roster', null)
  const [linkCopied, setLinkCopied] = useState(false)

  function copyShareLink() {
    const url = window.location.origin + window.location.pathname + '?room=' + room.code
    navigator.clipboard.writeText(url).then(() => {
      setLinkCopied(true)
      setTimeout(() => setLinkCopied(false), 2000)
    })
  }

  const totalRounds = totalRoundsFor(source)
  const isNaturallyComplete = (room.phase === 'ended' && !room.endedEarly) ||
    (room.phase === 'battle' && totalRounds > 0 && resolved.length >= totalRounds)
  const canReopen = playerId && room.host === playerId && isNaturallyComplete && !room.nextRoomId

  const round = allRounds[roundIdx]
  const rosterPlayers = (room.players || []).filter(p => !p.isBot && (room.combatants?.[p.id] || []).length > 0)

  const sidebar = <>
    {round && <ChatCard round={round} />}
    {allCombatants.length > 0 && <section className="round-card">
        <h3>Combatant roster</h3>

        {rosterPlayers.length > 1 && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
            <button onClick={() => setRosterPlayer(null)} style={tab(rosterPlayer === null)}>All</button>
            {rosterPlayers.map(p => (
              <button key={p.id} onClick={() => setRosterPlayer(p.id)} style={tab(rosterPlayer === p.id)}>{p.name}</button>
            ))}
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rosterPlayer === null
            ? allCombatants.sort((a, b) => b.wins - a.wins).map(c => {
                const owner = (room.players || []).find(p => p.id === c.ownerId)
                return (
                  <div key={c.id} style={{ display: 'flex', alignItems: 'stretch', gap: 0 }}>
                    <button onClick={() => setViewCombatant(c)} style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', textAlign: 'left', padding: '12px 14px', background: 'var(--color-background-secondary)', border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md) 0 0 var(--border-radius-md)', cursor: 'pointer' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontSize: 15, fontWeight: 500, color: 'var(--color-text-primary)' }}>{c.name}</span>
                        <span style={{ fontSize: 12, color: 'var(--color-text-secondary)', whiteSpace: 'nowrap', marginLeft: 8 }}>{c.wins}W – {c.losses}L{c.draws > 0 ? ` – ${c.draws}D` : ''}</span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--color-text-tertiary)', marginTop: 2 }}>by {owner?.name || c.ownerName}</div>
                    </button>
                    <button aria-label={'View record for ' + c.name} onClick={() => showSheet(c)} title={c.name}
                      style={{ background: 'var(--color-background-secondary)', border: '0.5px solid var(--color-border-tertiary)', borderLeft: 'none', borderRadius: '0 var(--border-radius-md) var(--border-radius-md) 0', padding: '0 10px', fontSize: 13, cursor: 'pointer', color: 'var(--color-text-tertiary)' }}>📊</button>
                  </div>
                )
              })
            : (room.combatants?.[rosterPlayer] || []).map((c, i) => {
                const roundNum = i + 1
                const roundEntry = (c.battles || [])[0]
                const isWin    = c.wins > 0
                const isLoss   = c.losses > 0
                const isDraw   = !isWin && !isLoss && (c.draws || 0) > 0
                const played   = isWin || isLoss || isDraw
                const bg       = played ? (isWin ? 'var(--color-background-success)' : isLoss ? 'var(--color-background-danger)' : 'var(--color-background-secondary)') : 'var(--color-background-secondary)'
                const border   = `0.5px solid ${played ? (isWin ? 'var(--color-border-success)' : isLoss ? 'var(--color-border-danger)' : 'var(--color-border-tertiary)') : 'var(--color-border-tertiary)'}`
                return (
                  <div key={c.id} style={{ display: 'flex', alignItems: 'stretch', gap: 0 }}>
                    <button onClick={() => setViewCombatant(c)} style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', textAlign: 'left', padding: '12px 14px', background: bg, border, borderRadius: 'var(--border-radius-md) 0 0 var(--border-radius-md)', cursor: 'pointer' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontSize: 11, color: 'var(--color-text-tertiary)', minWidth: 52 }}>Round {roundNum}</span>
                          <span style={{ fontSize: 15, fontWeight: 500, color: isWin ? 'var(--color-text-success)' : isLoss ? 'var(--color-text-danger)' : 'var(--color-text-primary)' }}>
                            {isWin ? '🏆 ' : isDraw ? '🤝 ' : ''}{c.name}
                          </span>
                        </div>
                        {played && <span style={{ fontSize: 12, fontWeight: 500, color: isWin ? 'var(--color-text-success)' : isLoss ? 'var(--color-text-danger)' : 'var(--color-text-secondary)', flexShrink: 0, marginLeft: 8 }}>{isWin ? 'W' : isLoss ? 'L' : 'D'}</span>}
                      </div>
                      {roundEntry?.opponent && <div style={{ fontSize: 12, color: 'var(--color-text-tertiary)', marginTop: 3, paddingLeft: 60 }}>vs {roundEntry.opponent}</div>}
                      {c.bio && <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginTop: 2, paddingLeft: 60 }}>{c.bio}</div>}
                    </button>
                    <button aria-label={'View record for ' + c.name} onClick={() => showSheet(c)} title={c.name}
                      style={{ background: bg, border, borderLeft: 'none', borderRadius: '0 var(--border-radius-md) var(--border-radius-md) 0', padding: '0 10px', fontSize: 13, cursor: 'pointer', color: 'var(--color-text-tertiary)' }}>📊</button>
                  </div>
                )
              })
          }
        </div>
    </section>}
  </>

  return <RoundLayout sidebar={sidebar} label="About this game">
    <PageBack onClick={onBack} />
    <header className="round-heading">
      <h2>Room {room.code}</h2>
      <div className="round-progress">{dateStr} · {players.map(p => p.name).join(', ')}</div>
    </header>

    <div className="round-tools">
      <button type="button" className="round-button" onClick={() => downloadFile(`eights-${room.code}-${new Date(room.createdAt).toISOString().slice(0,10)}.json`, JSON.stringify(room, null, 2), 'application/json')}><Download /> JSON</button>
      <button type="button" className="round-button" onClick={() => downloadFile(`eights-${room.code}-${new Date(room.createdAt).toISOString().slice(0,10)}.txt`, formatRoomAsText(room))}><Download /> Plain text</button>
      <button type="button" className="round-button" onClick={copyShareLink}>{linkCopied ? '✓ Copied' : '🔗 Share'}</button>
    </div>

    {canReopen && <div className="round-notice" data-tone="info">
      <span>You hosted this game. Continue the series with the same players.</span>
      <button type="button" className="round-button" onClick={() => onNextGame(source)}>Continue series ⚔️</button>
    </div>}

    <ContextStrip room={room} live />

    {resolved.length > 0 && <section className="round-card">
      <h3>Results</h3>
      <ol className="round-results">
        {resolved.map(r => <li key={r.id}>
          <button type="button" aria-current={r === round || undefined} onClick={() => setRoundIdx(allRounds.indexOf(r))}>
            <span>Round {r.number}</span>
            <strong>{r.winner ? '🏆' : r.merge ? '⚡' : '🤝'} {roundOutcome(r).title}
              {(r.winner?.ownerName || r.merge?.primaryOwnerName) && <small> by {r.winner?.ownerName || r.merge.primaryOwnerName}</small>}</strong>
          </button>
        </li>)}
      </ol>
    </section>}

    {round ? <RoundHistory room={room} index={roundIdx} onIndex={setRoundIdx} showSheet={showSheet} />
      : <p className="round-hint">No rounds were played.</p>}
  </RoundLayout>
}

function RoomRow({ room, onSelect, playerId }) {
  const completedRounds = (room.rounds || []).filter(rd => rd.winner || rd.draw)
  const players = (room.players || []).filter(p => !p.isBot).map(p => p.name)
  const dateStr = new Date(room.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  const isHost = playerId && room.host === playerId
  return (
    <button onClick={() => onSelect(room)} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '14px 16px', background: 'var(--color-background-secondary)', border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-lg)', marginBottom: 10, cursor: 'pointer' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 16, fontWeight: 500, color: 'var(--color-text-primary)', letterSpacing: 1 }}>{room.code}</span>
          {isHost && <span style={{ fontSize: 11, padding: '2px 6px', background: 'var(--color-background-tertiary)', color: 'var(--color-text-tertiary)', borderRadius: 99, border: '0.5px solid var(--color-border-tertiary)' }}>host</span>}
        </div>
        <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)' }}>{dateStr}</span>
      </div>
      <div style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 4 }}>
        {players.join(', ') || 'Unknown players'}
      </div>
      {isBracket(room) && <div style={{ fontSize: 14, color: 'var(--color-text-primary)', marginBottom: 4 }}>{bracketHeadline(room)}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        {isBracket(room) && <span style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>Brackets, field of {room.settings.fieldSize}</span>}
        <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)' }}>{completedRounds.length} round{completedRounds.length !== 1 ? 's' : ''} played</span>
        {room.seriesIndex && <span style={{ fontSize: 12, color: 'var(--color-text-info)' }}>Game {room.seriesIndex}</span>}
        {room.devMode && <span style={{ fontSize: 11, padding: '2px 6px', background: 'var(--color-background-warning)', color: 'var(--color-text-warning)', borderRadius: 99, border: '0.5px solid var(--color-border-warning)' }}>dev</span>}
      </div>
    </button>
  )
}

function StandingsTable({ rooms }) {
  const rows = computeSeriesStandings(rooms)
  if (rows.length === 0) return null
  return (
    <div style={{ padding: '12px 16px', borderBottom: '0.5px solid var(--color-border-tertiary)' }}>
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--color-text-tertiary)', marginBottom: 8 }}>Series standings</div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr>
            <th style={{ textAlign: 'left', fontWeight: 400, color: 'var(--color-text-tertiary)', paddingBottom: 4, paddingRight: 8 }}>Player</th>
            <th style={{ textAlign: 'right', fontWeight: 400, color: 'var(--color-text-tertiary)', paddingBottom: 4, paddingRight: 8 }}>W</th>
            <th style={{ textAlign: 'right', fontWeight: 400, color: 'var(--color-text-tertiary)', paddingBottom: 4, paddingRight: 8 }}>D</th>
            <th style={{ textAlign: 'right', fontWeight: 400, color: 'var(--color-text-tertiary)', paddingBottom: 4, paddingRight: 8 }}>L</th>
            <th style={{ textAlign: 'right', fontWeight: 400, color: 'var(--color-text-tertiary)', paddingBottom: 4 }}>G</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.playerId} style={{ borderTop: i > 0 ? '0.5px solid var(--color-border-tertiary)' : 'none' }}>
              <td style={{ paddingTop: 5, paddingBottom: 5, paddingRight: 8, color: 'var(--color-text-primary)' }}>{r.playerName}</td>
              <td style={{ textAlign: 'right', paddingRight: 8, color: 'var(--color-text-success)', fontWeight: 500 }}>{r.wins}</td>
              <td style={{ textAlign: 'right', paddingRight: 8, color: 'var(--color-text-secondary)' }}>{r.draws}</td>
              <td style={{ textAlign: 'right', paddingRight: 8, color: 'var(--color-text-tertiary)' }}>{r.losses}</td>
              <td style={{ textAlign: 'right', color: 'var(--color-text-tertiary)' }}>{r.games}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function SeriesRow({ item, onSelect, playerId }) {
  const [expanded, setExpanded] = useState(false)
  const [awards,   setAwards]   = useState(null)
  const { rooms, seriesId } = item

  const allPlayers = [...new Map(
    rooms.flatMap(r => (r.players || []).filter(p => !p.isBot).map(p => [p.id, p]))
  ).values()]

  const firstDate = new Date(rooms[0].createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  const lastDate  = rooms.length > 1
    ? new Date(rooms[rooms.length - 1].createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
    : null

  const totalRounds = rooms.reduce((n, r) => n + (r.rounds || []).filter(rd => rd.winner || rd.draw).length, 0)

  useEffect(() => {
    if (!expanded) return
    getAwardsForScope(seriesId, 'series').then(setAwards).catch(() => setAwards(false))
  }, [expanded, seriesId])

  function exportSeries() {
    const sorted = [...rooms].sort((a, b) => (a.seriesIndex || 0) - (b.seriesIndex || 0))
    const slug   = seriesId.slice(0, 6).toUpperCase()
    downloadFile(`eights-series-${slug}.txt`, formatSeriesAsText(sorted.map(revealedHistory)))
  }

  const resolvedAwards = (awards || []).filter(a => a.awarded_at)

  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ padding: '14px 16px', background: 'var(--color-background-secondary)', border: '0.5px solid var(--color-border-info)', borderRadius: expanded ? 'var(--border-radius-lg) var(--border-radius-lg) 0 0' : 'var(--border-radius-lg)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 11, padding: '2px 6px', background: 'var(--color-background-info)', color: 'var(--color-text-info)', borderRadius: 99, border: '0.5px solid var(--color-border-info)', fontWeight: 500 }}>Series</span>
            <span style={{ fontSize: 16, fontWeight: 500, color: 'var(--color-text-primary)' }}>{rooms.length} games</span>
          </div>
          <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)' }}>
            {lastDate ? `${firstDate} – ${lastDate}` : firstDate}
          </span>
        </div>
        <div style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 8 }}>
          {allPlayers.map(p => p.name).join(', ') || 'Unknown players'}
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)' }}>{totalRounds} rounds total</span>
          <div style={{ flex: 1 }} />
          <button onClick={exportSeries} style={{ ...btn('ghost'), padding: '3px 10px', fontSize: 11 }}><Download /> Export series</button>
          <button aria-expanded={expanded} onClick={() => setExpanded(e => !e)} style={{ ...btn('ghost'), padding: '3px 10px', fontSize: 11 }}>
            {expanded ? <>Collapse <ChevronUp /></> : <>Expand <ChevronDown /></>}
          </button>
        </div>
      </div>
      {expanded && (
        <div style={{ background: 'var(--color-background-tertiary)', border: '0.5px solid var(--color-border-info)', borderTop: 'none', borderRadius: '0 0 var(--border-radius-lg) var(--border-radius-lg)', overflow: 'hidden' }}>
          <StandingsTable rooms={rooms} />
          {awards === false && <p role="alert">Could not load awards. Reopen this series to retry.</p>}
          {resolvedAwards.length > 0 && (
            <div style={{ padding: '12px 16px', borderBottom: '0.5px solid var(--color-border-tertiary)' }}>
              <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--color-text-tertiary)', marginBottom: 8 }}>Series awards</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {resolvedAwards.map(a => (
                  <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: 13 }}>
                    <span style={{ color: 'var(--color-text-secondary)' }}>
                      {AWARD_TYPE_LABELS[a.type] || a.type}
                      {a.co_award && <span style={{ fontSize: 11, color: 'var(--color-text-tertiary)', marginLeft: 4 }}>(shared)</span>}
                    </span>
                    <span style={{ color: 'var(--color-text-primary)', fontWeight: 500, marginLeft: 12, textAlign: 'right', overflowWrap: 'anywhere' }}>
                      {a.recipient_name}
                      {a.value != null && <span style={{ fontSize: 11, color: 'var(--color-text-tertiary)', marginLeft: 4 }}>{a.value}</span>}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {(() => {
            const display = computeSeasonToneDisplay(rooms)
            if (!display) return null
            return (
              <div style={{ padding: '10px 16px', borderBottom: '0.5px solid var(--color-border-tertiary)' }}>
                <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--color-text-tertiary)', marginBottom: 7 }}>Tone</div>
                {display.type === 'varied'
                  ? <span style={{ fontSize: 13, color: 'var(--color-text-secondary)', fontStyle: 'italic' }}>So Many Tones</span>
                  : <>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: display.premise ? 6 : 0 }}>
                        {display.tags.map(t => (
                          <span key={t} style={{ fontSize: 12, padding: '2px 8px', borderRadius: 99, background: 'var(--color-background-secondary)', border: '0.5px solid var(--color-border-secondary)', color: 'var(--color-text-secondary)' }}>{t}</span>
                        ))}
                      </div>
                      {display.premise && (
                        <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', margin: 0 }}>{display.premise}</p>
                      )}
                    </>
                }
              </div>
            )
          })()}
          <div style={{ padding: '0 12px 4px' }}>
            {rooms.map(r => <RoomRow key={r.id} room={r} onSelect={onSelect} playerId={playerId} />)}
          </div>
        </div>
      )}
    </div>
  )
}

export default function ChroniclesScreen({ onBack, onSelect, playerId, onSeasons }) {
  const [rooms, setRooms] = useState(null)

  useEffect(() => {
    slist().then(all => {
      const valid = all
        .filter(r => {
          if (!r || !r.id || !r.createdAt) return false
          const hasRounds = (r.rounds || []).some(rd => rd.winner || rd.draw)
          const hasCombatants = Object.values(r.combatants || {}).flat().length > 0
          return hasRounds || hasCombatants
        })
        .sort((a, b) => b.createdAt - a.createdAt)
      setRooms(valid)
    })
  }, [])

  const items = rooms ? groupRoomsForHistory(rooms) : []

  return (
    <div style={{ padding: '1rem', maxWidth: 500, margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: '1.5rem' }}>
        <PageBack onClick={onBack} />
        <h2 style={{ fontSize: 22, fontWeight: 500, margin: 0, color: 'var(--color-text-primary)' }}>The Chronicles</h2>
        {onSeasons && (
          <button onClick={onSeasons} style={{ ...btn('ghost'), padding: '4px 10px', fontSize: 12, marginLeft: 'auto' }}>
            Seasons ↗
          </button>
        )}
      </div>

      {rooms === null && <p style={{ color: 'var(--color-text-secondary)', fontSize: 14 }}>Loading…</p>}
      {rooms !== null && rooms.length === 0 && (
        <p style={{ color: 'var(--color-text-secondary)', fontSize: 14 }}>No games found. Play a session first!</p>
      )}
      {items.map(item =>
        item.type === 'series'
          ? <SeriesRow key={item.seriesId} item={item} onSelect={onSelect} playerId={playerId} />
          : <RoomRow   key={item.room.id}  room={item.room} onSelect={onSelect} playerId={playerId} />
      )}
    </div>
  )
}
