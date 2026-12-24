import { Download } from 'lucide-react'
import { useState } from 'react'
import { btn, inp, sectionTitle } from '../../styles.js'
import { sget, adminExportData } from '../../supabase.js'
import { downloadFile } from '../../export.js'

export default function InspectorTab() {
  const [code,     setCode]     = useState('')
  const [room,     setRoom]     = useState(null)
  const [notFound, setNotFound] = useState(false)
  const [loading,  setLoading]  = useState(false)
  const [expanded, setExpanded] = useState(false)

  // Export state
  const [exporting, setExporting] = useState(false)
  const [exportMsg, setExportMsg] = useState('')
  const [exportFailed, setExportFailed] = useState(false)

  async function lookup() {
    if (!code.trim()) return
    setLoading(true); setRoom(null); setNotFound(false); setExpanded(false)
    const r = await sget('room:' + code.trim().toUpperCase())
    if (r) setRoom(r)
    else setNotFound(true)
    setLoading(false)
  }

  async function exportAll() {
    setExporting(true); setExportMsg(''); setExportFailed(false)
    try {
      const { rooms, combatants, users } = await adminExportData()
      downloadFile(
        `eights-backup-${new Date().toISOString().slice(0, 10)}.json`,
        JSON.stringify({ exportedAt: new Date().toISOString(), rooms, combatants, users }, null, 2),
        'application/json'
      )
      setExportMsg('Export downloaded.')
    } catch (error) {
      setExportFailed(true); setExportMsg('Export failed: ' + error.message + ' Nothing was downloaded.')
    }
    setExporting(false)
  }

  return (
    <>
      {/* Room inspector */}
      <h3 style={{ ...sectionTitle, margin: '0 0 4px' }}>Room inspector</h3>
      <p style={{ fontSize: 'var(--text-sm)', color: 'var(--color-text-secondary)', margin: '0 0 12px' }}>
        Enter a room code to view its full JSON state — useful for debugging stuck or unusual games.
      </p>
      <div style={{ display: 'flex', gap: 8, marginBottom: '1rem', maxWidth: 500 }}>
        <input
          style={{ ...inp(), margin: 0, flex: 1, textTransform: 'uppercase', letterSpacing: 3, fontSize: 16 }}
          placeholder="XXXX"
          maxLength={4}
          value={code}
          onChange={e => { setCode(e.target.value.toUpperCase()); setRoom(null); setNotFound(false) }}
          onKeyDown={e => e.key === 'Enter' && lookup()}
        />
        <button onClick={lookup} disabled={loading || !code.trim()}
          style={{ ...btn('primary'), width: 'auto', padding: '0 16px', fontSize: 13, flex: 'none' }}>
          {loading ? '…' : 'Inspect'}
        </button>
      </div>

      {notFound && <p style={{ color: 'var(--color-text-danger)', fontSize: 13 }}>Room not found.</p>}

      {room && (
        <div style={{ background: 'var(--surface-card)', border: '1px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md)', overflow: 'hidden' }}>
          <div style={{ padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <span style={{ fontSize: 15, fontWeight: 500, color: 'var(--color-text-primary)', letterSpacing: 2, marginRight: 8 }}>{room.code}</span>
              <span style={{ fontSize: 'var(--text-sm)', color: 'var(--color-text-secondary)' }}>{room.phase} · {(room.players || []).filter(p => !p.isBot).map(p => p.name).join(', ')}</span>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button aria-expanded={expanded} onClick={() => setExpanded(e => !e)}
                style={{ ...btn('ghost'), padding: '7px 12px', fontSize: 13, width: 'auto' }}>
                {expanded ? 'Collapse' : 'Expand JSON'}
              </button>
              <button
                onClick={() => downloadFile(`room-${room.code}.json`, JSON.stringify(room, null, 2), 'application/json')}
                style={{ ...btn('ghost'), padding: '7px 12px', fontSize: 13, width: 'auto' }}>
                <Download /> Download
              </button>
            </div>
          </div>

          {expanded && (
            <pre style={{ margin: 0, padding: '12px 14px', background: 'var(--color-background-primary)', borderTop: '1px solid var(--color-border-tertiary)', fontSize: 11, color: 'var(--color-text-secondary)', overflowX: 'auto', maxHeight: 400, overflowY: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
              {JSON.stringify(room, null, 2)}
            </pre>
          )}
        </div>
      )}

      {/* Data export */}
      <div style={{ borderTop: '1px solid var(--color-border-tertiary)', marginTop: '2rem', paddingTop: '1.5rem' }}>
        <h3 style={{ ...sectionTitle, margin: '0 0 4px' }}>Full data export</h3>
        <p style={{ fontSize: 'var(--text-sm)', color: 'var(--color-text-secondary)', margin: '0 0 12px' }}>
          Downloads all rooms, combatants, and users as a single JSON file. PINs are not included.
        </p>
        {exportMsg && (
          <div role={exportFailed ? 'alert' : 'status'} style={{ padding: '8px 12px', borderRadius: 'var(--border-radius-md)', marginBottom: 12, fontSize: 13,
            background: `var(--color-background-${exportFailed ? 'danger' : 'success'})`, border: `1px solid var(--color-border-${exportFailed ? 'danger' : 'success'})`, color: `var(--color-text-${exportFailed ? 'danger' : 'success'})` }}>
            {exportMsg}
          </div>
        )}
        <button onClick={exportAll} disabled={exporting}
          style={{ ...btn(), padding: '9px 16px', fontSize: 13, width: 'auto' }}>
          {exporting ? 'Exporting…' : <><Download /> Export all data (JSON)</>}
        </button>
      </div>
    </>
  )
}
