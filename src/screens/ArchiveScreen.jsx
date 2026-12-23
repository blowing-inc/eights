import { ArrowLeft, ArrowRight, X } from 'lucide-react'
import { useBrowseState } from '../navigation.js'
import { useState, useEffect, useRef } from 'react'
import Screen from '../components/Screen.jsx'
import TagChips from '../components/TagChips.jsx'
import { btn, tab, inp, sectionTitle } from '../styles.js'
import LivePortrait from '../components/LivePortrait.jsx'
import { listCombatants, searchCast, listPublishedGroups, listPublishedArenas, listAllDistinctTags, superHostSetEntityTags, listHofCombatants } from '../supabase.js'
import TagInput from '../components/TagInput.jsx'

const PAGE_SIZE = 20

const CAST_SORTS = [
  { key: 'wins',            label: 'Wins',   asc: false },
  { key: 'losses',          label: 'Losses', asc: false },
  { key: 'reactions_heart', label: '❤️',     name: 'Most ❤️ reactions', asc: false },
  { key: 'reactions_angry', label: '😡',     name: 'Most 😡 reactions', asc: false },
  { key: 'reactions_cry',   label: '😂',     name: 'Most 😂 reactions', asc: false },
  { key: 'name',            label: 'A–Z',    asc: true  },
]

// ─── The Cast tab ─────────────────────────────────────────────────────────────

