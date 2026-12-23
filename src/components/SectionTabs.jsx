import { useLayoutEffect, useRef } from 'react'

// The sections of one page. Sorts and filters inside a section use tab() instead,
// so a page never stacks two rows that look alike but do different things.
export default function SectionTabs({ label, sections, current, onSelect }) {
  const active = useRef(null)
  useLayoutEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [current])

  return <nav className="section-tabs" aria-label={label}>
    {sections.map(section => {
      const isCurrent = section.key === current
      return <button type="button" key={section.key} ref={isCurrent ? active : null}
        aria-current={isCurrent ? 'page' : undefined} onClick={() => { if (!isCurrent) onSelect(section.key) }}>
        {section.label}
      </button>
    })}
  </nav>
}
