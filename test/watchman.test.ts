import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { SubagentRunEndInfo, SubagentRunInfo } from '@deepseek-ai/dsh-subagent'

import { apply } from '../src/watchman.js'
import { DEFAULT_WATCHMAN_MESSAGE } from '../src/shared/config.js'
import {
  asAgent,
  createAgent,
  createContext,
  textOf,
  volatileOf,
  withClock,
  type FakeContext,
  type MutableVolatile,
  type StubAgent,
} from './context-stub.js'

const MINUTE = 60_000

/** Config for one applied entry, with mutable volatile fields. */
function watchmanConfig(intervalMinutes = 5): {
  intervalMinutes: MutableVolatile<number>
  message: MutableVolatile<string>
} {
  return {
    intervalMinutes: volatileOf(intervalMinutes),
    message: volatileOf(DEFAULT_WATCHMAN_MESSAGE),
  }
}

type StubConfig = ReturnType<typeof watchmanConfig>

function startInfo(parentSessionId: string, id: string): SubagentRunInfo {
  return {
    runId: `run-${id}`,
    provider: 'spawn',
    parentSessionId,
    id,
    local: true,
  } as unknown as SubagentRunInfo
}

function endInfo(parentSessionId: string, id: string, stopReason: string): SubagentRunEndInfo {
  return {
    ...startInfo(parentSessionId, id),
    stopReason,
  } as unknown as SubagentRunEndInfo
}

/** Fake context with the entry applied and one parent agent registered. */
function setup(parentSessionId = 'parent-1'): {
  ctx: FakeContext
  agent: StubAgent
  config: StubConfig
} {
  const { ctx, asCtx } = createContext()
  const agent = createAgent(parentSessionId)
  ctx.agentIndex.set(parentSessionId, agent)
  const config = watchmanConfig()
  apply(asCtx, config)
  return { ctx, agent, config }
}

