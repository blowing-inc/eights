// Shared style helpers used across all screens and components.

export function inp(extra) {
  return {
    display: 'block', width: '100%', padding: '10px 12px', fontSize: 16,
    background: 'var(--surface-card)', color: 'var(--color-text-primary)',
    border: '1px solid var(--color-border-primary)', borderRadius: 'var(--border-radius-md)',
    boxSizing: 'border-box', margin: '0 0 16px',
    ...extra
  }
}

export const lbl = { fontSize: 'var(--text-sm)', fontWeight: 500, color: 'var(--color-text-primary)', display: 'block', marginBottom: 6 }

// Heading for a section inside a page or card, one step below the page title.
export const sectionTitle = { fontSize: 'var(--text-md)', fontWeight: 600, color: 'var(--color-text-primary)' }

export function btn(variant) {
  const base = { display: 'block', width: '100%', padding: '11px 16px', fontSize: 15, fontFamily: 'var(--font-sans)', borderRadius: 'var(--border-radius-md)', cursor: 'pointer', textAlign: 'center', fontWeight: 400, transition: 'opacity 0.15s' }
  if (variant === 'primary') return { ...base, background: 'var(--color-text-primary)', color: 'var(--color-background-primary)', border: 'none' }
  if (variant === 'ghost')   return { ...base, background: 'transparent', color: 'var(--color-text-secondary)', border: '1px solid var(--color-border-secondary)', width: 'auto' }
  return { ...base, background: 'var(--surface-card)', color: 'var(--color-text-primary)', border: '1px solid var(--color-border-secondary)' }
}

// One choice in a row: tabs, sorts, filters and small either-or settings.
// Pair it with aria-pressed, so the choice does not rest on color alone.
export function tab(isActive) {
  return {
    ...btn(),
    width: 'auto',
    minHeight: 'var(--control-compact)',
    padding: '6px 14px',
    fontSize: 'var(--text-sm)',
    fontWeight: 500,
    background:  isActive ? 'var(--surface-picked)' : 'var(--surface-card)',
    color:       isActive ? 'var(--color-text-info)' : 'var(--color-text-secondary)',
    borderColor: isActive ? 'var(--color-accent)' : 'var(--color-border-secondary)',
  }
}
