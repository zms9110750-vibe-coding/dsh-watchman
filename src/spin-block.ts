/**
 * spin-block entry: block a goal that keeps being asked to advance while
 * dispatching no tool call at all.
 *
 * Counting rules (see the design's 空转判定): a goal turn that dispatched
 * nothing extends the streak, a goal turn that dispatched something clears it,
 * a watchman notice turn is ignored, and every other turn clears it. An errored
 * turn is neither progress nor its absence, so it leaves the streak unchanged.
 * A turn is a whole `idle ⇄ running` interval: `agent/pre-step` fires once per
 * step, so the goal flag accumulates across the turn's steps and is settled once
 * at `agent/status → idle`.
 *
 * Blocking happens exactly once per streak: reaching the threshold consumes the
 * counter before the block is attempted, so a refused or failed block is not
 * retried until the streak fills again.
 *
 * @module @local/dsh-watchman/spin-block
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentRegistry } from '@deepseek-ai/dsh-agent'
import type { GoalView } from '@deepseek-ai/dsh-goal'
import type { SessionId } from '@deepseek-ai/dsh-session'

import { spinBlockConfigSchema, type SpinBlockConfig } from './shared/config.js'
import { deliverNotice, type Warn } from './shared/message.js'
import { createSpinState, resetTurn, settleTurn, type SpinState } from './shared/state.js'
import { renderTemplate } from './shared/template.js'

/** Plugin display name. */
export const name = 'spin-block'

/** Services the entry cannot run without. */
export const inject = ['goals', 'tools']

/** Loader-validated configuration. */
export const Config = spinBlockConfigSchema

/**
 * Block a goal that stopped making progress, once per streak.
 * @param ctx - plugin context.
 * @param config - validated entry configuration.
 */
export function apply(ctx: Context, config: SpinBlockConfig): void {
  const warn: Warn = (message) => ctx.logger.warn(message)

  /** Per-agent counters keyed by the agent's session id. */
  const states = new Map<SessionId, SpinState>()

  const stateOf = (agent: Agent): SpinState => {
    const id = agent.session.id
    let state = states.get(id)
    if (state === undefined) {
      state = createSpinState()
      states.set(id, state)
    }
    return state
  }

  /**
   * Attempt the single block allowed by this streak, then tell the model why
   * automatic continuation stopped. A goal that is already paused, blocked or
   * complete is left alone. The threshold is the value settled this turn, so
   * the reason and the notice always quote the same round count.
   */
  const blockGoal = (agent: Agent, threshold: number): void => {
    const view: GoalView | undefined = ctx.goals.get(agent)
    if (view === undefined || view.phase !== 'active') return

    try {
      ctx.goals.block(
        agent,
        { id: view.id, revision: view.revision },
        {
          code: 'no-progress',
          message: `连续 ${threshold} 轮目标轮次没有发起任何工具调用`,
        },
      )
    } catch (error) {
      warn(`spin-block: block failed: ${String(error)}`)
      return
    }

    deliverNotice(warn, agent, {
      kind: 'spin-block',
      summary: '目标因连续空转被阻塞',
      text: renderTemplate(config.message.get(), { threshold }),
    })
  }

  // Accumulate what the turn did. A waterfall listener that owns no decision
  // must always return next().
  ctx.on('agent/pre-step', async (payload, next) => {
    try {
      const state = stateOf(payload.agent)
      for (const message of payload.messages) {
        const kind = message.source.kind
        if (kind === 'goal') state.turn.sawGoal = true
        if (kind === 'watchman') state.turn.sawWatchman = true
      }
    } catch (error) {
      warn(`spin-block: pre-step bookkeeping failed: ${String(error)}`)
    }
    return next()
  })

  // Any dispatched call counts as progress, even when the tool then fails or a
  // guard denies it. `exec.agent` is optional, so the live initiator is the
  // fallback; with neither, the call cannot be attributed and is ignored.
  ctx.on('tools/execute', (exec, next) => {
    try {
      const registry = ctx.get('agents') as AgentRegistry | undefined
      const agent = exec.agent ?? registry?.currentInitiator()
      if (agent !== undefined) stateOf(agent).turn.usedTool = true
    } catch (error) {
      warn(`spin-block: tool bookkeeping failed: ${String(error)}`)
    }
    return next()
  })

  // A new turn starts: whatever flags the previous turn left behind are stale.
  ctx.on('agent/status', (payload) => {
    const state = states.get(payload.agent.session.id)
    if (state === undefined) return
    if (payload.status === 'running') {
      resetTurn(state)
      return
    }
    try {
      const threshold = config.threshold.get()
      const shouldBlock = settleTurn(state, threshold)
      resetTurn(state)
      if (shouldBlock) blockGoal(payload.agent, threshold)
    } catch (error) {
      warn(`spin-block: settlement failed: ${String(error)}`)
    }
  })

  // An errored turn is invalid evidence: mark it so the idle settlement neither
  // counts it as spin nor clears an existing streak.
  ctx.on('agent/error', (payload) => {
    try {
      const state = states.get(payload.agent.session.id)
      if (state !== undefined) state.turn.errored = true
    } catch (error) {
      warn(`spin-block: error bookkeeping failed: ${String(error)}`)
    }
  })

  ctx.on('agent/disposed', (payload) => {
    states.delete(payload.agent.session.id)
  })
}
