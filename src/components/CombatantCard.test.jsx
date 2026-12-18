import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import CombatantCard from './CombatantCard.jsx'

// A static fixture is enough. No editor, database or animation is involved.
const combatant = { id: 'c1', name: 'Sir Reginald', bio: 'Duels geese.' }
const render = (image, props) => renderToStaticMarkup(<CombatantCard combatant={combatant} image={image} {...props} />)

describe('CombatantCard', () => {
  it('shows a neutral placeholder without an image', () => {
    const html = render(null)
    expect(html).toContain('portrait-empty')
    expect(html).toContain('Sir Reginald')
    expect(html).toContain('Duels geese.')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('portrait-time')
  })
  it('shows a current image without a label', () => {
    const html = render({ src: '/now.png' })
    expect(html).toContain('src="/now.png"')
    expect(html).not.toContain('portrait-time')
  })
  it('offers a switch only when another image exists', () => {
    expect(render({ src: '/then.png', label: 'Then', otherSrc: '/now.png' })).toContain('Then. Show Sir Reginald as they look now')
    const only = render({ src: '/now.png', label: 'Now' })
    expect(only).toContain('>Now<')
    expect(only).not.toContain('<button')
  })
  it('uses the display name it is given', () => {
    expect(render(null, { name: 'Mystery guest', showBio: false })).not.toContain('Duels geese.')
    expect(render(null, { name: 'Mystery guest' })).toContain('Mystery guest')
  })
})