function CastTab({ query, activeTag, onFilterTag, onViewCombatant, page, setPage }) {
  const [items, setItems]     = useState([])
  const [total, setTotal]     = useState(0)
  const [sort, setSort]       = useBrowseState('sort', 'wins')
  const [loading, setLoading] = useState(true)
  // "characters" hides variants so each character appears once — story-first.
  const [view, setView]       = useBrowseState('view', 'characters')

  useEffect(() => {
    setLoading(true)
    const sortDef = CAST_SORTS.find(s => s.key === sort)
    const opts = { sort, ascending: sortDef?.asc ?? false, page, pageSize: PAGE_SIZE, baseOnly: view === 'characters', tag: activeTag }
    const fn = query.trim() ? searchCast(query.trim(), opts) : listCombatants(opts)
    fn.then(({ items, total }) => { setItems(items); setTotal(total); setLoading(false) })
  }, [sort, page, query, view, activeTag])

  function changeSort(key) { if (sort !== key) { setSort(key); setPage(0) } }

  const totalPages = Math.ceil(total / PAGE_SIZE)

  return (
    <>
      <p style={{ color: 'var(--color-text-secondary)', fontSize: 13, margin: '0 0 1rem' }}>Every fighter ever entered, across all games.</p>

      <div style={{ display: 'flex', gap: 6, marginBottom: '1rem' }}>
        {[['characters', 'Characters'], ['all', 'All forms']].map(([key, label]) => (
          <button key={key} onClick={() => { setView(key); setPage(0) }} aria-pressed={view === key} style={tab(view === key)}>{label}</button>
        ))}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: '1.25rem' }}>
        {CAST_SORTS.map(s => (
          <button key={s.key} aria-label={s.name} onClick={() => changeSort(s.key)} aria-pressed={sort === s.key} style={tab(sort === s.key)}>{s.label}</button>
        ))}
      </div>

      {loading && <p style={{ color: 'var(--color-text-secondary)', fontSize: 14 }}>Loading…</p>}
      {!loading && items.length === 0 && (
        <p style={{ color: 'var(--color-text-secondary)', fontSize: 14 }}>
          {activeTag
            ? `No combatants tagged "${activeTag}".`
            : query.trim()
              ? `No results for "${query.trim()}".`
              : 'No combatants yet — play some games first!'}
        </p>
      )}

      {!loading && items.map((c, idx) => {
        const isVariant = !!c.lineage
        const tags = c.tags || []
        return (
          <button key={c.id} data-focus-key={c.id} onClick={() => onViewCombatant(c)}
            style={{ display: 'block', width: '100%', textAlign: 'left', padding: '12px 14px', background: 'var(--surface-card)', border: `1px solid ${isVariant ? 'var(--color-border-info)' : 'var(--color-border-tertiary)'}`, borderRadius: 'var(--border-radius-md)', marginBottom: 8, cursor: 'pointer' }}>
            <span style={{ display: 'flex', gap: 12 }}>
            <LivePortrait combatantId={c.id} name={c.name} size={64} />
            <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 3 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)', minWidth: 24 }}>#{page * PAGE_SIZE + idx + 1}</span>
                <span style={{ fontSize: 15, fontWeight: 500, color: 'var(--color-text-primary)' }}>{c.name}</span>
                {c.hall_of_fame && (
                  <span style={{ fontSize: 11, padding: '2px 6px', background: 'var(--color-background-warning)', color: 'var(--color-text-warning)', border: '1px solid var(--color-border-warning)', borderRadius: 99, whiteSpace: 'nowrap' }}>Hall of Fame</span>
                )}
                {isVariant && (
                  <span style={{ fontSize: 11, padding: '2px 6px', background: 'var(--color-background-info)', color: 'var(--color-text-info)', border: '1px solid var(--color-border-info)', borderRadius: 99, whiteSpace: 'nowrap' }}>
                    ⚡ gen {c.lineage.generation}
                  </span>
                )}
              </div>
              <span style={{ fontSize: 12, color: 'var(--color-text-secondary)', flexShrink: 0, marginLeft: 8 }}>{c.wins}W – {c.losses}L{c.draws > 0 ? ` – ${c.draws}D` : ''}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingLeft: 32 }}>
              <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)' }}>
                by {c.owner_name || 'unknown'}
                {isVariant && c.lineage?.bornFrom?.type === 'merge' && (
                  <span style={{ color: 'var(--color-text-tertiary)', marginLeft: 6 }}>
                    · merged from {(c.lineage.bornFrom.parentNames || []).join(' + ')}
                    {c.lineage.bornFrom.gameCode && <> in {c.lineage.bornFrom.gameCode}</>}
                  </span>
                )}
                {isVariant && !c.lineage?.bornFrom?.type && c.lineage?.bornFrom?.opponentName && (
                  <span style={{ color: 'var(--color-text-tertiary)', marginLeft: 6 }}>
                    · beat <em>{c.lineage.bornFrom.opponentName}</em>
                    {c.lineage.bornFrom.gameCode && <> in {c.lineage.bornFrom.gameCode}</>}
                  </span>
                )}
              </span>
              <div style={{ display: 'flex', gap: 8, fontSize: 12, color: 'var(--color-text-tertiary)' }}>
                {c.reactions_heart > 0 && <span>❤️ {c.reactions_heart}</span>}
                {c.reactions_angry > 0 && <span>😡 {c.reactions_angry}</span>}
                {c.reactions_cry   > 0 && <span>😂 {c.reactions_cry}</span>}
              </div>
            </div>
            {c.bio && <p style={{ fontSize: 12, color: 'var(--color-text-secondary)', margin: '4px 0 0 32px', lineHeight: 1.4 }}>{c.bio.length > 90 ? c.bio.slice(0, 90) + '…' : c.bio}</p>}
            {tags.length > 0 && (
              <div style={{ marginTop: 6, paddingLeft: 32 }} onClick={e => e.stopPropagation()}>
                <TagChips tags={tags} onFilter={onFilterTag} />
              </div>
            )}
            </span>
            </span>
          </button>
        )
      })}

      {totalPages > 1 && (
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 16, marginTop: '1.25rem' }}>
          <button onClick={() => setPage(p => p - 1)} disabled={page === 0} style={{ ...btn('ghost'), padding: '6px 14px', fontSize: 13 }}><ArrowLeft /> Prev</button>
          <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>{page + 1} / {totalPages}</span>
          <button onClick={() => setPage(p => p + 1)} disabled={page >= totalPages - 1} style={{ ...btn('ghost'), padding: '6px 14px', fontSize: 13 }}>Next <ArrowRight /></button>
        </div>
      )}
    </>
  )
}

// ─── Groups tab ───────────────────────────────────────────────────────────────

