import { useCallback, useEffect, useId, useRef, useState } from 'react'
import AvatarWithHover from './AvatarWithHover.jsx'
import Pill from './Pill.jsx'
import Portrait from './Portrait.jsx'
import { ArrowUpRight, ChevronDown, Image as PictureIcon } from 'lucide-react'
import { getEphemeralBadges, tallyReactions } from '../gameLogic.js'
import { useCardMotion, useReadyMotion } from '../hooks/useCardMotion.js'
import { combatantResult, coverflowOrder, coverflowPlace, matchupColumns, matchupDepth, mergedCombatant, portraitTreatment } from '../matchup.js'
import { endMoves } from '../moves.js'
import { isResultRevealing, whenRevealEnds } from '../resultReveal.js'
import { usePortraits } from '../portraitStore.js'

const REACTIONS = [['heart', '❤️', 'love'], ['angry', '😡', 'anger'], ['cry', '😂', 'laughter']]

const BADGES = {
  on_fire:     { tone: 'warning', label: '🔥 on fire' },
  cold_streak: { tone: 'neutral', label: '🧊 cold streak' },
  trapper:     { tone: 'danger',  label: '🪤 trapper' },
}

// Above the bar, the whole card is one Vote button. The bar holds reactions and the
// button that opens the card, so neither can cast a vote. Without a vote, the same area
// opens the card. An open card is the closed one grown: the same picture, larger.
function MatchupCard({ combatant: c, image, result, onShowForm, treatment, open, onToggle, owner, anonymous, pickers, votesHidden,
  isResolved, picked, voteDisabled, onVote, reactions, playerId, onReact, onRecord, onEdit, onDraw, groups, onViewPlayer, motion, place, isFront }) {
  const badges = getEphemeralBadges(c)
  const form = result?.change
  const picks = votesHidden ? '' : pickers?.join(', ')
  const layoutKey = `${Boolean(treatment === 'all' || (open && image))}|${picks || ''}|${c.name}|${c.bio || ''}|${result?.label || ''}|${form?.toName || ''}`
  const { cardRef, detailsRef, isClosing } = useCardMotion(open, motion, layoutKey)
  // A closing card is laid out as open until it is out of sight.
  const isShown = open || isClosing
  const detailsId = useId()
  const tally = tallyReactions(reactions, c.id)
  const mine = reactions?.[playerId]?.[c.id]
  // A card turned to the side is one target, which brings it forward.
  const isAside = Boolean(place) && Math.abs(place.turn) > 0.5
  // Only a card right beside the front one shows enough to be worth a stop on the keyboard.
  // The names below the cards reach every one.
  const isBuried = Boolean(place?.past)
  const shared = c.coOwnerNames?.length > 0
  const maker = owner?.name || c.ownerName
  const by = !anonymous && maker && [maker, shared && c.coOwnerNames.join(', ')].filter(Boolean).join(' with ')
  const hasProfile = owner && !owner.isBot
  const became = form?.toName && <>{'fromIds' in form ? 'Merged into' : 'Evolved into'} <strong>{form.toName}</strong></>

  const hasDrawing = treatment === 'some' && !open && image
  // Too small a picture to label. An open card labels the large one.
  const when = treatment === 'all' && image?.label
  const showPicture = treatment === 'all' || (isShown && image)
  return <li ref={cardRef} className="matchup-card" data-combatant={c.id} data-front={isFront || undefined} data-aside={isAside || undefined}
    style={place && { '--turn': place.turn, '--past': place.past, zIndex: place.layer }} onClick={isAside ? event => event.target === event.currentTarget && onToggle() : undefined}
    data-open={isShown} data-picked={picked} data-result={result?.tone}>
    {picked && <span className="matchup-pick" aria-hidden="true">✓ Your pick</span>}
    <div className="matchup-head" onClick={onVote ? undefined : onToggle}>
      <div className="matchup-head-row">
        {showPicture && <div className="matchup-art" inert={isAside} data-moves data-appears={treatment !== 'all' || undefined}><Portrait name={c.name} image={isShown ? image : image && { src: image.src }} alt={isShown ? 'Portrait of ' + c.name : ''} size="100%" /></div>}
        <div className="matchup-title">
          {/* Named here, or the heading would read as the button's "Vote for". */}
          <h3 aria-label={c.name}>{onVote ? <button type="button" className="matchup-name matchup-vote" aria-pressed={picked} disabled={voteDisabled} onClick={onVote}
            aria-label={(picked ? 'Your pick: ' : 'Vote for ') + c.name}><span data-moves>{c.name}</span></button> : <span className="matchup-name" data-moves>{c.name}</span>}</h3>
          {(result || when) && <div className="matchup-marks" data-moves>
            {result && <strong className="matchup-result">{result.label}</strong>}
            {when && <span className="matchup-when"><PictureIcon /> {when}</span>}
          </div>}
          {/* One element in both states: a closed card shows how it starts, an open one all of it. */}
          {c.bio && <p className="matchup-bio" data-moves onClick={open ? event => event.stopPropagation() : undefined}>{c.bio}</p>}
          {/* Only a card that opens with a tap stops one here, so its text can be selected. */}
          <div ref={detailsRef} className="matchup-details" id={detailsId} hidden={!isShown} inert={isClosing || isAside} onClick={event => event.stopPropagation()}>{isShown && <>
            {!c.bio && <p className="matchup-quiet">No bio yet.</p>}
            {/* The bar drops a name that does not fit. Without a profile that says it all, this is where to read it. */}
            {by && (!hasProfile || shared) && <p>by {by} {owner?.isBot && <Pill>bot</Pill>}</p>}
            {(badges.length > 0 || groups?.length > 0) && <div className="matchup-tags">
              {badges.map(b => <span key={b.type} data-tone={BADGES[b.type].tone}>{BADGES[b.type].label}{b.count > 3 && ' ×' + b.count}</span>)}
              {groups?.map(g => <span key={g.id} data-tone="neutral">{g.name}</span>)}
            </div>}
            <div className="matchup-tools">
              {onRecord && <button type="button" aria-label={'View stats for ' + c.name} onClick={onRecord}>Stats</button>}
              {onEdit && <button type="button" aria-label={'Edit ' + c.name} onClick={onEdit}>Edit</button>}
              {onDraw && <button type="button" aria-label={'Draw ' + c.name} onClick={onDraw}>Draw</button>}
            </div>
          </>}</div>
        </div>
      </div>
      {/* Keeps its line until the round is over, so an arriving vote moves nothing. */}
      {(picks || !isResolved) && <p className="matchup-pickers">{picks && 'Picked by ' + picks}</p>}
    </div>

    <div className="matchup-foot">
      {became && (onShowForm && form.toId
        ? <button type="button" className="matchup-change" tabIndex={isAside ? -1 : undefined} onClick={() => onShowForm({ id: form.toId })}><span>{became}</span><ArrowUpRight aria-hidden="true" /></button>
        : <p className="matchup-change">{became}</p>)}
      <div className="matchup-bar"><div className="matchup-bar-row">
        {onReact ? <div className="matchup-reactions" role="group" aria-label={'React to ' + c.name}>
          {REACTIONS.map(([key, icon, word]) => <button type="button" key={key} aria-pressed={mine === key} onClick={() => onReact(key)}
            aria-label={[icon, tally[key] || '', word, 'for', c.name].filter(Boolean).join(' ')}>
            {icon}{tally[key] > 0 && <span>{tally[key]}</span>}
          </button>)}
        </div> : <div className="matchup-tallies">{REACTIONS.map(([key, icon]) => tally[key] > 0 && <span key={key}>{icon} {tally[key]}</span>)}</div>}
        {by && <div className="matchup-owner" inert={isAside}>
          {owner && <AvatarWithHover player={owner} onViewProfile={onViewPlayer} />}
          <span className="matchup-owner-name"><span>by {by}</span></span>
        </div>}
        {/* The picture icon sits in here, so a drawing that arrives mid-vote moves nothing. */}
        <button type="button" className="matchup-expand" aria-expanded={isAside ? undefined : open} aria-controls={isAside ? undefined : detailsId} tabIndex={isBuried ? -1 : undefined}
          aria-label={isAside ? `Bring ${c.name} to the front` : 'More about ' + c.name} aria-description={hasDrawing ? 'Portrait available' : undefined} onClick={onToggle}>
          {hasDrawing && <span className="matchup-drawn"><PictureIcon /></span>}<ChevronDown className="icon-chevron" /></button>
      </div></div>
    </div>
  </li>
}

