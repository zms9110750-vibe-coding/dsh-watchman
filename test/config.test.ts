import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { Volatile } from '@deepseek-ai/cordis'

import {
  DEFAULT_SPIN_BLOCK_MESSAGE,
  DEFAULT_WATCHMAN_MESSAGE,
  spinBlockConfigSchema,
  watchmanConfigSchema,
} from '../src/shared/config.js'

describe('watchman config schema', () => {
  it('applies the documented defaults through volatile references', () => {
    const config = watchmanConfigSchema({}) as {
      intervalMinutes: Volatile<number>
      message: Volatile<string>
    }
    assert.equal(config.intervalMinutes.get(), 5)
    assert.equal(config.message.get(), DEFAULT_WATCHMAN_MESSAGE)
  })

  it('exposes every field as a volatile reference, never as a scalar', () => {
    const config = watchmanConfigSchema({}) as Record<string, unknown>
    for (const field of ['intervalMinutes', 'message']) {
      assert.equal(typeof (config[field] as { get?: unknown }).get, 'function', `${field} must be volatile`)
    }
  })

  it('rejects an empty message instead of mounting with a blank notice', () => {
    assert.throws(() => watchmanConfigSchema({ message: '' }))
  })

  it('rejects a non-integer or sub-one interval', () => {
    assert.throws(() => watchmanConfigSchema({ intervalMinutes: 1.5 }))
    assert.throws(() => watchmanConfigSchema({ intervalMinutes: 0 }))
  })
})

describe('spin-block config schema', () => {
  it('applies the documented defaults through volatile references', () => {
    const config = spinBlockConfigSchema({}) as {
      threshold: Volatile<number>
      message: Volatile<string>
    }
    assert.equal(config.threshold.get(), 6)
    assert.equal(config.message.get(), DEFAULT_SPIN_BLOCK_MESSAGE)
  })

  it('accepts zero, which disables the entry', () => {
    const config = spinBlockConfigSchema({ threshold: 0 }) as { threshold: Volatile<number> }
    assert.equal(config.threshold.get(), 0)
  })

  it('rejects a negative or non-integer threshold', () => {
    assert.throws(() => spinBlockConfigSchema({ threshold: -1 }))
    assert.throws(() => spinBlockConfigSchema({ threshold: 2.5 }))
  })

  it('rejects an empty message', () => {
    assert.throws(() => spinBlockConfigSchema({ message: '' }))
  })
})
