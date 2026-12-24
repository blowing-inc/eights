// Every duration and easing that Motion runs, in seconds. The same kind of move
// takes the same time everywhere.
export const cardOpen = { duration: 0.28, ease: [0.2, 0, 0, 1] }
export const reducedFade = { duration: 0.15, ease: 'easeOut' }
// A page, a list, a seat or a round changing around the player.
export const pageArrives = { duration: 0.25, ease: [0.2, 0, 0, 1] }
export const placeChanges = { duration: 0.35, ease: [0.2, 0, 0, 1] }
// A result, 900 ms in all however many combatants there are. The winner lifts, then
// everyone travels to their place. The others hold still until the lift has been seen.
const travel = [0.3, 0, 0.1, 1]
export const resultFront = { duration: 0.9, times: [0, 0.22, 1], ease: ['easeOut', travel] }
export const resultSettle = { duration: 0.9, times: [0, 0.14, 1], ease: ['linear', travel] }
export const resultArrives = { duration: 0.4, ease: 'easeOut' }

// A merger, 1200 ms for two parents or many. The parents draw apart, meet where the new
// form will stand, and slide out from under it to their own places. The new form comes up
// as they meet, and anyone left out gives way a little.
const MERGE = 1.2
export const mergeParent = { duration: MERGE, times: [0, 0.16, 0.42, 0.5, 1], ease: ['easeOut', [0.6, 0, 0.8, 0.4], 'linear', travel] }
export const mergeArrives = { duration: MERGE, times: [0, 0.4, 0.64, 1], ease: ['linear', [0.2, 0, 0, 1], 'easeInOut'] }
export const mergeAppears = { duration: MERGE, times: [0, 0.4, 0.52, 1], ease: 'linear' }
export const mergeAside = { duration: MERGE, times: [0, 0.42, 0.56, 1], ease: ['linear', 'easeOut', travel] }
