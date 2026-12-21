import { useState, useEffect, useCallback, useRef } from 'react'
import { btn } from '../styles.js'
import { getAwardWithBallot, subscribeToAward, submitBallot } from '../supabase.js'

// Each panel is keyed by award ID. Realtime is a signal to fetch a consistent
// snapshot, including the current player's pick, never a client-side tally.
export default function VotingPanel({ awardId, label, playerId, isHost, onPendingChange }) {
  const [award, setAward] = useState(null)
  const [selection, setSelection] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const request = useRef(null)
  const refresh = useCallback(async () => {
    const id = Symbol()
    request.current = id
    try {
      const row = await getAwardWithBallot(awardId)
      if (id !== request.current) return
      setAward(row)
      setLoadError('')
    } catch {
      if (id === request.current) setLoadError('Could not refresh the ballot.')
    }
  }, [awardId])

  const resolved = award?.result != null
  useEffect(() => { onPendingChange?.(!resolved) }, [onPendingChange, resolved])
  useEffect(() => {
    if (resolved) return
    refresh()
    const unsubscribe = subscribeToAward(awardId, refresh)
    const timer = setInterval(refresh, 15000)
    return () => { request.current = null; clearInterval(timer); unsubscribe() }
  }, [awardId, refresh, resolved])

  const retry = loadError && <p role="alert">{loadError} <button style={{ ...btn('ghost'), fontSize: 13, padding: '7px 12px' }} onClick={refresh}>Retry</button></p>
  if (!award) return retry || <p>Loading {label}…</p>
  if (resolved) return <VotingResult award={award} label={label} />

  const { phase, lockedVoterIds, runoffPool, nominees } = award.ballot_state
  const voters = Object.entries(award.ballot_state.voters).map(([id, name]) => ({ id, name }))
  const activeNominees = runoffPool || nominees
  const myNomineeId = selection?.phase === phase ? selection.id : null
  const isLockedIn = lockedVoterIds.includes(playerId)
  const myVote = award.votes.find(v => v.voter_id === playerId && v.phase === phase)
  const eligible = voters.some(v => v.id === playerId)

  async function submit(nomineeId, close = false) {
    if (submitting) return
    setSubmitting(true)
    setError('')
    try {
      const saved = await submitBallot(awardId, phase, nomineeId, close)
      request.current = null
      const choice = activeNominees.find(n => n.id === nomineeId)
      const votes = choice ? [{ voter_id: playerId, nominee_name: choice.name, phase }] : award.votes
      setAward({ ...saved, votes })
      setSelection(null)
    } catch (reason) {
      setError(reason.message || 'Could not confirm this submission. Check the ballot and retry.')
    } finally {
      await refresh()
      setSubmitting(false)
    }
  }

  const lockedCount = lockedVoterIds.length
  const totalVoters = voters.length

  return (
    <div role="group" aria-label={label + ' ballot'} style={{ padding: '14px 16px', background: 'var(--color-background-secondary)', borderRadius: 'var(--border-radius-lg)', border: '0.5px solid var(--color-border-tertiary)' }}>

      {retry}
      {error && <p role="alert">{error}</p>}
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 10 }}>
        <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--color-text-primary)' }}>
          {phase === 'runoff' ? `${label} — Tiebreaker` : label}
        </div>
        <div style={{ fontSize: 12, color: 'var(--color-text-tertiary)', whiteSpace: 'nowrap', marginLeft: 8 }}>
          {lockedCount} of {totalVoters} locked in
        </div>
      </div>

      {/* Live status strip — names visible, picks hidden */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
        {voters.map(v => {
          const didLockIn = lockedVoterIds.includes(v.id)
          return (
            <span
              key={v.id}
              style={{
                fontSize: 11, padding: '2px 8px', borderRadius: 99,
                background:   didLockIn ? 'var(--color-background-success)' : 'var(--color-background-tertiary)',
                color:        didLockIn ? 'var(--color-text-success)'       : 'var(--color-text-tertiary)',
                border:       didLockIn ? '0.5px solid var(--color-border-success)' : '0.5px solid var(--color-border-tertiary)',
                fontWeight:   didLockIn ? 500 : 400,
              }}
            >
              {v.name}
            </span>
          )
        })}
      </div>

      {/* Nomination pool */}
      {eligible && !isLockedIn && (
        <>
          <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)', marginBottom: 8 }}>
            {phase === 'runoff' ? 'It\'s a tie — vote again:' : 'Your nomination:'}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
            {activeNominees.map(n => {
              const selected = myNomineeId === n.id
              return (
                <button
                  key={n.id}
                  onClick={() => setSelection(selected ? null : { phase, id: n.id })}
                  style={{ ...btn(selected ? 'primary' : 'ghost'), textAlign: 'left', fontSize: 14, padding: '9px 13px' }}
                >
                  {selected ? '✓ ' : ''}{n.name}
                </button>
              )
            })}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              onClick={() => submit(myNomineeId)}
              disabled={!myNomineeId || submitting}
              style={{ ...btn('primary'), flex: 2, fontSize: 13, padding: '9px' }}
            >
              {submitting ? 'Locking in…' : 'Lock in'}
            </button>
            <button
              onClick={() => submit(null)}
              disabled={submitting}
              style={{ ...btn('ghost'), flex: 1, fontSize: 13, padding: '9px' }}
            >
              Abstain
            </button>
          </div>
        </>
      )}

      {/* Locked-in confirmation for the current player */}
      {isLockedIn && !resolved && (
        <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', textAlign: 'center', margin: '4px 0' }}>
          {myVote ? `You nominated ${myVote.nominee_name}.` : 'You abstained.'} Waiting for others…
        </p>
      )}

      {/* Host controls */}
      {isHost && (
        <button
          onClick={() => submit(null, true)}
          disabled={submitting}
          style={{ ...btn('ghost'), width: '100%', fontSize: 12, color: 'var(--color-text-tertiary)', marginTop: 10 }}
        >
          Close ballot early
        </button>
      )}
    </div>
  )
}

// Read-only result display shown after the award is resolved.
function VotingResult({ award, label }) {
  const recipientName = award.result.map(n => n.name).join(', ') || 'No nominations'
  const isCoAward = award.co_award

  return (
    <div style={{ padding: '14px 16px', background: 'var(--color-background-secondary)', borderRadius: 'var(--border-radius-lg)', border: '0.5px solid var(--color-border-success)' }}>
      <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--color-text-success)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6 }}>
        {isCoAward ? `${label} — co-award` : label}
      </div>
      <div style={{ fontSize: 16, fontWeight: 500, color: 'var(--color-text-primary)' }}>
        {recipientName}
      </div>

    </div>
  )
}
