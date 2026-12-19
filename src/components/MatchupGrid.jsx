import { useId, useState } from 'react'
import AvatarWithHover from './AvatarWithHover.jsx'
import Pill from './Pill.jsx'
import Portrait from './Portrait.jsx'
import { ChevronIcon, PictureIcon } from './icons.jsx'
import { getEphemeralBadges, tallyReactions } from '../gameLogic.js'
import { matchupColumns, portraitTreatment } from '../matchup.js'
import { usePortraits } from '../portraitStore.js'

const REACTIONS = [['heart', '❤️', 'love'], ['angry', '😡', 'anger'], ['cry', '😂', 'laughter']]

const BADGES = {
  on_fire:     { tone: 'warning', label: '🔥 on fire' },
  cold_streak: { tone: 'neutral', label: '🧊 cold streak' },
  trapper:     { tone: 'danger',  label: '🪤 trapper' },
}

// Expanding, voting, reacting and opening a record are separate controls. Only
// the Vote button may ever cast a vote.
function MatchupCard({ combatant: c, image, treatment, open, onToggle, owner, anonymous, pickers, votesHidden,
  picked, voteDisabled, onVote, reactions, playerId, onReact, onRecord, onEdit, groups, onViewPlayer }) {
  const detailsId = useId()
  const tally = tallyReactions(reactions, c.id)
  const mine = reactions?.[playerId]?.[c.id]
  const badges = getEphemeralBadges(c)

  return <li className="matchup-card" data-open={open} data-picked={picked}>
    <div className="matchup-head">
      <div className="matchup-head-row">
        {treatment === 'all' && <div className="matchup-thumb"><Portrait name={c.name} image={image} size="100%" /></div>}
        <div className="matchup-title">
          <h3><button type="button" className="matchup-toggle" aria-expanded={open} aria-controls={detailsId} onClick={onToggle}>{c.name}</button></h3>
          {/* Always takes a line, so a first reaction or portrait never moves Vote. */}
          <div className="matchup-marks">
            {treatment === 'some' && image && <span className="matchup-drawn"><PictureIcon /><span className="sr-only">Portrait available</span></span>}
            {!open && REACTIONS.map(([key, icon]) => tally[key] > 0 && <span key={key}>{icon} {tally[key]}</span>)}
            <ChevronIcon />
          </div>
        </div>
      </div>
    </div>

    {onVote && <button type="button" className="matchup-vote" aria-pressed={picked} disabled={voteDisabled} onClick={onVote}
      aria-label={(picked ? 'Your pick: ' : 'Vote for ') + c.name}>{picked ? '✓ Your pick' : 'Vote'}</button>}

    <div className="matchup-details" id={detailsId} hidden={!open}>{open && <div className="matchup-details-row">
      {image && <div className="matchup-art"><Portrait name={c.name} image={image} alt={'Portrait of ' + c.name} size="100%" /></div>}
      <div className="matchup-story">
        {c.bio ? <p className="matchup-bio">{c.bio}</p> : <p className="matchup-quiet">No bio yet.</p>}
        {!anonymous && (owner?.name || c.ownerName) && <div className="matchup-owner">
          by {owner && !owner.isBot && <AvatarWithHover player={owner} onViewProfile={onViewPlayer} />} {owner?.name || c.ownerName}
          {owner?.isBot && <Pill>bot</Pill>}
        </div>}
        {(badges.length > 0 || groups?.length > 0) && <div className="matchup-tags">
          {badges.map(b => <span key={b.type} data-tone={BADGES[b.type].tone}>{BADGES[b.type].label}{b.count > 3 && ' ×' + b.count}</span>)}
          {groups?.map(g => <span key={g.id} data-tone="neutral">{g.name}</span>)}
        </div>}
        {votesHidden ? null : pickers?.length > 0 && <p className="matchup-pickers">Picked by {pickers.join(', ')}</p>}
        <div className="matchup-reactions" role="group" aria-label={'React to ' + c.name}>
          {REACTIONS.map(([key, icon, word]) => <button type="button" key={key} aria-pressed={mine === key} onClick={() => onReact(key)}
            aria-label={[icon, tally[key] || '', word, 'for', c.name].filter(Boolean).join(' ')}>
            {icon}{tally[key] > 0 && <span>{tally[key]}</span>}
          </button>)}
        </div>
        <div className="matchup-tools">
          <button type="button" aria-label={'View record for ' + c.name} onClick={onRecord}>Record</button>
          {onEdit && <button type="button" aria-label={'Edit ' + c.name} onClick={onEdit}>Edit</button>}
        </div>
      </div>
    </div>}</div>
  </li>
}

// The combatants of one live round, in round order. Key it by round, so open
// cards survive every update to that round and close when the next one begins.
//   voting     from votingStatus
//   onVote     omitted for anyone without a vote
//   canEdit    (combatant) => bool, omitted for spectators
export default function MatchupGrid({ combatants, players, playerId, anonymous, reactions, voting, myPick, lockedId,
  groups = {}, onVote, onReact, onRecord, onEdit, canEdit, onViewPlayer }) {
  const [openIds, setOpenIds] = useState([])
  const images = usePortraits(combatants.map(c => c.id))
  const treatment = portraitTreatment(images)
  const { phone, wide } = matchupColumns(combatants.length)

  return <ul className="matchup" data-portraits={treatment} data-phone={phone} data-wide={wide}>
    {combatants.map((c, i) => <MatchupCard key={c.id} combatant={c} image={images[i]} treatment={treatment}
      open={openIds.includes(c.id)}
      onToggle={() => setOpenIds(ids => ids.includes(c.id) ? ids.filter(id => id !== c.id) : [...ids, c.id])}
      owner={players.find(p => p.id === c.ownerId)} anonymous={anonymous}
      pickers={voting.pickers[c.id]} votesHidden={voting.hidden}
      picked={myPick === c.id} voteDisabled={lockedId === c.id} onVote={onVote && (() => onVote(c.id))}
      reactions={reactions} playerId={playerId} onReact={emoji => onReact(c.id, emoji)}
      onRecord={() => onRecord(c)} onEdit={canEdit?.(c) ? () => onEdit(c) : undefined}
      groups={groups[c.id]} onViewPlayer={onViewPlayer} />)}
  </ul>
}