function GroupsTab({ query, activeTag, onFilterTag, isSuperHost }) {
  const [groups, setGroups]   = useState([])
  const [loading, setLoading] = useState(true)
  const [expanded, setExpanded] = useState(null)
  const [shEditingId, setShEditingId] = useState(null)
  const [shEditTags,  setShEditTags]  = useState([])
  const [shSaving,    setShSaving]    = useState(false)

  useEffect(() => {
    setLoading(true)
    listPublishedGroups({ query, tag: activeTag }).then(data => { setGroups(data); setLoading(false) })
  }, [query, activeTag])

  async function shSaveGroupTags(groupId) {
    setShSaving(true)
    try {
      await superHostSetEntityTags('groups', groupId, shEditTags)
      setGroups(prev => prev.map(g => g.id === groupId ? { ...g, tags: shEditTags } : g))
      setShEditingId(null)
    } catch {
      // The shared save notice explains the failure. Keep the editor open to retry.
    } finally {
      setShSaving(false)
    }
  }

  if (loading) return <p style={{ color: 'var(--color-text-secondary)', fontSize: 14 }}>Loading…</p>

  if (!groups.length) return (
    <p style={{ color: 'var(--color-text-secondary)', fontSize: 14 }}>
      {activeTag
        ? `No groups tagged "${activeTag}".`
        : query.trim()
          ? `No groups matching "${query.trim()}".`
          : 'No groups yet.'}
    </p>
  )

  return (
    <>
      {groups.map(g => {
        const isExpanded = expanded === g.id
        const tags = g.tags || []
        const isShEditing = shEditingId === g.id
        return (
          <div key={g.id} style={{ background: 'var(--surface-card)', border: '1px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md)', marginBottom: 8, overflow: 'hidden' }}>
            <button
              onClick={() => setExpanded(isExpanded ? null : g.id)}
              style={{ display: 'block', width: '100%', textAlign: 'left', padding: '12px 14px', background: 'none', border: 'none', cursor: 'pointer' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 2 }}>
                <span style={{ fontSize: 15, fontWeight: 500, color: 'var(--color-text-primary)' }}>{g.name}</span>
                <span style={{ fontSize: 12, color: 'var(--color-text-secondary)', flexShrink: 0, marginLeft: 8 }}>{g.wins}W – {g.losses}L</span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--color-text-tertiary)', display: 'flex', gap: 12 }}>
                <span>{g.member_count} {g.member_count === 1 ? 'member' : 'members'}</span>
                {g.most_decorated && <span>Top: {g.most_decorated}</span>}
              </div>
              {tags.length > 0 && (
                <div style={{ marginTop: 6 }} onClick={e => e.stopPropagation()}>
                  <TagChips tags={tags} onFilter={onFilterTag} />
                </div>
              )}
            </button>
            {isExpanded && (
              <div style={{ padding: '0 14px 12px', borderTop: '1px solid var(--color-border-tertiary)' }}>
                {g.description
                  ? <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', margin: '8px 0 4px', lineHeight: 1.5 }}>{g.description}</p>
                  : <p style={{ fontSize: 13, color: 'var(--color-text-tertiary)', margin: '8px 0 4px', fontStyle: 'italic' }}>No description.</p>}
                <p style={{ fontSize: 12, color: 'var(--color-text-tertiary)', margin: 0 }}>by {g.owner_name}</p>
                {isSuperHost && (
                  <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--color-border-tertiary)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                      <span style={{ ...sectionTitle }}>Tags</span>
                      {!isShEditing && <button onClick={e => { e.stopPropagation(); setShEditingId(g.id); setShEditTags(tags) }} style={{ ...btn('ghost'), padding: '2px 8px', fontSize: 11 }}>Edit</button>}
                    </div>
                    {isShEditing ? (
                      <div onClick={e => e.stopPropagation()}>
                        <TagInput value={shEditTags} onChange={setShEditTags} />
                        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                          <button onClick={() => shSaveGroupTags(g.id)} disabled={shSaving} style={{ ...btn('primary'), flex: 1, fontSize: 12, padding: '6px' }}>{shSaving ? 'Saving…' : 'Save'}</button>
                          <button onClick={() => setShEditingId(null)} style={{ ...btn(), flex: 1, fontSize: 12, padding: '6px' }}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      tags.length === 0 && <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)' }}>No tags</span>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )
      })}
    </>
  )
}

// ─── Arenas tab ─────────────────────────────────────────────────────────��─────

const POOL_LABEL = { standard: 'Standard', wacky: 'Wacky', league: 'League', 'weighted-liked': 'Popular' }
const ARENA_POOLS = ['standard', 'wacky', 'league', 'weighted-liked']

function ArenasTab({ query, activeTag, activePool, onFilterTag, onFilterPool, onViewArena, page, setPage }) {
  const [items, setItems]     = useState([])
  const [total, setTotal]     = useState(0)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    setLoading(true)
    listPublishedArenas({ query, tag: activeTag, pool: activePool, page, pageSize: PAGE_SIZE }).then(({ items, total }) => {
      setItems(items); setTotal(total); setLoading(false)
    })
  }, [query, activeTag, activePool, page])

  const totalPages = Math.ceil(total / PAGE_SIZE)

  return (
    <>
      {/* Pool filter row */}
      <div style={{ display: 'flex', gap: 6, marginBottom: '1rem', flexWrap: 'wrap' }}>
        {ARENA_POOLS.map(p => (
          <button key={p} onClick={() => onFilterPool(activePool === p ? null : p)} aria-pressed={activePool === p} style={tab(activePool === p)}>
            {POOL_LABEL[p]}
          </button>
        ))}
      </div>

      {loading && <p style={{ color: 'var(--color-text-secondary)', fontSize: 14 }}>Loading…</p>}

      {!loading && items.length === 0 && (
        <p style={{ color: 'var(--color-text-secondary)', fontSize: 14 }}>
          {activePool
            ? `No arenas in the ${POOL_LABEL[activePool]} pool yet.`
            : activeTag
              ? `No arenas tagged "${activeTag}".`
              : query.trim()
                ? `No arenas matching "${query.trim()}".`
                : 'No arenas yet — create some in The Workshop.'}
        </p>
      )}

      {!loading && items.map(a => {
        const tags   = a.tags || []
        const pools  = (a.pools || []).filter(p => POOL_LABEL[p])
        const hasRules = !!a.rules?.trim()
        return (
          <button key={a.id} data-focus-key={a.id} onClick={() => onViewArena(a)}
            style={{ display: 'block', width: '100%', textAlign: 'left', padding: '12px 14px',
              background: 'var(--surface-card)', border: '1px solid var(--color-border-tertiary)',
              borderRadius: 'var(--border-radius-md)', marginBottom: 8, cursor: 'pointer' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 2 }}>
              <span style={{ fontSize: 15, fontWeight: 500, color: 'var(--color-text-primary)' }}>{a.name}</span>
              <div style={{ display: 'flex', gap: 6, fontSize: 12, color: 'var(--color-text-tertiary)', flexShrink: 0, marginLeft: 8, alignItems: 'center' }}>
                {a.likes    > 0 && <span>👍 {a.likes}</span>}
                {a.dislikes > 0 && <span>👎 {a.dislikes}</span>}
                {hasRules              && <span style={{ fontSize: 11 }}>+ rules</span>}
              </div>
            </div>
            {pools.length > 0 && (
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 4 }}>
                {pools.map(p => (
                  <span key={p} style={{ fontSize: 10, padding: '2px 6px', background: 'var(--color-background-success)',
                    color: 'var(--color-text-success)', border: '1px solid var(--color-border-success)', borderRadius: 99 }}>
                    {POOL_LABEL[p]}
                  </span>
                ))}
              </div>
            )}
            {a.bio && (
              <p style={{ fontSize: 12, color: 'var(--color-text-secondary)', margin: '2px 0 0', lineHeight: 1.4 }}>
                {a.bio.length > 100 ? a.bio.slice(0, 100) + '…' : a.bio}
              </p>
            )}
            {tags.length > 0 && (
              <div style={{ marginTop: 6 }} onClick={e => e.stopPropagation()}>
                <TagChips tags={tags} onFilter={onFilterTag} />
              </div>
            )}
          </button>
        )
      })}

      {totalPages > 1 && (
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 16, marginTop: '1.25rem' }}>
          <button onClick={() => setPage(p => p - 1)} disabled={page === 0} style={{ ...btn('ghost'), padding: '6px 14px', fontSize: 13 }}><ArrowLeft /> Prev</button>
          <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>{page + 1} / {totalPages}</span>
          <button onClick={() => setPage(p => p + 1)} disabled={page >= totalPages - 1} style={{ ...btn('ghost'), padding: '6px 14px', fontSize: 13 }}>Next <ArrowRight /></button>
        </div>
      )}
    </>
  )
}

