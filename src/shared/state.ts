/**
 * In-memory bookkeeping shared by both entries: the per-parent subagent table
 * and the consecutive no-progress counter. Nothing here persists — the design
 * explicitly refuses storage, so every value dies with the process.
 *
 * @module @local/dsh-watchman/shared/state
 */

/** One observed subagent residency. */
export interface ChildRecord {
  /** Residency epoch identity carried by the event pair. */
  runId: string
  /** Whether the child is still working. */
  state: 'running' | 'ended'
  /** Terminal reason reported by `subagent/end`. */
  stopReason?: string
  /** Whether `stopReason` counts as a failure. */
  failed: boolean
}

/** One parent session's watch batch. */
export interface WatchBucket {
  /** Creation time of the batch's first child. */
  firstChildAt: number
  /** Every child seen during this batch, keyed by child session id. */
  children: Map<string, ChildRecord>
}

/**
 * Decide whether a terminal stop reason counts as a failure.
 *
 * `completed` and `aborted` are ordinary outcomes; `error`, `max-tokens` and
 * `refusal` are failures; an unknown reason is treated as unfinished rather
 * than silently successful, because the stop-reason map is merge-extensible.
 * @param stopReason - terminal reason reported by `subagent/end`.
 * @returns whether the child failed.
 */
export function isFailedStopReason(stopReason: string): boolean {
  switch (stopReason) {
    case 'completed':
    case 'aborted':
      return false
    case 'error':
    case 'max-tokens':
    case 'refusal':
      return true
    default:
      return true
  }
}

/**
 * Count the batch's live and failed children.
 * @param bucket - batch to inspect.
 * @returns running and failed counts.
 */
export function tally(bucket: WatchBucket): { running: number; failed: number } {
  let running = 0
  let failed = 0
  for (const child of bucket.children.values()) {
    if (child.state === 'running') running += 1
    if (child.failed) failed += 1
  }
  return { running, failed }
}

/** What one agent did during one turn. */
export interface TurnFlags {
  /** Any claimed message of this turn came from the goal driver. */
  sawGoal: boolean
  /** Any claimed message of this turn was a watchman notice. */
  sawWatchman: boolean
  /** At least one tool call was dispatched during this turn. */
  usedTool: boolean
  /** The turn errored, so it is neither progress nor the absence of it. */
  errored: boolean
}

/** Per-agent no-progress counter. */
export interface SpinState {
  /** Consecutive goal turns that dispatched no tool call. */
  consecutive: number
  /** Flags of the turn currently running. */
  turn: TurnFlags
}

/** A fresh per-agent record. */
export function createSpinState(): SpinState {
  return { consecutive: 0, turn: { sawGoal: false, sawWatchman: false, usedTool: false, errored: false } }
}

/**
 * Settle one finished turn against the threshold.
 *
 * An errored turn is invalid evidence: it neither adds to nor clears the streak,
 * because the error may hide either a tool call or a spin. A goal turn without a
 * dispatched tool call extends the streak; a goal turn with one clears it; a turn
 * that is neither goal-driven nor a watchman notice clears it, while a watchman
 * turn leaves it untouched. Reaching the threshold consumes the streak before
 * the caller tries to block, so a refused block is never retried for the same
 * streak.
 * @param state - per-agent counter, mutated in place.
 * @param threshold - configured threshold; `0` disables counting.
 * @returns whether the caller should attempt one block.
 */
export function settleTurn(state: SpinState, threshold: number): boolean {
  if (state.turn.errored) return false

  if (threshold <= 0) {
    state.consecutive = 0
    return false
  }

  if (state.turn.sawGoal) {
    state.consecutive = state.turn.usedTool ? 0 : state.consecutive + 1
  } else if (!state.turn.sawWatchman) {
    state.consecutive = 0
  }

  if (state.consecutive >= threshold) {
    state.consecutive = 0
    return true
  }
  return false
}

/** Clear the turn flags after a turn settled or a new turn started. */
export function resetTurn(state: SpinState): void {
  state.turn.sawGoal = false
  state.turn.sawWatchman = false
  state.turn.usedTool = false
  state.turn.errored = false
}

/**
 * Pick the interval in force for one parent session.
 * @param overrides - per-session runtime overrides.
 * @param sessionId - session the reminder batch belongs to.
 * @param fallback - configured interval.
 * @returns the session's override when present, otherwise the configured value.
 */
export function intervalMinutesFor<K>(
  overrides: ReadonlyMap<K, number>,
  sessionId: K,
  fallback: number,
): number {
  return overrides.get(sessionId) ?? fallback
}
