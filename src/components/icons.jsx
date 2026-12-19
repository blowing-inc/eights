// Interface icons. Emoji stay reserved for reactions and the game's own voice.
const icon = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }

export const ChevronIcon = () => <svg {...icon} className="icon-chevron"><path d="m4 6 4 4 4-4" /></svg>

export const PictureIcon = () => <svg {...icon} className="icon-picture">
  <rect x="2" y="2.5" width="12" height="11" rx="2" /><circle cx="5.75" cy="6.25" r="1" /><path d="m2.5 12 3.5-3 2 1.5L10.5 8l3 3" />
</svg>