// ─── Hall of Fame tab ─────────────────────────────────────────────────────────

function HofTab({ onViewCombatant }) {
  const [items, setItems]     = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    listHofCombatants().then(data => { setItems(data); setLoading(false) })
  }, [])

  if (loading) return <p style={{ color: 'var(--color-text-secondary)', fontSize: 14 }}>Loading…</p>

  if (!items.length) return (
    <p style={{ color: 'var(--color-text-secondary)', fontSize: 14 }}>
      No combatants have been inducted yet.
    </p>
  )

  return (
    <>
      <p style={{ color: 'var(--color-text-secondary)', fontSize: 13, margin: '0 0 1.25rem' }}>
        Inducted by Super Hosts. A permanent honour — the record lives on even if the badge is removed.
      </p>
      {items.map((c, idx) => {
        const isVariant = !!c.lineage
        return (
          <button key={c.id} data-focus-key={c.id} onClick={() => onViewCombatant(c)}
            style={{ display: 'block', width: '100%', textAlign: 'left', padding: '14px 16px', background: 'var(--surface-card)', border: '1px solid var(--color-border-warning)', borderRadius: 'var(--border-radius-md)', marginBottom: 10, cursor: 'pointer' }}>
            <span style={{ display: 'flex', gap: 12 }}>
            <LivePortrait combatantId={c.id} name={c.name} size={64} />
            <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 3 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)', minWidth: 20 }}>#{idx + 1}</span>
                <span style={{ fontSize: 16, fontWeight: 500, color: 'var(--color-text-primary)' }}>{c.name}</span>
                <span style={{ fontSize: 11, padding: '2px 7px', background: 'var(--color-background-warning)', color: 'var(--color-text-warning)', border: '1px solid var(--color-border-warning)', borderRadius: 99, flexShrink: 0 }}>Hall of Fame</span>
                {isVariant && (
                  <span style={{ fontSize: 11, padding: '2px 6px', background: 'var(--color-background-info)', color: 'var(--color-text-info)', border: '1px solid var(--color-border-info)', borderRadius: 99 }}>
                    ⚡ gen {c.lineage.generation}
                  </span>
                )}
              </div>
              <span style={{ fontSize: 12, color: 'var(--color-text-secondary)', flexShrink: 0, marginLeft: 8 }}>{c.wins}W – {c.losses}L</span>
            </div>
            <div style={{ paddingLeft: 28 }}>
              <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)' }}>
                by {c.owner_name || 'unknown'}
              </span>
              {c.inducted_at && (
                <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)', marginLeft: 8 }}>
                  · inducted {new Date(c.inducted_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                  {c.inducted_by && ` by ${c.inducted_by}`}
                </span>
              )}
            </div>
            {c.induction_note && (
              <p style={{ fontSize: 12, color: 'var(--color-text-secondary)', margin: '4px 0 0 28px', lineHeight: 1.4, fontStyle: 'italic' }}>"{c.induction_note}"</p>
            )}
            {c.bio && (
              <p style={{ fontSize: 12, color: 'var(--color-text-secondary)', margin: '4px 0 0 28px', lineHeight: 1.4 }}>{c.bio.length > 100 ? c.bio.slice(0, 100) + '…' : c.bio}</p>
            )}
            </span>
            </span>
          </button>
        )
      })}
    </>
  )
}

