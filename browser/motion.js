// Browser state holding a motion choice, for `storageState`. Suites run on Off so
// pages are settled. A test of movement opts in with
// `test.use({ storageState: motion('full') })`. With no level, the app follows the device.
export const appURL = 'http://127.0.0.1:4174'
export const motion = (level, saved = []) => ({
  cookies: [],
  origins: [{ origin: appURL, localStorage: [...(level ? [{ name: 'eights_motion', value: level }] : []), ...saved] }],
})
