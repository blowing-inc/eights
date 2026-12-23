import { PageBack } from '../components/PageHeader.jsx'

export default function Screen({ title, onBack, right, children }) {
  return (
    <div style={{ padding: '1rem', maxWidth: 500, margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {onBack && <PageBack onClick={onBack} />}
          <h2 style={{ fontSize: 'var(--text-xl)', fontWeight: 700, letterSpacing: '-0.01em', margin: 0, color: 'var(--color-text-primary)', textWrap: 'balance', overflowWrap: 'anywhere' }}>{title}</h2>
        </div>
        {right && <div style={{ flexShrink: 0 }}>{right}</div>}
      </div>
      {children}
    </div>
  )
}