// ─── Tags tab ─────────────────────────────────────────────────────────────────

function TagsTab({ activeTag, onFilterTag }) {
  const [tags, setTags]       = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    listAllDistinctTags().then(data => { setTags(data); setLoading(false) })
  }, [])

  if (loading) return <p style={{ color: 'var(--color-text-secondary)', fontSize: 14 }}>Loading…</p>
  if (!tags.length) return <p style={{ color: 'var(--color-text-secondary)', fontSize: 14 }}>No tags yet.</p>

  return (
    <>
      <p style={{ color: 'var(--color-text-secondary)', fontSize: 13, margin: '0 0 1rem' }}>Tap a tag to filter across all tabs.</p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {tags.map(({ tag, count }) => (
          <button
            key={tag}
            onClick={() => onFilterTag(tag === activeTag ? null : tag)}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 5,
              padding: '5px 11px',
              background:   activeTag === tag ? 'var(--color-background-info)' : 'var(--surface-card)',
              border:       `1px solid ${activeTag === tag ? 'var(--color-border-info)' : 'var(--color-border-tertiary)'}`,
              borderRadius: 99, fontSize: 13,
              color:        activeTag === tag ? 'var(--color-text-info)' : 'var(--color-text-primary)',
              cursor: 'pointer',
            }}>
            {tag}
            <span style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>{count}</span>
          </button>
        ))}
      </div>
    </>
  )
}

