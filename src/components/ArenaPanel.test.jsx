import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import ArenaPanel from './ArenaPanel.jsx'

const render = props => renderToStaticMarkup(<ArenaPanel {...props} />)

describe('ArenaPanel render paths', () => {
  it('renders nothing without an arena', () => expect(render({ arena: null })).toBe(''))
  it('omits absent fields', () => {
    const html = render({ arena: { id: 'a', name: 'The Laundromat', description: '', houseRules: null } })
    expect(html).toContain('The Laundromat')
    expect(html).not.toContain('House rules')
    expect(html).not.toContain('<button')
  })
  it('keeps the original setting beside what it became', () => {
    const arena = { name: 'The Laundromat' }
    const html = render({ arena, evolution: { variantName: 'The Flood', snapshot: { description: 'The rinse cycle won.' } } })
    for (const text of ['The Laundromat', 'The Flood', 'The rinse cycle won.']) expect(html).toContain(text)
    expect(render({ arena, evolution: { variantName: 'The Flood' } })).toContain('The Flood') // records without a snapshot
  })
  it('offers reactions only when the viewer can react', () => {
    const html = render({ arena: { name: 'The Laundromat', houseRules: 'No touching the floor.' }, reaction: 'like', onReact: () => {} })
    expect(html).toContain('No touching the floor.')
    expect(html).toContain('aria-label="Like this arena" aria-pressed="true"')
  })
})
