import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { GoalView } from '@deepseek-ai/dsh-goal'
import type { UserMessage } from '@deepseek-ai/dsh-llm'

import { apply } from '../src/spin-block.js'
import { DEFAULT_SPIN_BLOCK_MESSAGE } from '../src/shared/config.js'
import {
  asAgent,
  createAgent,
  createContext,
  createGoal,
  textOf,
  volatileOf,
  type FakeContext,
  type MutableVolatile,
  type StubAgent,
} from './context-stub.js'

/** Config for one applied entry, with mutable volatile fields. */
function spinConfig(threshold = 3): {
  threshold: MutableVolatile<number>
  message: MutableVolatile<string>
} {
  return {
    threshold: volatileOf(threshold),
    message: volatileOf(DEFAULT_SPIN_BLOCK_MESSAGE),
  }
}

type StubConfig = ReturnType<typeof spinConfig>

function setup(options: { goal?: GoalView | undefined; threshold?: number } = {}): {
  ctx: FakeContext
  agent: StubAgent
  config: StubConfig
} {
  const { ctx, asCtx } = createContext()
  const agent = createAgent('session-1')
  ctx.agentIndex.set('session-1', agent)
  ctx.goal = 'goal' in options ? options.goal : createGoal()
  const config = spinConfig(options.threshold ?? 3)
  apply(asCtx, config)
  return { ctx, agent, config }
}

function message(kind: 'goal' | 'watchman'): UserMessage {
  return { source: { kind } } as unknown as UserMessage
}

/** Feed one step's claimed messages into the entry. */
function step(ctx: FakeContext, agent: StubAgent, kind: 'goal' | 'watchman'): void {
  ctx.emit('agent/pre-step', { agent: asAgent(agent), messages: [message(kind)] })
}

/** Close the turn so the entry settles its counters. */
function idle(ctx: FakeContext, agent: StubAgent): void {
  ctx.emit('agent/status', { agent: asAgent(agent), status: 'idle' })
}

/** One complete goal-driven turn that dispatched nothing. */
function silentGoalTurn(ctx: FakeContext, agent: StubAgent): void {
  step(ctx, agent, 'goal')
  idle(ctx, agent)
}

