import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  DEFAULT_SPIN_BLOCK_MESSAGE,
  DEFAULT_WATCHMAN_MESSAGE,
  spinBlockConfigSchema,
  watchmanConfigSchema,
} from '../src/shared/config.js'

describe('watchman config schema', () => {
  it('applies the documented defaults', () => {
    const config = watchmanConfigSchema({}) as { intervalMinutes: number; message: string }
    assert.equal(config.intervalMinutes, 5)
    assert.equal(config.message, DEFAULT_WATCHMAN_MESSAGE)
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
  it('applies the documented defaults', () => {
    const config = spinBlockConfigSchema({}) as { threshold: number; message: string }
    assert.equal(config.threshold, 6)
    assert.equal(config.message, DEFAULT_SPIN_BLOCK_MESSAGE)
  })

  it('accepts zero, which disables the entry', () => {
    assert.equal((spinBlockConfigSchema({ threshold: 0 }) as { threshold: number }).threshold, 0)
  })

  it('rejects a negative or non-integer threshold', () => {
    assert.throws(() => spinBlockConfigSchema({ threshold: -1 }))
    assert.throws(() => spinBlockConfigSchema({ threshold: 2.5 }))
  })

  it('rejects an empty message', () => {
    assert.throws(() => spinBlockConfigSchema({ message: '' }))
  })
})
