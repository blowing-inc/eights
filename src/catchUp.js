// Rooms read after connecting or reconnecting. They hold what this device missed, so
// the page shows them as they are instead of moving as if it had just happened.
const late = new WeakSet()
export const markCatchUp = value => { if (value) late.add(value) }
export const isCatchUp = value => Boolean(value) && late.has(value)
