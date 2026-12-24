export const MOTION_LEVELS = ['full', 'reduced', 'off']

// How much movement to show. A saved choice wins over the device in both
// directions. Anything else, including a value we don't know, follows the device.
export function resolveMotion(saved, deviceReduces) {
  if (MOTION_LEVELS.includes(saved)) return { level: saved, isFollowingDevice: false }
  return { level: deviceReduces ? 'reduced' : 'full', isFollowingDevice: true }
}