// ─── Archive screen ───────────────────────────────────────────────────────────

const TABS = [
  { key: 'cast',   label: 'The Cast'     },
  { key: 'hof',    label: 'Hall of Fame' },
  { key: 'groups', label: 'Groups'       },
  { key: 'arenas', label: 'Arenas'       },
  { key: 'tags',   label: 'Tags'         },
]

export default function ArchiveScreen({ onBack, onViewCombatant, onViewArena, isSuperHost }) {
  const [activeTab,  setActiveTab]  = useBrowseState('activeTab', 'cast')
  const [query,      setQuery]      = useBrowseState('query', '')
  const [activeTag,  setActiveTag]  = useBrowseState('activeTag', null)
  const [activePool, setActivePool] = useBrowseState('activePool', null)
  const [page, setPage] = useBrowseState('page', 0)
  const debounceRef = useRef(null)
  useEffect(() => () => clearTimeout(debounceRef.current), [])

  function handleSearch(val) {
    clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => { setQuery(val); setPage(0) }, 280)
  }

  function handleFilterTag(tag)   { setActiveTag(tag); setPage(0) }
  function handleFilterPool(pool) { setActivePool(pool); setPage(0) }
  function clearTag()             { setActiveTag(null); setPage(0) }

  return (
    <Screen title="The Archive" onBack={onBack}>
      <p style={{ color: 'var(--color-text-secondary)', fontSize: 13, margin: '-0.75rem 0 1rem' }}>The world the games have built.</p>

      <input
        style={{ ...inp(), margin: '0 0 0.75rem' }}
        defaultValue={query}
        placeholder="Search by name…"
        onChange={e => handleSearch(e.target.value)}
      />

      {activeTag && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: '0.75rem' }}>
          <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)' }}>Tag:</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 9px', background: 'var(--color-background-info)', border: '1px solid var(--color-border-info)', borderRadius: 99, fontSize: 12, color: 'var(--color-text-info)' }}>
            {activeTag}
            <button aria-label="Clear tag filter" onClick={clearTag} style={{ background: 'none', border: 'none', padding: '0 0 0 2px', cursor: 'pointer', color: 'var(--color-text-info)', fontSize: 13, lineHeight: 1 }}><X /></button>
          </span>
        </div>
      )}

      <div style={{ display: 'flex', gap: 6, marginBottom: '1.25rem', flexWrap: 'wrap' }}>
        {TABS.map(t => (
          <button key={t.key} onClick={() => { setActiveTab(t.key); setPage(0) }} aria-pressed={activeTab === t.key} style={tab(activeTab === t.key)}>{t.label}</button>
        ))}
      </div>

      {activeTab === 'cast'   && <CastTab page={page} setPage={setPage} query={query} activeTag={activeTag} onFilterTag={handleFilterTag} onViewCombatant={onViewCombatant} />}
      {activeTab === 'hof'    && <HofTab    onViewCombatant={onViewCombatant} />}
      {activeTab === 'groups' && <GroupsTab query={query} activeTag={activeTag} onFilterTag={handleFilterTag} isSuperHost={isSuperHost} />}
      {activeTab === 'arenas' && <ArenasTab page={page} setPage={setPage} query={query} activeTag={activeTag} activePool={activePool} onFilterTag={handleFilterTag} onFilterPool={handleFilterPool} onViewArena={onViewArena} />}
      {activeTab === 'tags'   && <TagsTab   activeTag={activeTag} onFilterTag={handleFilterTag} />}
    </Screen>
  )
}
