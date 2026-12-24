import { X } from 'lucide-react'
// TagChips: renders a tag array as small inline chips.
// onRemove: optional — if provided, renders a remove button on each chip.
// onFilter: optional — if provided, clicking the tag label triggers a filter action.
export default function TagChips({ tags = [], onRemove, onFilter }) {
  if (!tags.length) return null
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
      {tags.map(tag => (
        <span
          key={tag}
          className="tag-chip"
        >
          <span
            onClick={onFilter ? () => onFilter(tag) : undefined}
            style={{ cursor: onFilter ? 'pointer' : 'default' }}
          >
            {tag}
          </span>
          {onRemove && (
            <button
              aria-label={`Remove tag ${tag}`} onClick={() => onRemove(tag)}
            >
              <X />
            </button>
          )}
        </span>
      ))}
    </div>
  )
}
