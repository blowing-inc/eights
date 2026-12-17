import { useState, useEffect } from 'react'
import Screen from '../components/Screen.jsx'
import PinKeypad from '../components/PinKeypad.jsx'
import { btn, inp, lbl } from '../styles.js'
import { lookupUser } from '../supabase.js'

export default function AuthScreen({ identity, onLogin, onBack }) {
  const [username, setUsername] = useState('')
  const [mode, setMode] = useState('lookup') // lookup | login | register
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function lookup() {
    if (!username.trim()) return
    setLoading(true); setError('')
    const user = await lookupUser(username.trim())
    setLoading(false)
    if (!user) {
      setMode('register')
    } else {
      setMode('login')
    }
  }

  useEffect(() => {
    if (pin.length < 5) return
    ;(async () => {
      setLoading(true); setError('')
      try {
        const user = mode === 'register'
          ? await identity.register(username.trim(), pin)
          : await identity.login(username.trim(), pin)
        await onLogin(user)
      } catch (reason) {
        setError(reason.message || 'Could not sign in. Try again.')
        setPin('')
      } finally {
        setLoading(false)
      }
    })()
  }, [pin]) // eslint-disable-line react-hooks/exhaustive-deps

  if (mode === 'lookup') {
    return (
      <Screen title="Log in / Register" onBack={onBack}>
        <p style={{ color: 'var(--color-text-secondary)', fontSize: 14, margin: '-0.5rem 0 1.5rem' }}>Enter a username to log in or create an account.</p>
        <label style={lbl}>Username</label>
        <input style={inp()} value={username} onChange={e => setUsername(e.target.value)} placeholder="Your username" autoFocus onKeyDown={e => e.key === 'Enter' && lookup()} />
        {error && <p style={{ color: 'var(--color-text-danger)', fontSize: 13, margin: '-8px 0 8px' }}>{error}</p>}
        <button style={btn('primary')} onClick={lookup} disabled={!username.trim() || loading}>{loading ? 'Checking…' : 'Continue →'}</button>
      </Screen>
    )
  }

  const headings  = { login: 'Enter your PIN', register: 'Choose a PIN' }
  const subtexts  = {
    login:    'Enter your 5-digit PIN.',
    register: `Creating "${username.trim()}". Choose a 5-digit PIN.`,
  }

  return (
    <Screen title={headings[mode]} onBack={() => { setMode('lookup'); setPin(''); setError('') }}>
      <p style={{ color: 'var(--color-text-secondary)', fontSize: 14, margin: '-0.5rem 0 1.5rem', textAlign: 'center' }}>{subtexts[mode]}</p>
      {error && <p style={{ color: 'var(--color-text-danger)', fontSize: 13, textAlign: 'center', margin: '-8px 0 16px' }}>{error}</p>}
      {loading ? <p style={{ textAlign: 'center', color: 'var(--color-text-secondary)', marginTop: '2rem' }}>Please wait…</p> : <PinKeypad pin={pin} onChange={setPin} />}
    </Screen>
  )
}
