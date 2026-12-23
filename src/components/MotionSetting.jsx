import { useId } from 'react'
import { MOTION_LEVELS } from '../motionPreference.js'
import { chooseMotion, useMotionSetting } from '../hooks/useMotionSetting.js'

const LABELS = { full: 'Full', reduced: 'Reduced', off: 'Off' }

export default function MotionSetting() {
  const { level, isFollowingDevice } = useMotionSetting()
  const id = useId()
  // The account menu closes on any click that reaches the window.
  return (
    <fieldset className="motion-setting" aria-describedby={id + 'source'} onClick={e => e.stopPropagation()}>
      <legend>Motion</legend>
      <div className="motion-choices">
        {MOTION_LEVELS.map(option => (
          <label key={option} className="motion-choice">
            {/* A checked radio sends no change, so a click on the followed option saves it. */}
            <input type="radio" name={id + 'level'} value={option} checked={option === level}
              onChange={() => chooseMotion(option)} onClick={() => chooseMotion(option)} />
            {LABELS[option]}
          </label>
        ))}
      </div>
      <p id={id + 'source'}>{isFollowingDevice ? 'Following your device' : 'Your choice on this device'}</p>
    </fieldset>
  )
}
