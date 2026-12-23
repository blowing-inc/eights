// Every duration and easing that Motion runs, in seconds. The same kind of move
// takes the same time everywhere.
export const cardOpen = { duration: 0.28, ease: [0.2, 0, 0, 1] }
export const reducedFade = { duration: 0.15, ease: 'easeOut' }
// A result, 900 ms in all however many combatants there are. The winner lifts, then
// everyone travels to their place. The others hold still until the lift has been seen.
const travel = [0.3, 0, 0.1, 1]
export const resultFront = { duration: 0.9, times: [0, 0.22, 1], ease: ['easeOut', travel] }
export const resultSettle = { duration: 0.9, times: [0, 0.14, 1], ease: ['linear', travel] }
export const resultArrives = { duration: 0.4, ease: 'easeOut' }
