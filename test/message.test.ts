import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { Agent } from '@deepseek-ai/dsh-agent'

import { createNotice, deliverNotice } from '../src/shared/message.js'

describe('createNotice', () => {
  it('carries the watchman source, a notice form and the body text', () => {
    const message = createNotice({
      kind: 'watchman',
      summary: '首个子 ai 已运行 5 分钟',
      text: '正文',
    })
    assert.equal(message.role, 'user')
    assert.deepEqual(message.source, {
      kind: 'watchman',
      form: 'notice',
      summary: '首个子 ai 已运行 5 分钟',
    })
    assert.deepEqual(message.content, [{ type: 'text', text: '正文' }])
    assert.equal(typeof message.id, 'string')
  })

  it('carries the spin-block source for blocked goals', () => {
    const message = createNotice({
      kind: 'spin-block',
      summary: '目标因连续空转被阻塞',
      text: '正文',
    })
    assert.equal(message.source.kind, 'spin-block')
    assert.equal(message.source.form, 'notice')
  })
})

describe('deliverNotice', () => {
  it('hands the message to agent.followup', () => {
    const seen: string[] = []
    const agent = {
      followup: (message: { id: string }) => { seen.push(message.id) },
    } as unknown as Agent

    deliverNotice(() => {}, agent, { kind: 'watchman', summary: 's', text: 't' })
    assert.equal(seen.length, 1)
  })

  it('warns instead of throwing when no agent is live', () => {
    const warnings: string[] = []
    deliverNotice((line) => warnings.push(line), undefined, {
      kind: 'watchman',
      summary: 's',
      text: 't',
    })
    assert.equal(warnings.length, 1)
    assert.match(warnings[0]!, /not live/)
  })

  it('contains a throwing followup', () => {
    const warnings: string[] = []
    const agent = {
      followup: () => { throw new Error('boom') },
    } as unknown as Agent

    deliverNotice((line) => warnings.push(line), agent, {
      kind: 'spin-block',
      summary: 's',
      text: 't',
    })
    assert.equal(warnings.length, 1)
    assert.match(warnings[0]!, /followup failed: Error: boom/)
  })
})
