import { Search } from 'lucide-react'
import { useState } from 'react'
import { btn } from '../../styles.js'
import { adminStatsSource, adminSetCombatantStats } from '../../supabase.js'
import { recalcStatsFromRooms, diffStats } from '../../adminLogic.js'

export default function StatsTab() {
  const [loading,   setLoading]   = useState(false)
  const [diffs,     setDiffs]     = useState(null)  // null | []
  const [applying,  setApplying]  = useState(false)
  const [msg,       setMsg]       = useState('')

  const [error, setError] = useState('')

  async function scan() {
    const { rooms, combatants } = await adminStatsSource()
    return diffStats(recalcStatsFromRooms(rooms), combatants)
  }

  async function runRecalc() {
    setLoading(true)
    setMsg('')
    setError('')
    setDiffs(null)
    try {
      setDiffs(await scan())
    } catch {
      setError('Could not read all game history. Check your connection and try again.')
    } finally {
      setLoading(false)
    }
  }

  async function applyAll() {
    if (!diffs?.length || applying) return
    setApplying(true)
    setError('')
    let applied = 0
    try {
      const fresh = await scan()
      if (JSON.stringify(fresh) !== JSON.stringify(diffs)) {
        setDiffs(fresh)
        setError('The preview changed. Review the new results before applying fixes.')
        return
      }
      for (const change of fresh) {
        await adminSetCombatantStats(change)
        applied++
      }
      const remaining = await scan()
      setDiffs(remaining)
      if (remaining.length) setError('Some counts still differ. Review the remaining changes.')
      else setMsg('Updated ' + applied + '. All combatant stats match game history.')
    } catch {
      setDiffs(null)
      setError('Repair stopped after ' + applied + ' confirmed updates. Check again before retrying.')
    } finally {
      setApplying(false)
    }
  }

  return (
    <>
      <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', margin: '0 0 4px' }}>Stats recalculation</p>
      <p style={{ fontSize: 12, color: 'var(--color-text-tertiary)', margin: '0 0 12px' }}>
        Scans all room history and compares wins, losses, draws and reactions against The Cast. Shows only combatants with discrepancies.
      </p>
      <button onClick={runRecalc} disabled={loading || applying}
        style={{ ...btn('ghost'), padding: '8px 16px', fontSize: 13, width: 'auto', marginBottom: '1.25rem' }}>
        {loading ? 'Scanning…' : <><Search /> Scan for discrepancies</>}
      </button>

      {error && <p role="alert">{error}</p>}
      {msg && (
        <div style={{ padding: '8px 12px', background: 'var(--color-background-success)', border: '0.5px solid var(--color-border-success)', borderRadius: 'var(--border-radius-md)', marginBottom: '1rem', fontSize: 13, color: 'var(--color-text-success)' }}>
          {msg}
        </div>
      )}

      {diffs !== null && diffs.length === 0 && !msg && !error && (
        <p style={{ color: 'var(--color-text-secondary)', fontSize: 14 }}>All combatant stats match room history. Nothing to fix.</p>
      )}

      {diffs !== null && diffs.length > 0 && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <p style={{ fontSize: 13, color: 'var(--color-text-warning)', margin: 0 }}>
              {diffs.length} combatant{diffs.length !== 1 ? 's' : ''} with discrepancies
            </p>
            <button onClick={applyAll} disabled={applying}
              style={{ ...btn('primary'), width: 'auto', padding: '6px 14px', fontSize: 13 }}>
              {applying ? 'Applying…' : 'Apply all fixes'}
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {diffs.map(d => (
              <div key={d.id} style={{ padding: '10px 14px', background: 'var(--color-background-secondary)', border: '0.5px solid var(--color-border-warning)', borderRadius: 'var(--border-radius-md)' }}>
                <div style={{ fontSize: 14, fontWeight: 500, color: 'var(--color-text-primary)', marginBottom: 6 }}>{d.name}</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {Object.entries(d.diffs).map(([field, { was, now }]) => (
                    <span key={field} style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                      <span style={{ color: 'var(--color-text-tertiary)' }}>{field}:</span>{' '}
                      <span style={{ textDecoration: 'line-through', color: 'var(--color-text-danger)' }}>{was}</span>
                      {' → '}
                      <span style={{ color: 'var(--color-text-success)', fontWeight: 500 }}>{now}</span>
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </>
  )
}
