import { useCallback, useLayoutEffect } from 'react'

export default function PinKeypad({ pin, onChange }) {
  const press = useCallback(key => {
    onChange(previous => {
      if (key === '⌫') return previous.slice(0, -1)
      return previous.length < 5 ? previous + key : previous
    })
  }, [onChange])

  // Listen before the keypad is painted, so a digit typed the moment it appears is not lost.
  useLayoutEffect(() => {
    function typeDigit(event) {
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.repeat) return
      if (event.key === 'Backspace') {
        event.preventDefault()
        press('⌫')
      } else if (/^[0-9]$/.test(event.key)) {
        press(event.key)
      }
    }
    window.addEventListener('keydown', typeDigit)
    return () => window.removeEventListener('keydown', typeDigit)
  }, [press])

  const rows = [['1','2','3'],['4','5','6'],['7','8','9'],['','0','⌫']]
  return (
    <div>
      <span className="sr-only" role="status">{pin.length} of 5 digits entered</span>
      <div style={{ display: 'flex', justifyContent: 'center', gap: 14, margin: 'var(--space-6) 0' }}>
        {Array(5).fill(0).map((_, i) => (
          <div key={i} style={{ width: 14, height: 14, borderRadius: '50%', background: i < pin.length ? 'var(--color-text-primary)' : 'transparent', border: '2px solid var(--color-text-tertiary)' }} />
        ))}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, maxWidth: 320, margin: '0 auto' }}>
        {rows.flat().map((key, i) => key === '' ? <span key={i} /> : (
          <button type="button" className="pin-key" aria-label={key === '⌫' ? 'Delete last digit' : undefined} key={i} onClick={() => press(key)}
            style={{ padding: '18px 0', fontSize: 22, fontWeight: 500, fontFamily: 'var(--font-sans)', background: 'var(--surface-card)', border: '1px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md)', cursor: 'pointer', color: 'var(--color-text-primary)' }}>
            {key}
          </button>
        ))}
      </div>
    </div>
  )
}
