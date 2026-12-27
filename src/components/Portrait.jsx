import { useState } from 'react'
import './Portrait.css'

// Tracks portrait URLs already decoded in this tab so remounting across screens
// (such as VoteScreen -> BattleScreen) shows them immediately without re-rendering.
const loadedUrls = new Set()

// One square portrait. The box keeps its size with no image, a slow image or a
// failed one, and the previous image stays until the next has loaded.
// image is { src, label?, otherSrc? } as returned by usePortrait.
// size is in pixels, or '100%' to fill a box sized by the stylesheet.
export default function Portrait({ name, image, size = 88, alt = '' }) {
  const [showsOther, setShowsOther] = useState(false)
  const canSwitch = Boolean(image?.otherSrc)
  const src = canSwitch && showsOther ? image.otherSrc : image?.src
  const label = canSwitch && showsOther ? 'Now' : image?.label
  const [shown, setShown] = useState(() => (src && loadedUrls.has(src) ? src : null))
  const [failed, setFailed] = useState(null)

  // The next image loads above the current one, then becomes the current one.
  const layers = src ? [...new Set([shown, src])].filter(layer => layer && layer !== failed) : []
  // A portrait can be see-through. The placeholder would show behind it.
  const hasArt = layers.includes(shown)
  return <div className="portrait" data-filled={hasArt} style={{ width: size, height: size }}>
    <svg viewBox="0 0 64 64" aria-hidden="true" className="portrait-empty">
      <circle cx="32" cy="23" r="11" /><path d="M10 58c2-15 11-21 22-21s20 6 22 21z" />
    </svg>
    {layers.map(layer => <img key={layer} src={layer} alt={layer === src ? alt : ''} width={size} height={size}
      loading="lazy" decoding="async" data-loaded={layer === shown}
      onLoad={() => { loadedUrls.add(layer); setShown(layer) }} onError={() => { loadedUrls.delete(layer); setFailed(layer) }} />)}
    {canSwitch ? <button type="button" className="portrait-time"
      aria-label={label + '. Show ' + name + (showsOther ? ' as they looked then' : ' as they look now')}
      onClick={event => { event.stopPropagation(); setShowsOther(!showsOther) }}><span>{label} ⇄</span></button>
      : label && <span className="portrait-time"><span>{label}</span></span>}
  </div>
}
