import { ArrowLeft, ArrowRight } from 'lucide-react'
import { useBrowseState } from '../navigation.js'
import { useState, useEffect, useRef } from 'react'
import Screen from '../components/Screen.jsx'
import { btn, inp, tab } from '../styles.js'
import { searchUsers } from '../supabase.js'
import { moveList } from '../pageMotion.js'
import { useListTop } from '../hooks/useListTop.js'

const PLAYERS_PAGE_SIZE = 20
const PLAYERS_SORTS = [
  { key: 'username', label: 'A–Z',  asc: true  },
  { key: 'created_at', label: 'Newest', asc: false },
]

export default function PlayersScreen({ playerId, onBack, onViewPlayer }) {
  const [query,   setQuery]   = useBrowseState('query', '')
  const [sort,    setSort]    = useBrowseState('sort', 'username')
  const [page,    setPage]    = useBrowseState('page', 0)
  const [items,   setItems]   = useState([])
  const [total,   setTotal]   = useState(0)
  const [loading, setLoading] = useState(true)
  const [shownPage, setShownPage] = useState(page)
  const list = useListTop(shownPage)
  const searchTimer = useRef(null)
  const latest = useRef(0)

  function load(q, s, p) {
    clearTimeout(searchTimer.current) // this read has the latest words already
    setLoading(true)
    const request = ++latest.current
    const def = PLAYERS_SORTS.find(x => x.key === s)
    searchUsers({ query: q, sort: s, ascending: def?.asc ?? true, page: p, pageSize: PLAYERS_PAGE_SIZE })
      .then(({ items, total }) => {
        // A slow reply to an older search must not replace a newer one.
        if (request === latest.current) moveList(() => { setItems(items); setShownPage(p); setTotal(total); setLoading(false) })
      })
  }

  useEffect(() => { load(query, sort, page); return () => clearTimeout(searchTimer.current) }, [sort, page]) // eslint-disable-line react-hooks/exhaustive-deps

  function handleQuery(v) {
    setQuery(v); setPage(0)
    clearTimeout(searchTimer.current)
    searchTimer.current = setTimeout(() => load(v, sort, 0), 320)
  }

  const totalPages = Math.ceil(total / PLAYERS_PAGE_SIZE)

  return (
    <Screen wide title="Players" onBack={onBack}>
      <input style={{ ...inp(), marginBottom: 12 }} value={query} onChange={e => handleQuery(e.target.value)} placeholder="Search by username…" />
      <div style={{ display: 'flex', gap: 6, marginBottom: '1.25rem', flexWrap: 'wrap' }}>
        {PLAYERS_SORTS.map(s => (
          <button key={s.key} onClick={() => { setSort(s.key); setPage(0) }} aria-pressed={sort === s.key} style={tab(sort === s.key)}>{s.label}</button>
        ))}
      </div>

      {loading && !items.length && <p style={{ color: 'var(--color-text-secondary)', fontSize: 14 }}>Loading…</p>}
      {!loading && items.length === 0 && <p style={{ color: 'var(--color-text-secondary)', fontSize: 14 }}>No players found.</p>}
      <div ref={list} className="card-grid" aria-busy={loading}>
      {items.map(u => (
        <button key={u.id} data-entry={u.id} onClick={() => onViewPlayer(u.id)}
          style={{ textAlign: 'left', padding: '12px 14px', background: u.id === playerId ? 'var(--color-background-info)' : 'var(--surface-card)', border: u.id === playerId ? '1px solid var(--color-border-info)' : '1px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md)', cursor: 'pointer' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 15, fontWeight: 500, color: 'var(--color-text-primary)' }}>
              {u.username}{u.id === playerId ? ' (you)' : ''}
            </span>
          </div>
          {u.favorite_combatant_name && <div style={{ fontSize: 12, color: 'var(--color-text-tertiary)', marginTop: 2 }}>⭐ {u.favorite_combatant_name}</div>}
        </button>
      ))}
      </div>

      {totalPages > 1 && (
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 16, marginTop: '1.25rem' }}>
          <button onClick={() => setPage(p => p - 1)} disabled={page === 0} style={{ ...btn('ghost'), padding: '6px 14px', fontSize: 13 }}><ArrowLeft /> Prev</button>
          <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>{page + 1} / {totalPages}</span>
          <button onClick={() => setPage(p => p + 1)} disabled={page >= totalPages - 1} style={{ ...btn('ghost'), padding: '6px 14px', fontSize: 13 }}>Next <ArrowRight /></button>
        </div>
      )}
    </Screen>
  )
}
