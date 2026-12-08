import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  createSpinState,
  isFailedStopReason,
  resetTurn,
  settleTurn,
  tally,
  type SpinState,
  type WatchBucket,
} from '../src/shared/state.js'

describe('isFailedStopReason', () => {
  const table: Array<[string, boolean]> = [
    ['completed', false],
    ['aborted', false],
    ['error', true],
    ['max-tokens', true],
    ['refusal', true],
    // Unknown reasons are unfinished work, never a silent success.
    ['some-future-reason', true],
    ['', true],
  ]

  for (const [stopReason, expected] of table) {
    it(`treats ${JSON.stringify(stopReason)} as failed=${expected}`, () => {
      assert.equal(isFailedStopReason(stopReason), expected)
    })
  }
})

describe('tally', () => {
  const bucket = (): WatchBucket => ({
    firstChildAt: 0,
    children: new Map([
      ['a', { runId: 'a', state: 'running', failed: false }],
      ['b', { runId: 'b', state: 'running', failed: false }],
      ['c', { runId: 'c', state: 'ended', stopReason: 'error', failed: true }],
      ['d', { runId: 'd', state: 'ended', stopReason: 'completed', failed: false }],
    ]),
  })

  it('counts running and failed children independently', () => {
    assert.deepEqual(tally(bucket()), { running: 2, failed: 1 })
  })

  it('reports zero for an empty batch', () => {
    assert.deepEqual(tally({ firstChildAt: 0, children: new Map() }), { running: 0, failed: 0 })
  })
})

/** Mark the turn flags of one simulated turn. */
function turn(state: SpinState, sawGoal: boolean, sawWatchman: boolean, usedTool: boolean): void {
  state.turn.sawGoal = sawGoal
  state.turn.sawWatchman = sawWatchman
  state.turn.usedTool = usedTool
}

describe('settleTurn', () => {
  it('blocks only after the configured number of goal turns without a tool call', () => {
    const state = createSpinState()
    for (let round = 1; round < 6; round += 1) {
      turn(state, true, false, false)
      assert.equal(settleTurn(state, 6), false, `round ${round} must not block`)
    }
    turn(state, true, false, false)
    assert.equal(settleTurn(state, 6), true)
    // Reaching the threshold consumes the streak.
    assert.equal(state.consecutive, 0)
  })

  it('clears the streak on a goal turn that dispatched a tool', () => {
    const state = createSpinState()
    turn(state, true, false, false)
    settleTurn(state, 6)
    settleTurn(state, 6)
    assert.equal(state.consecutive, 2)

    turn(state, true, false, true)
    settleTurn(state, 6)
    assert.equal(state.consecutive, 0)
  })

  it('clears the streak on a turn that is neither goal-driven nor a watchman notice', () => {
    const state = createSpinState()
    turn(state, true, false, false)
    settleTurn(state, 6)
    assert.equal(state.consecutive, 1)

    turn(state, false, false, false)
    settleTurn(state, 6)
    assert.equal(state.consecutive, 0)
  })

  it('leaves the streak untouched on a watchman notice turn', () => {
    const state = createSpinState()
    turn(state, true, false, false)
    settleTurn(state, 6)
    settleTurn(state, 6)
    assert.equal(state.consecutive, 2)

    turn(state, false, true, false)
    settleTurn(state, 6)
    assert.equal(state.consecutive, 2)
  })

  it('ignores everything when the threshold is zero', () => {
    const state = createSpinState()
    for (let round = 0; round < 20; round += 1) {
      turn(state, true, false, false)
      assert.equal(settleTurn(state, 0), false)
      assert.equal(state.consecutive, 0)
    }
  })

  it('requires a fresh streak after a block', () => {
    const state = createSpinState()
    turn(state, true, false, false)
    settleTurn(state, 1)
    assert.equal(state.consecutive, 0)

    // The goal turn after the block is no longer "without a tool call" until
    // the next one fills the streak again.
    turn(state, true, false, true)
    assert.equal(settleTurn(state, 1), false)
    assert.equal(state.consecutive, 0)
  })
})

describe('resetTurn', () => {
  it('clears every turn flag but keeps the streak', () => {
    const state = createSpinState()
    state.consecutive = 4
    turn(state, true, true, true)
    resetTurn(state)
    assert.deepEqual(state.turn, { sawGoal: false, sawWatchman: false, usedTool: false })
    assert.equal(state.consecutive, 4)
  })
})
