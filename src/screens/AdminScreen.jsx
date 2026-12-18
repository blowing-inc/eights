import { useState, useEffect } from 'react'
import { supabase } from '../supabase.js'
import Screen from '../components/Screen.jsx'
import PinKeypad from '../components/PinKeypad.jsx'
import GamesTab      from './admin/GamesTab.jsx'
import UsersTab      from './admin/UsersTab.jsx'
import CombatantsTab from './admin/CombatantsTab.jsx'
import StatsTab      from './admin/StatsTab.jsx'
import InspectorTab  from './admin/InspectorTab.jsx'

const TABS = ['Games', 'Users', 'Combatants', 'Stats', 'Inspector']
const SESSION_KEY = 'adminSession'

// Parse the token payload and return it if not expired, otherwise null.
// The payload is base64url-encoded JSON with an { exp } field.
// We can read exp client-side without the secret — we just can't forge the sig.
function getValidSession() {
  try {
    const token = sessionStorage.getItem(SESSION_KEY)
    if (!token) return null
    const [payload] = token.split('.')
    const { exp } = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')))
    return Number.isFinite(exp) && Date.now() < exp ? exp : null
  } catch {
    return null
  }
}

export default function AdminScreen({ onBack, tab, onTab }) {
  const [expires, setExpires] = useState(getValidSession)
  const [pin,      setPin]      = useState('')
  const [pinError, setPinError] = useState('')
  const [loading,  setLoading]  = useState(false)

  useEffect(() => {
    if (!expires) return
    const timer = setTimeout(() => {
      sessionStorage.removeItem(SESSION_KEY)
      setExpires(null)
      setPinError('Admin session expired. Enter the PIN again.')
    }, expires - Date.now())
    return () => clearTimeout(timer)
  }, [expires])

  useEffect(() => {
    if (pin.length < 5) return
    let active = true

    async function verify() {
      setLoading(true)
      setPinError('')
      const { data, error } = await supabase.functions.invoke('verify-admin-pin', { body: { pin } })
      if (!active) return
      setLoading(false)
      setPin('')
      if (error || !data?.token) {
        const msg = data?.error === 'Too many attempts. Try again later.'
          ? 'Too many attempts. Try again in 15 minutes.'
          : 'Wrong admin PIN.'
        setPinError(msg)
        return
      }
      sessionStorage.setItem(SESSION_KEY, data.token)
      const exp = getValidSession()
      if (!exp) setPinError('Admin session could not be verified. Please retry.')
      setExpires(exp)
    }

    verify()
    return () => { active = false }
  }, [pin])

  if (!expires) {
    return (
      <Screen title="Admin" onBack={onBack}>
        <p style={{ color: 'var(--color-text-secondary)', fontSize: 14, margin: '-0.5rem 0 1.5rem', textAlign: 'center' }}>
          Enter the admin PIN to continue.
        </p>
        {pinError && (
          <p role="alert" style={{ color: 'var(--color-text-danger)', fontSize: 13, textAlign: 'center', margin: '-8px 0 16px' }}>
            {pinError}
          </p>
        )}
        <PinKeypad pin={pin} onChange={loading ? () => {} : setPin} />
        {loading && (
          <p style={{ color: 'var(--color-text-secondary)', fontSize: 13, textAlign: 'center', marginTop: 16 }}>
            Verifying…
          </p>
        )}
      </Screen>
    )
  }

  return (
    <Screen title="Admin" onBack={onBack}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 0, marginBottom: '1.25rem', borderBottom: '0.5px solid var(--color-border-tertiary)' }}>
        {TABS.map(t => (
          <button key={t} aria-current={tab === t ? 'page' : undefined} onClick={() => { if (tab !== t) onTab(t) }}
            style={{
              background: 'none', border: 'none', whiteSpace: 'nowrap',
              borderBottom: tab === t ? '2px solid var(--color-text-primary)' : '2px solid transparent',
              padding: '6px 14px', fontSize: 13,
              color: tab === t ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)',
              cursor: 'pointer', marginBottom: -1,
            }}>
            {t}
          </button>
        ))}
      </div>

      {tab === 'Games'      && <GamesTab />}
      {tab === 'Users'      && <UsersTab />}
      {tab === 'Combatants' && <CombatantsTab />}
      {tab === 'Stats'      && <StatsTab />}
      {tab === 'Inspector'  && <InspectorTab />}
    </Screen>
  )
}