describe('spin-block entry wiring', () => {
  it('returns next() from both waterfall listeners', async () => {
    const { ctx, agent } = setup()
    const sentinel = Symbol('next')
    ctx.on('agent/pre-step', () => sentinel)
    ctx.on('tools/execute', () => sentinel)

    assert.equal(await ctx.emit('agent/pre-step', { agent: asAgent(agent), messages: [message('goal')] }), sentinel)
    assert.equal(await ctx.emit('tools/execute', { agent: asAgent(agent) }), sentinel)
  })

  it('blocks once after three goal turns without any tool call', () => {
    const { ctx, agent } = setup()

    silentGoalTurn(ctx, agent)
    silentGoalTurn(ctx, agent)
    assert.equal(ctx.blocks.length, 0, 'must not block before the threshold')

    silentGoalTurn(ctx, agent)

    assert.equal(ctx.blocks.length, 1)
    const block = ctx.blocks[0]!
    assert.equal(block.reason.code, 'no-progress')
    assert.deepEqual(block.ref, { id: ctx.goal!.id, revision: ctx.goal!.revision })
    assert.equal(block.reason.message, '连续 3 轮目标轮次没有发起任何工具调用')

    // The model is told why automatic continuation stopped.
    assert.equal(agent.deliveries.length, 1)
    const notice = agent.deliveries[0]!
    assert.equal(notice.source.kind, 'spin-block')
    assert.match(textOf(notice), /连续 3 轮目标轮次里/)
    assert.doesNotMatch(textOf(notice), /\{\{/)
  })

  it('does not re-block until another full streak accumulates', () => {
    const { ctx, agent } = setup()
    for (let round = 0; round < 3; round += 1) silentGoalTurn(ctx, agent)
    assert.equal(ctx.blocks.length, 1)

    silentGoalTurn(ctx, agent)
    silentGoalTurn(ctx, agent)
    assert.equal(ctx.blocks.length, 1, 'the streak must be consumed by the first block')

    silentGoalTurn(ctx, agent)
    assert.equal(ctx.blocks.length, 2, 'a second full streak blocks again')
  })

  it('clears the streak on a goal turn that dispatched a tool', () => {
    const { ctx, agent } = setup()

    step(ctx, agent, 'goal')
    ctx.emit('tools/execute', { agent: asAgent(agent) })
    idle(ctx, agent)

    silentGoalTurn(ctx, agent)
    silentGoalTurn(ctx, agent)
    assert.equal(ctx.blocks.length, 0, 'the streak must have restarted from zero')

    silentGoalTurn(ctx, agent)
    assert.equal(ctx.blocks.length, 1)
  })

  it('leaves the streak untouched on a watchman turn', () => {
    const { ctx, agent } = setup()
    silentGoalTurn(ctx, agent)
    silentGoalTurn(ctx, agent)

    step(ctx, agent, 'watchman')
    idle(ctx, agent)
    assert.equal(ctx.blocks.length, 0)

    silentGoalTurn(ctx, agent)
    assert.equal(ctx.blocks.length, 1, 'the two earlier spins must have been kept')
  })

  it('neither counts nor clears the streak on an errored turn', () => {
    const { ctx, agent } = setup()
    silentGoalTurn(ctx, agent)
    silentGoalTurn(ctx, agent)

    ctx.emit('agent/error', { agent: asAgent(agent), turn: 1, step: 1, error: new Error('boom') })
    idle(ctx, agent)
    assert.equal(ctx.blocks.length, 0, 'an errored turn is not spin evidence')

    silentGoalTurn(ctx, agent)
    assert.equal(ctx.blocks.length, 1, 'the streak must have survived the error')
  })

  it('never blocks when the threshold is zero', () => {
    const { ctx, agent } = setup({ threshold: 0 })
    for (let round = 0; round < 5; round += 1) silentGoalTurn(ctx, agent)

    assert.equal(ctx.blocks.length, 0)
    assert.equal(agent.deliveries.length, 0)
  })

  it('reads the threshold at settlement time, not from an apply-time snapshot', () => {
    const { ctx, agent, config } = setup({ threshold: 5 })
    silentGoalTurn(ctx, agent)
    silentGoalTurn(ctx, agent)
    assert.equal(ctx.blocks.length, 0, 'two spins are below the applied threshold')

    // A volatile-only settings change commits into the running reference.
    config.threshold.set(3)
    silentGoalTurn(ctx, agent)

    assert.equal(ctx.blocks.length, 1)
    assert.equal(ctx.blocks[0]!.reason.message, '连续 3 轮目标轮次没有发起任何工具调用')
    assert.match(textOf(agent.deliveries[0]!), /连续 3 轮/)
  })

  it('does nothing when the agent has no goal', () => {
    const { ctx, agent } = setup({ goal: undefined })
    for (let round = 0; round < 4; round += 1) silentGoalTurn(ctx, agent)

    assert.equal(ctx.blocks.length, 0)
    assert.equal(agent.deliveries.length, 0)
    assert.equal(ctx.warnings.length, 0)
  })

  it('does nothing when the goal is no longer active', () => {
    const { ctx, agent } = setup({ goal: createGoal({ phase: 'paused' }) })
    for (let round = 0; round < 4; round += 1) silentGoalTurn(ctx, agent)

    assert.equal(ctx.blocks.length, 0)
  })

  it('attributes a tool call through the live initiator when exec.agent is absent', () => {
    const { ctx, agent } = setup()
    ctx.currentInitiator = agent

    step(ctx, agent, 'goal')
    ctx.emit('tools/execute', {})
    idle(ctx, agent)

    silentGoalTurn(ctx, agent)
    silentGoalTurn(ctx, agent)
    assert.equal(ctx.blocks.length, 0, 'the fallback path must have cleared the streak')

    silentGoalTurn(ctx, agent)
    assert.equal(ctx.blocks.length, 1)
  })

  it('ignores a tool call it cannot attribute', () => {
    const { ctx, agent } = setup()
    ctx.currentInitiator = undefined

    for (let round = 0; round < 3; round += 1) {
      step(ctx, agent, 'goal')
      ctx.emit('tools/execute', {})
      idle(ctx, agent)
    }

    assert.equal(ctx.blocks.length, 1, 'unattributable calls must not count as progress')
  })

  it('warns and keeps the streak consumed when block fails', () => {
    const { ctx, agent } = setup()
    ctx.blockError = new Error('policy denied')

    silentGoalTurn(ctx, agent)
    silentGoalTurn(ctx, agent)
    silentGoalTurn(ctx, agent)

    assert.equal(ctx.blocks.length, 0)
    assert.equal(agent.deliveries.length, 0)
    assert.equal(ctx.warnings.length, 1)
    assert.match(ctx.warnings[0]!, /block failed: Error: policy denied/)

    // The failed attempt consumed the streak: three fresh spins are needed.
    silentGoalTurn(ctx, agent)
    silentGoalTurn(ctx, agent)
    assert.equal(ctx.warnings.length, 1)
    silentGoalTurn(ctx, agent)
    assert.equal(ctx.warnings.length, 2)
  })

  it('forgets per-session state when the agent is disposed', () => {
    const { ctx, agent } = setup()
    silentGoalTurn(ctx, agent)
    silentGoalTurn(ctx, agent)

    ctx.emit('agent/disposed', { agent: asAgent(agent) })
    silentGoalTurn(ctx, agent)
    assert.equal(ctx.blocks.length, 0, 'the streak must restart at zero after disposal')

    silentGoalTurn(ctx, agent)
    silentGoalTurn(ctx, agent)
    assert.equal(ctx.blocks.length, 1)
  })
})