describe('watchman entry wiring', () => {
  it('arms exactly one interval when the first child of a batch starts', () => {
    const { ctx } = setup()
    assert.equal(ctx.liveIntervals().length, 0)

    ctx.emit('subagent/start', startInfo('parent-1', 'child-1'))

    const live = ctx.liveIntervals()
    assert.equal(live.length, 1)
    assert.equal(live[0]!.delay, 5 * MINUTE)
  })

  it('does not arm a second interval for another child of the same batch', () => {
    const { ctx } = setup()
    ctx.emit('subagent/start', startInfo('parent-1', 'child-1'))
    ctx.emit('subagent/start', startInfo('parent-1', 'child-2'))

    assert.equal(ctx.liveIntervals().length, 1)
  })

  it('keeps one interval per parent session', () => {
    const { ctx } = setup()
    ctx.agentIndex.set('parent-2', createAgent('parent-2'))

    ctx.emit('subagent/start', startInfo('parent-1', 'child-1'))
    ctx.emit('subagent/start', startInfo('parent-2', 'child-2'))

    assert.equal(ctx.liveIntervals().length, 2)
  })

  it('delivers a watchman notice with elapsed, running and failure counts rendered', () => {
    const { ctx, agent } = setup()
    let now = 1_000_000

    withClock(() => now, () => {
      ctx.emit('subagent/start', startInfo('parent-1', 'child-1'))
      ctx.emit('subagent/start', startInfo('parent-1', 'child-2'))
      now += 12 * MINUTE
      ctx.fireAt(0)
    })

    assert.equal(agent.deliveries.length, 1)
    const message = agent.deliveries[0]!
    assert.equal(message.role, 'user')
    assert.equal(message.source.kind, 'watchman')

    const text = textOf(message)
    assert.match(text, /已经运行了 12 分钟/)
    assert.match(text, /当前 2 个 ai 仍在执行/)
    assert.doesNotMatch(text, /\{\{/)
    // No child failed, so the failure line is gone entirely.
    assert.doesNotMatch(text, /已失败/)
  })

  it('keeps the timer running while a sibling is still working', () => {
    const { ctx, agent } = setup()
    ctx.emit('subagent/start', startInfo('parent-1', 'child-1'))
    ctx.emit('subagent/start', startInfo('parent-1', 'child-2'))

    ctx.emit('subagent/end', endInfo('parent-1', 'child-1', 'completed'))

    assert.equal(ctx.liveIntervals().length, 1)
    assert.equal(ctx.liveIntervals()[0]!.disposed, false)
    assert.equal(agent.deliveries.length, 0)
  })

  it('disposes the timer when the batch ends successfully and stays silent', () => {
    const { ctx, agent } = setup()
    ctx.emit('subagent/start', startInfo('parent-1', 'child-1'))

    ctx.emit('subagent/end', endInfo('parent-1', 'child-1', 'completed'))

    assert.equal(ctx.liveIntervals().length, 0)
    assert.equal(agent.deliveries.length, 0)
  })

  it('injects one extra notice when the last child failed', () => {
    const { ctx, agent } = setup()
    ctx.emit('subagent/start', startInfo('parent-1', 'child-1'))
    ctx.emit('subagent/start', startInfo('parent-1', 'child-2'))
    ctx.emit('subagent/end', endInfo('parent-1', 'child-1', 'completed'))
    assert.equal(agent.deliveries.length, 0)

    ctx.emit('subagent/end', endInfo('parent-1', 'child-2', 'error'))

    assert.equal(agent.deliveries.length, 1)
    const text = textOf(agent.deliveries[0]!)
    assert.match(text, /当前 0 个 ai 仍在执行/)
    assert.match(text, /已失败 1 个。/)
    assert.doesNotMatch(text, /\{\{/)
    assert.equal(ctx.liveIntervals().length, 0)
  })

  it('does not resend after a failed child when the batch already closed', () => {
    const { ctx, agent } = setup()
    ctx.emit('subagent/start', startInfo('parent-1', 'child-1'))
    ctx.emit('subagent/end', endInfo('parent-1', 'child-1', 'aborted'))

    assert.equal(agent.deliveries.length, 0)
  })

  it('contains a throwing followup and warns instead of propagating', () => {
    const { ctx, agent } = setup()
    agent.throwOnFollowup = true
    let now = 1_000_000

    withClock(() => now, () => {
      ctx.emit('subagent/start', startInfo('parent-1', 'child-1'))
      now += 5 * MINUTE
      assert.doesNotThrow(() => { ctx.fireAt(0) })
    })

    assert.equal(agent.deliveries.length, 0)
    assert.equal(ctx.warnings.length, 1)
    assert.match(ctx.warnings[0]!, /followup failed: Error: followup failed/)
  })

  it('ignores an end without a matching start', () => {
    const { ctx, agent } = setup()

    ctx.emit('subagent/end', endInfo('parent-1', 'ghost', 'error'))

    assert.equal(agent.deliveries.length, 0)
    assert.equal(ctx.liveIntervals().length, 0)
  })
})

describe('watchman interval override', () => {
  it('uses the session override from the next arm onwards', async () => {
    const { ctx, agent } = setup()
    const tool = ctx.toolDefinitions[0]
    assert.equal(tool?.name, 'set_watchman_interval')
    let now = 1_000_000

    withClock(() => now, () => {
      ctx.emit('subagent/start', startInfo('parent-1', 'child-1'))
    })
    assert.equal(ctx.liveIntervals()[0]!.delay, 5 * MINUTE)

    ctx.currentInitiator = agent
    const value = await tool!.execute({ minutes: 2 }, {} as never)
    assert.deepEqual(value, { intervalMinutes: 2 })
    // The running timer is not reshuffled.
    assert.equal(ctx.liveIntervals()[0]!.delay, 5 * MINUTE)

    now += 5 * MINUTE
    withClock(() => now, () => { ctx.fireAt(0) })

    const live = ctx.liveIntervals()
    assert.equal(live.length, 1)
    assert.equal(live[0]!.delay, 2 * MINUTE)
  })

  it('keeps the override scoped to the session that set it', async () => {
    const { ctx, agent } = setup()
    const other = createAgent('parent-2')
    ctx.agentIndex.set('parent-2', other)
    const tool = ctx.toolDefinitions[0]!
    let now = 1_000_000

    withClock(() => now, () => {
      ctx.emit('subagent/start', startInfo('parent-1', 'child-1'))
      ctx.emit('subagent/start', startInfo('parent-2', 'child-2'))
    })
    assert.equal(ctx.liveIntervals().length, 2)

    ctx.currentInitiator = agent
    await tool.execute({ minutes: 2 }, {} as never)

    now += 5 * MINUTE
    withClock(() => now, () => { ctx.fireAt(0) })

    const delays = ctx.liveIntervals().map((entry) => entry.delay).sort((a, b) => a - b)
    assert.deepEqual(delays, [2 * MINUTE, 5 * MINUTE])
    assert.equal(ctx.liveIntervals().filter((entry) => entry.delay === 5 * MINUTE).length, 1)
  })

  it('rejects an invalid interval without changing the override', async () => {
    const { ctx, agent } = setup()
    const tool = ctx.toolDefinitions[0]!
    ctx.currentInitiator = agent

    await assert.rejects(tool.execute({ minutes: 0 }, {} as never))
    await assert.rejects(tool.execute({ minutes: 1.5 }, {} as never))
    await assert.rejects(tool.execute({}, {} as never))
  })

  it('refuses to apply an override without a calling session', async () => {
    const { ctx } = setup()
    const tool = ctx.toolDefinitions[0]!
    ctx.currentInitiator = undefined

    await assert.rejects(tool.execute({ minutes: 2 }, {} as never), /无法确定调用者会话/)
  })
})

describe('watchman live configuration', () => {
  it('applies a volatile commit to the next arm without remounting the plugin', () => {
    const { ctx, agent, config } = setup()
    let now = 1_000_000

    withClock(() => now, () => {
      ctx.emit('subagent/start', startInfo('parent-1', 'child-1'))
    })
    const armed = ctx.liveIntervals()[0]!
    assert.equal(armed.delay, 5 * MINUTE)
    const listenersBefore = ctx.listeners.get('subagent/start')!.length

    // The Loader commits a volatile-only change into the running reference:
    // no remount, no re-apply, the same plugin instance keeps its timer.
    config.intervalMinutes.set(3)

    // The round already armed keeps the old delay.
    assert.equal(armed.disposed, false)
    assert.equal(armed.delay, 5 * MINUTE)

    now += 5 * MINUTE
    withClock(() => now, () => { ctx.fireAt(0) })

    const live = ctx.liveIntervals()
    assert.equal(live.length, 1)
    assert.equal(live[0]!.delay, 3 * MINUTE)
    assert.notEqual(live[0], armed, 'the arm must be a fresh interval, not the old one')
    // A remount would have registered a second listener; none happened.
    assert.equal(ctx.listeners.get('subagent/start')!.length, listenersBefore)
    assert.equal(agent.deliveries.length, 1)
  })

  it('renders the message from the live reference', () => {
    const { ctx, agent, config } = setup()
    let now = 1_000_000
    config.message.set('【更夫】自定义：已跑 {{elapsed}} 分钟，{{running}} 个在跑。')

    withClock(() => now, () => {
      ctx.emit('subagent/start', startInfo('parent-1', 'child-1'))
      now += 4 * MINUTE
      ctx.fireAt(0)
    })

    assert.equal(textOf(agent.deliveries[0]!), '【更夫】自定义：已跑 4 分钟，1 个在跑。')
  })
})

describe('watchman agent resolution', () => {
  it('warns and drops the notice when the parent agent is not live', () => {
    const { ctx } = setup()
    ctx.agentIndex.clear()
    let now = 1_000_000

    withClock(() => now, () => {
      ctx.emit('subagent/start', startInfo('parent-1', 'child-1'))
      now += 5 * MINUTE
      ctx.fireAt(0)
    })

    assert.equal(ctx.warnings.length, 1)
    assert.match(ctx.warnings[0]!, /not live/)
  })

  it('forgets the session override when the agent is disposed', async () => {
    const { ctx, agent } = setup()
    const tool = ctx.toolDefinitions[0]!
    ctx.currentInitiator = agent
    await tool.execute({ minutes: 2 }, {} as never)

    ctx.emit('agent/disposed', { agent: asAgent(agent) })

    // A new batch for the same session falls back to the configured interval.
    let now = 1_000_000
    withClock(() => now, () => {
      ctx.emit('subagent/start', startInfo('parent-1', 'child-2'))
    })
    assert.equal(ctx.liveIntervals()[0]!.delay, 5 * MINUTE)
  })
})

