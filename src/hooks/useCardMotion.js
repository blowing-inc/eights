import { useEffect, useState } from 'react'
import { onDemand } from '../deferred.js'
import { useMotionSetting } from './useMotionSetting.js'

let animate = null
const request = onDemand(() => import('../motionEngine.js').then(engine => { animate = engine.animate }))

// Downloads Motion once something on screen could use it. Returns 'full' or
// 'reduced' when it is ready, and nothing until then. Nobody waits for it, and
// after a failure the next caller to mount tries again.
export function useReadyMotion() {
  const { level } = useMotionSetting()
  const isWanted = level !== 'off'
  const [isReady, setIsReady] = useState(() => Boolean(animate))
  useEffect(() => {
    if (!isWanted || isReady) return
    let active = true
    request().then(() => { if (active) setIsReady(true) }, () => {})
    return () => { active = false }
  }, [isWanted, isReady])
  return isWanted && isReady ? level : undefined
}
