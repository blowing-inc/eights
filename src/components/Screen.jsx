import { PageBack } from '../components/PageHeader.jsx'

// A wide screen holds a card-grid, so a list fills a desktop. Forms and reading stay narrow.
export default function Screen({ title, onBack, right, wide, children }) {
  return (
    <div className="screen" data-wide={wide}>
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
