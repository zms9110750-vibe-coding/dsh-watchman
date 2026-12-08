/**
 * Minimal fake Context for entry-level tests.
 *
 * It implements exactly the surface the two entries touch — event registration,
 * the repeating timer, the optional sub-context, the logger, and the agent/goal
 * services — so a test can drive the real event flow without a Host.
 *
 * Two rules keep these tests honest:
 * - Timers are asserted by "exactly one live interval with the expected delay",
 *   never by call count: `arm()` disposes the old interval and registers a new
 *   one on every tick.
 * - `agent/status → running` resets the entry's turn flags (production does this
 *   so a stale `errored` flag cannot leak into the next turn). Tests therefore
 *   emit only `agent/pre-step`, `tools/execute`, `agent/error` and
 *   `agent/status → idle` — emitting `running` would silently clear the goal
 *   flag and turn a spin case into a no-op.
 *
 * @module test/context-stub
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context, Volatile, VolatileSnapshot } from '@deepseek-ai/cordis'
import type { GoalBlockReason, GoalRef, GoalView } from '@deepseek-ai/dsh-goal'
import type { ContentBlock, UserMessage } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

/** One recorded event listener. */
export type Listener = (payload: unknown, next: () => unknown) => unknown

/** One recorded repeating timer. */
export interface StubInterval {
  /** Delay the entry requested, in milliseconds. */
  readonly delay: number
  /** Callback the entry wants called on each tick. */
  readonly callback: () => void
  /** Whether the entry disposed this interval. */
  disposed: boolean
  /** Disposer handed to the entry. */
  dispose(): void
}

/** A fake agent that records everything delivered to it. */
export interface StubAgent {
  readonly session: { readonly id: string }
  /** Messages handed to `followup`, in order. */
  readonly deliveries: UserMessage[]
  /** When true, `followup` throws instead of recording. */
  throwOnFollowup: boolean
  followup(message: UserMessage): void
}

/** One recorded `goals.block` call. */
export interface RecordedBlock {
  readonly agent: unknown
  readonly ref: GoalRef
  readonly reason: GoalBlockReason
}

/** Create one fake agent whose `followup` records messages. */
export function createAgent(sessionId: string): StubAgent {
  const agent: StubAgent = {
    session: { id: sessionId },
    deliveries: [],
    throwOnFollowup: false,
    followup(message: UserMessage): void {
      if (agent.throwOnFollowup) throw new Error('followup failed')
      agent.deliveries.push(message)
    },
  }
  return agent
}

/** Present a fake agent as the real Agent type at the emit boundary. */
export function asAgent(agent: StubAgent): Agent {
  return agent as unknown as Agent
}

/** Build one frozen goal view, so a test cannot mutate it after emitting. */
export function createGoal(overrides: Partial<GoalView> = {}): GoalView {
  return Object.freeze({
    id: 'goal-1',
    revision: 7,
    objective: 'ship the feature',
    phase: 'active',
    activation: 'armed',
    maxGoalRounds: 10,
    roundsStarted: 2,
    createdAt: 1_000,
    updatedAt: 2_000,
    ...overrides,
  }) as unknown as GoalView
}

/** Text of one message, concatenating its text blocks. */
export function textOf(message: UserMessage): string {
  return message.content
    .map((block: ContentBlock) => (block.type === 'text' ? block.text : ''))
    .join('')
}

/**
 * A volatile config reference plus a test-only `set`, used to simulate the
 * Loader committing a settings change into the running reference.
 */
export type MutableVolatile<T> = Volatile<T> & { set(next: T): void }

/**
 * Build a mutable volatile config reference, shaped like the one a validated
 * volatile schema hands to `apply`.
 * @param value - initial value.
 * @returns the reference plus a test-only `set`.
 */
export function volatileOf<T>(value: T): MutableVolatile<T> {
  let current = value
  return {
    get: (): VolatileSnapshot<T> => current as VolatileSnapshot<T>,
    set: (next: T): void => { current = next },
  }
}

/**
 * Run a callback with `Date.now` replaced by a test-controlled clock.
 * @param read - returns the current fake time in epoch milliseconds.
 * @param run - body to execute under the fake clock.
 * @returns whatever `run` returns.
 */
export function withClock<T>(read: () => number, run: () => T): T {
  const real = Date.now
  Date.now = () => read()
  try {
    return run()
  } finally {
    Date.now = real
  }
}

