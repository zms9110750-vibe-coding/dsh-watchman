/**
 * watchman entry: while one batch of subagents keeps running, inject one
 * reminder into the parent session every `intervalMinutes`.
 *
 * The entry only reacts to the two public subagent lifecycle events. All state
 * is process-local: a restart neither restores a batch nor scans sessions.
 * Reminders are delivered exactly like a subagent report — one user message
 * with the `watchman` source, handed to `agent.followup`, which queues its own
 * follow-up turn (see `shared/message.ts`).
 *
 * @module @local/dsh-watchman/watchman
 */

import type { Context } from '@deepseek-ai/cordis'
// Type-only: loads the timer plugin's Context augmentation (`ctx.interval`).
// The service itself is provided by the Host, not by this bundle.
import type {} from '@deepseek-ai/cordis-plugin-timer'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SubagentRunEndInfo, SubagentRunInfo } from '@deepseek-ai/dsh-subagent'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

import { watchmanConfigSchema, type WatchmanConfig } from './shared/config.js'
import { deliverNotice, type Warn } from './shared/message.js'
import {
  intervalMinutesFor,
  isFailedStopReason,
  tally,
  type WatchBucket,
  type ChildRecord,
} from './shared/state.js'
import { renderTemplate } from './shared/template.js'

/** Plugin display name. */
export const name = 'watchman'

/** Services the entry cannot run without. */
export const inject = ['agents', 'timer', 'subagents']

/** Loader-validated configuration. */
export const Config = watchmanConfigSchema

/** One parent session's batch plus its live timer disposer. */
interface Batch {
  bucket: WatchBucket
  /** Disposes the interval currently armed for this batch. */
  stop: () => void
}

/**
 * Watch batches and remind the parent session on a fixed cadence.
 * @param ctx - plugin context.
 * @param config - validated entry configuration.
 */
export function apply(ctx: Context, config: WatchmanConfig): void {
  const warn: Warn = (message) => ctx.logger.warn(message)

  /** Live batches keyed by the parent session they belong to. */
  const batches = new Map<SessionId, Batch>()

  /**
   * Runtime interval overrides keyed by the session that asked for them. Memory
   * only: the next process start falls back to the configured value.
   */
  const overrides = new Map<SessionId, number>()

  const intervalMs = (parentId: SessionId): number =>
    intervalMinutesFor(overrides, parentId, config.intervalMinutes.get()) * 60_000

  const agentOf = (sessionId: SessionId): Agent | undefined => ctx.agents.get(sessionId)

  /**
   * Arm one interval tick for a batch. The timer is re-armed after each tick
   * with the then-current interval, so a runtime override applies from the next
   * round and never reshuffles the round already running.
   */
  const arm = (parentId: SessionId): void => {
    const batch = batches.get(parentId)
    if (batch === undefined) return
    batch.stop = ctx.interval(() => {
      const live = batches.get(parentId)
      if (live === undefined) return
      live.stop()
      tick(parentId)
    }, intervalMs(parentId))
  }

  /** Render and deliver one periodic reminder, then re-arm. */
  const tick = (parentId: SessionId): void => {
    try {
      const batch = batches.get(parentId)
      if (batch === undefined) return
      const { running, failed } = tally(batch.bucket)
      const elapsed = Math.floor((Date.now() - batch.bucket.firstChildAt) / 60_000)
      deliverNotice(warn, agentOf(parentId), {
        kind: 'watchman',
        summary: `首个子 ai 已运行 ${elapsed} 分钟`,
        text: renderTemplate(config.message.get(), { elapsed, running, failed }),
      })
    } catch (error) {
      warn(`watchman: reminder failed: ${String(error)}`)
    } finally {
      arm(parentId)
    }
  }

  /** Add one child to a batch, creating and arming the batch on first sight. */
  const recordStart = (info: SubagentRunInfo): void => {
    const existing = batches.get(info.parentSessionId)
    if (existing !== undefined) {
      // A new residency epoch for a known parent: record it, keep the batch clock.
      existing.bucket.children.set(info.id, {
        runId: info.runId,
        state: 'running',
        failed: false,
      })
      return
    }

    const child: ChildRecord = { runId: info.runId, state: 'running', failed: false }
    const bucket: WatchBucket = {
      firstChildAt: Date.now(),
      children: new Map([[info.id, child]]),
    }
    batches.set(info.parentSessionId, { bucket, stop: () => {} })
    arm(info.parentSessionId)
  }

  /** Settle one child; close the batch (and report its failure) when it was the last. */
  const recordEnd = (info: SubagentRunEndInfo): void => {
    const batch = batches.get(info.parentSessionId)
    if (batch === undefined) return
    const child = batch.bucket.children.get(info.id)
    // Without a matching start (the entry was enabled mid-run) the event is ignored.
    if (child === undefined) return

    child.state = 'ended'
    child.stopReason = info.stopReason
    child.failed = isFailedStopReason(info.stopReason)

    if (tally(batch.bucket).running > 0) return

    const { failed } = tally(batch.bucket)
    const elapsed = Math.floor((Date.now() - batch.bucket.firstChildAt) / 60_000)
    batch.stop()
    batches.delete(info.parentSessionId)

    if (!child.failed) return
    deliverNotice(warn, agentOf(info.parentSessionId), {
      kind: 'watchman',
      summary: `子 ai 失败，首个子 ai 已运行 ${elapsed} 分钟`,
      text: renderTemplate(config.message.get(), { elapsed, running: 0, failed }),
    })
  }

  ctx.on('subagent/start', (info) => {
    try {
      recordStart(info)
    } catch (error) {
      warn(`watchman: subagent/start failed: ${String(error)}`)
    }
  })

  ctx.on('subagent/end', (info) => {
    try {
      recordEnd(info)
    } catch (error) {
      warn(`watchman: subagent/end failed: ${String(error)}`)
    }
  })

  // A session's override is session state; dropping it with the agent keeps the
  // map from outliving the session it describes.
  ctx.on('agent/disposed', (payload) => {
    overrides.delete(payload.agent.session.id)
  })

  /** Session-scoped, memory-only interval override offered to the model. */
  const setIntervalTool: ToolDefinition = {
    name: 'set_watchman_interval',
    description: '修改本会话的更夫提醒间隔。只影响本次运行的内存状态，不写配置、不重排正在跑的计时器。',
    parameters: {
      type: 'object',
      properties: {
        minutes: { type: 'integer', description: '新的间隔分钟数，最小 1。' },
      },
      required: ['minutes'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          intervalMinutes: { type: 'integer', description: '生效的间隔分钟数。' },
        },
        required: ['intervalMinutes'],
        additionalProperties: false,
      },
      render: (_args, value) => {
        const minutes = (value as { intervalMinutes: number }).intervalMinutes
        return [{ type: 'text', text: `更夫间隔已设为 ${minutes} 分钟（仅本会话内存，下一轮计时起生效）。` }]
      },
    },
    execute: async (args) => {
      const minutes = (args as { minutes?: unknown }).minutes
      if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1) {
        throw new Error('minutes 必须是大于等于 1 的整数')
      }
      const caller = ctx.agents.currentInitiator()
      if (caller === undefined) {
        throw new Error('无法确定调用者会话，间隔未修改')
      }
      overrides.set(caller.session.id, minutes)
      return { intervalMinutes: minutes }
    },
  }

  // `tools` is not in this entry's inject list, so the tool rides an optional
  // sub-context: the entry stays active in a profile without the tool registry.
  ctx.inject(['tools'], (toolsCtx) => {
    toolsCtx.effect(() => toolsCtx.tools.register(setIntervalTool))
  })
}
