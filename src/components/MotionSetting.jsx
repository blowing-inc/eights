import { useId, useRef } from 'react'
import { flushSync } from 'react-dom'
import { MOTION_LEVELS } from '../motionPreference.js'
import { chooseMotion, useMotionSetting } from '../hooks/useMotionSetting.js'

const LABELS = { full: 'Full', reduced: 'Reduced', off: 'Off' }

export default function MotionSetting() {
  const { level, isFollowingDevice } = useMotionSetting()
  const id = useId()
  const choices = useRef(null)
  function followDevice() {
    flushSync(() => chooseMotion(null))
    choices.current.querySelector(':checked').focus() // this button is about to go
  }
  // The account menu closes on any click that reaches the window.
  return (
    <fieldset className="motion-setting" aria-describedby={id + 'source'} onClick={e => e.stopPropagation()}>
      <legend>Motion</legend>
      <div ref={choices} className="motion-choices">
        {MOTION_LEVELS.map(option => (
          <label key={option} className="motion-choice">
            {/* A checked radio sends no change, and Space on it sends no click in Chromium.
                Both still save the followed option. */}
            <input type="radio" name={id + 'level'} value={option} checked={option === level}
              onChange={() => chooseMotion(option)} onClick={() => chooseMotion(option)}
              onKeyDown={e => { if (e.key === ' ') chooseMotion(option) }} />
            {LABELS[option]}
          </label>
        ))}
      </div>
      <div className="motion-source">
        <p id={id + 'source'}>{isFollowingDevice ? 'Following your device' : 'Your choice on this device'}</p>
        {!isFollowingDevice && <button type="button" aria-label="Reset to follow your device" onClick={followDevice}>Reset</button>}
      </div>
    </fieldset>
  )
}