/** A fake Cordis Context exposing only what the entries use. */
export class FakeContext {
  /** Event name → listeners in registration order. */
  readonly listeners = new Map<string, Listener[]>()
  /** Every repeating timer the entry registered, in registration order. */
  readonly intervals: StubInterval[] = []
  /** Everything the entry logged through `logger.warn`. */
  readonly warnings: string[] = []
  /** Every tool definition the entry registered. */
  readonly toolDefinitions: ToolDefinition[] = []
  /** Live agents the entry may resolve through `ctx.agents.get`. */
  readonly agentIndex = new Map<string, StubAgent>()
  /** Every `goals.block` call, in order. */
  readonly blocks: RecordedBlock[] = []
  /** The current goal returned by `goals.get`; `undefined` means no goal. */
  goal: GoalView | undefined
  /** The agent returned by `agents.currentInitiator()`. */
  currentInitiator: StubAgent | undefined
  /** When set, `goals.block` throws this value. */
  blockError: unknown

  /** The agent registry service, exposing both lookups the entries use. */
  readonly agents = {
    get: (sessionId: string): StubAgent | undefined => this.agentIndex.get(sessionId),
    currentInitiator: (): StubAgent | undefined => this.currentInitiator,
  }

  /** Record one listener and return its disposer. */
  on(name: string, listener: Listener): () => void {
    const list = this.listeners.get(name) ?? []
    list.push(listener)
    this.listeners.set(name, list)
    return () => {
      const index = list.indexOf(listener)
      if (index >= 0) list.splice(index, 1)
    }
  }

  /**
   * Dispatch one event through its listeners, chaining `next()` in order so a
   * waterfall listener's return value can be asserted.
   *
   * Bookkeeping runs synchronously: the async `agent/pre-step` listener has no
   * `await` before it records its flags. `emit` still returns the listener's
   * value, so a caller that asserts a waterfall decision must `await` it.
   */
  emit(name: string, payload: unknown): unknown {
    const list = this.listeners.get(name) ?? []
    const run = (index: number): unknown => {
      const listener = list[index]
      if (listener === undefined) return undefined
      return listener(payload, () => run(index + 1))
    }
    return run(0)
  }

  /** Record one repeating timer and return its disposer. */
  interval(callback: () => void, delay: number): () => void {
    let entry: StubInterval
    entry = {
      delay,
      callback,
      disposed: false,
      dispose: () => { entry.disposed = true },
    }
    this.intervals.push(entry)
    return entry.dispose
  }

  /** Run one recorded timer callback by its registration index. */
  fireAt(index: number): void {
    const entry = this.intervals[index]
    if (entry === undefined) throw new Error(`no interval recorded at index ${index}`)
    if (entry.disposed) throw new Error(`interval ${index} was already disposed`)
    entry.callback()
  }

  /** Live (not yet disposed) intervals, for "exactly one remains" assertions. */
  liveIntervals(): StubInterval[] {
    return this.intervals.filter((entry) => !entry.disposed)
  }

  /** Run the optional sub-context callback immediately with a fake child. */
  inject(_deps: string[], callback: (ctx: unknown) => void): void {
    const child = {
      effect: (execute: () => (() => void) | void): (() => void) => this.effect(execute),
      tools: {
        register: (definition: ToolDefinition): (() => void) => {
          this.toolDefinitions.push(definition)
          return () => {}
        },
      },
    }
    callback(child)
  }

  /** Run one effect body and keep its cleanup. */
  effect(execute: () => (() => void) | void): () => void {
    const cleanup = execute()
    return typeof cleanup === 'function' ? cleanup : () => {}
  }

  /** Service lookup used by `ctx.get('agents')`. */
  get(name: string): unknown {
    if (name !== 'agents') return undefined
    return this.agents
  }

  /** Logger sink. */
  readonly logger = {
    warn: (message: string): void => { this.warnings.push(message) },
  }

  /** Goal service used by the spin-block entry. */
  readonly goals = {
    get: (_agent: Agent): GoalView | undefined => this.goal,
    block: (agent: Agent, ref: GoalRef, reason: GoalBlockReason): GoalView => {
      if (this.blockError !== undefined) throw this.blockError
      this.blocks.push({ agent, ref, reason })
      return this.goal as GoalView
    },
  }
}

/** Build a fake context and cast it for `apply()`. */
export function createContext(): { ctx: FakeContext; asCtx: Context } {
  const ctx = new FakeContext()
  return { ctx, asCtx: ctx as unknown as Context }
}
