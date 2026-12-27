import Screen from '../components/Screen.jsx'
import TagMerge from '../components/TagMerge.jsx'
import { mergeTagsGlobal } from '../supabase.js'

export default function SuperHostScreen({ currentUser, onBack }) {
  return (
    <Screen wide="form" title="Super Host Tools" onBack={onBack}>
      <p className="screen-intro">
        Logged in as {currentUser?.username}. These tools apply globally across all published records.
      </p>
      <TagMerge merge={mergeTagsGlobal} />
    </Screen>
  )
}