// Cards that start open, except on a live result, where they unfold after the 3D flight
// settles so height animations do not fight the reveal on the main thread.
function useOpensOnArrival(open, closed) {
  const [wasRevealing] = useState(isResultRevealing)
  const [value, setValue] = useState(wasRevealing ? closed : open)
  const [unfoldMode, setUnfoldMode] = useState(wasRevealing ? 'front' : 'normal')
  const set = useCallback(next => {
    setUnfoldMode('normal')
    setValue(next)
  }, [])
  useEffect(() => {
    if (!wasRevealing) return
    return whenRevealEnds(interrupted => {
      if (interrupted) setUnfoldMode('none')
      setValue(open)
    })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return [value, set, unfoldMode]
}

// A swipe is for touch. A mouse drag still selects text, and has the names to click.
const SWIPE_START = 8
const SWIPE_CARD = 160 // how far a finger travels to bring the next card forward

// One winner in front with the rest turned back at its sides. Tapping a card, its name
// or swiping brings it forward, so everyone who fought can still be read. They open and
// close together, so a card arrives whole.
function Coverflow({ combatants, frontId, startsOpen, motion, treatment, children }) {
  const order = coverflowOrder(combatants, frontId)
  const [chosenId, setChosenId] = useState(frontId)
  const [isOpen, setIsOpen, unfoldMode] = useOpensOnArrival(startsOpen, false)
  const [drag, setDrag] = useState(null)
  const swipe = useRef(null)
  const focusId = order.some(c => c.id === chosenId) ? chosenId : frontId // a correction can replace a combatant
  const bringForward = id => { endMoves(); setChosenId(id) }
  const focus = order.findIndex(c => c.id === focusId)
  const position = Math.max(-0.4, Math.min(order.length - 0.6, focus - (drag || 0)))

  function move(event) {
    const start = swipe.current
    if (!start || start.moved && drag === null) return
    const across = event.clientX - start.x
    if (drag === null) {
      if (Math.abs(across) < SWIPE_START || Math.abs(across) < Math.abs(event.clientY - start.y)) return
      event.currentTarget.setPointerCapture(event.pointerId)
      start.moved = true
      endMoves()
    }
    setDrag(across / SWIPE_CARD)
  }
  function drop() {
    if (drag !== null) setChosenId(order[Math.max(0, Math.min(order.length - 1, Math.round(position)))].id)
    setDrag(null)
  }

  // The click that ends a swipe, if there is one, comes straight after this.
  function lift() {
    drop()
    const ended = swipe.current
    setTimeout(() => { if (swipe.current === ended) swipe.current = null })
  }

  return <div className="coverflow">
    <ul className="matchup" data-coverflow data-portraits={treatment} data-motion={motion} data-dragging={drag !== null || undefined}
      onPointerDown={event => { swipe.current = event.isPrimary && event.pointerType !== 'mouse' ? { x: event.clientX, y: event.clientY } : null }}
      onPointerMove={move} onPointerUp={lift}
      onPointerCancel={() => { drop(); swipe.current = null }}
      onClickCapture={event => { if (swipe.current?.moved) { event.stopPropagation(); event.preventDefault() } }}>
      {/* Read out with the winner first, wherever each card stands. */}
      {[order.find(c => c.id === frontId), ...combatants.filter(c => c.id !== frontId)].map(c => children(c, {
        place: coverflowPlace(order.indexOf(c) - position),
        // Interrupted reveals snap open without extra motion; after a natural reveal only
        // the front winner card unfolds; normal toggles animate the nearest three cards.
        ...(unfoldMode === 'none'
          ? { motion: undefined }
          : unfoldMode === 'front'
            ? c.id !== focusId && { motion: undefined }
            : Math.abs(order.indexOf(c) - focus) > 1 && { motion: undefined }),
        isFront: c.id === frontId,
        open: isOpen,
        onToggle: () => c.id === focusId ? (endMoves(), setIsOpen(!isOpen)) : bringForward(c.id),
      }))}
    </ul>
    <div className="coverflow-names" role="group" aria-label="Bring to the front">
      {order.map(c => <button type="button" key={c.id} aria-pressed={c.id === focusId} onClick={() => bringForward(c.id)}>{c.name}</button>)}
    </div>
  </div>
}

// The combatants of one round, in round order. Once it has ended, whoever won or tied
// comes to the front and the rest sink back. A merger puts the new form first. Key it by round, so open cards
// survive every update to that round and close when the next one begins.
//   voting     from votingStatus
//   round      the resolved round, to show how each one ended and looked then
//   openIds    cards to open at first
//   isListed   keeps every card facing forward, where a whole round is read at once
//   onVote     omitted for anyone without a vote
//   onReact    omitted once the round is resolved
//   onRecord   omitted where there is no record to open
//   canEdit    (combatant) => bool, omitted for spectators
export default function MatchupGrid({ combatants, players, playerId, anonymous, reactions, voting, myPick, lockedId, round, isListed = false,
  openIds: startOpen = [], groups = {}, onVote, onReact, onRecord, onEdit, canEdit, onDraw, onViewPlayer }) {
  const images = usePortraits(combatants.map(c => c.id), round)
  const treatment = portraitTreatment(images)
  // The new form is drawn after its round, so it has no picture from then to compare with.
  const merged = mergedCombatant(round)
  // A new form arrives whole. Opening on the way would push its parents around as they move.
  const [openIds, setOpenIds, unfoldMode] = useOpensOnArrival(startOpen, merged ? startOpen : [])
  const [mergedImage] = usePortraits(merged ? [merged.id] : [])
  const motion = useReadyMotion()
  const rows = matchupDepth(combatants, round)
  const renderCard = (c, own) => <MatchupCard key={c.id} combatant={c} image={c.id === merged?.id ? mergedImage && { ...mergedImage, label: undefined } : images[combatants.indexOf(c)]} treatment={treatment}
      open={openIds.includes(c.id)} result={round && combatantResult(round, c.id)} onShowForm={onRecord}
      onToggle={() => { endMoves(); setOpenIds(ids => ids.includes(c.id) ? ids.filter(id => id !== c.id) : [...ids, c.id]) }}
      owner={players.find(p => p.id === c.ownerId)} anonymous={anonymous}
      pickers={voting.pickers[c.id]} votesHidden={voting.hidden} isResolved={Boolean(round)}
      picked={myPick === c.id} voteDisabled={lockedId === c.id} onVote={onVote && (() => onVote(c.id))}
      reactions={reactions} playerId={playerId} onReact={onReact && (emoji => onReact(c.id, emoji))}
      onRecord={onRecord && (() => onRecord(c.id === merged?.id ? { id: c.id } : c))} onEdit={canEdit?.(c) ? () => onEdit(c) : undefined}
      onDraw={onDraw && playerId && c.ownerId === playerId ? () => onDraw(c) : undefined}
      groups={groups[c.id]} onViewPlayer={onViewPlayer} motion={unfoldMode === 'none' ? undefined : motion} {...own} />
  const [front] = rows
  if (!isListed && front.depth === 'front' && front.combatants.length === 1) {
    const frontId = front.combatants[0].id
    return <Coverflow combatants={combatants} frontId={frontId} startsOpen={startOpen.includes(frontId)} motion={motion} treatment={treatment}>{renderCard}</Coverflow>
  }
  return rows.map(({ depth, combatants: row }) => {
    const { phone, wide } = matchupColumns(row.length)
    return <ul key={depth || 'level'} className="matchup" data-depth={depth} data-portraits={depth === 'merged' ? 'none' : treatment} data-phone={phone} data-wide={wide} data-motion={motion}>
      {row.map(c => renderCard(c, { isFront: depth !== 'back' && depth !== 'parents', treatment: depth === 'merged' ? 'some' : treatment }))}
    </ul>
  })
}
