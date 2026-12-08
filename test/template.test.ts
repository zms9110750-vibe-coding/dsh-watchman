import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { DEFAULT_SPIN_BLOCK_MESSAGE, DEFAULT_WATCHMAN_MESSAGE } from '../src/shared/config.js'
import { renderTemplate } from '../src/shared/template.js'

describe('renderTemplate', () => {
  it('replaces every known placeholder', () => {
    const template = '运行 {{elapsed}} 分钟，当前 {{running}} 个，失败 {{failed}} 个。'
    assert.equal(
      renderTemplate(template, { elapsed: 12, running: 3, failed: 2 }),
      '运行 12 分钟，当前 3 个，失败 2 个。',
    )
  })

  it('keeps an unknown placeholder verbatim', () => {
    assert.equal(renderTemplate('a {{unknown}} b', { elapsed: 1 }), 'a {{unknown}} b')
  })

  it('keeps a known placeholder literal when its value is absent', () => {
    assert.equal(renderTemplate('elapsed={{elapsed}}', {}), 'elapsed={{elapsed}}')
  })

  it('drops the whole line holding {{failed}} when the count is zero', () => {
    const template = ['第一行', '当前 {{running}} 个 ai 仍在执行。', '已失败 {{failed}} 个。', '', '最后一行'].join('\n')
    assert.equal(
      renderTemplate(template, { running: 2, failed: 0 }),
      ['第一行', '当前 2 个 ai 仍在执行。', '', '最后一行'].join('\n'),
    )
  })

  it('keeps and fills the failure line when the count is positive', () => {
    const template = ['当前 {{running}} 个 ai 仍在执行。', '已失败 {{failed}} 个。'].join('\n')
    assert.equal(
      renderTemplate(template, { running: 1, failed: 3 }),
      ['当前 1 个 ai 仍在执行。', '已失败 3 个。'].join('\n'),
    )
  })

  it('leaves a template without any failure placeholder unchanged', () => {
    assert.equal(renderTemplate('只有 {{running}}', { running: 1, failed: 0 }), '只有 1')
  })

  it('renders the runtime threshold into the spin-block template', () => {
    const text = renderTemplate(DEFAULT_SPIN_BLOCK_MESSAGE, { threshold: 9 })
    assert.match(text, /连续 9 轮目标轮次里/)
  })

  it('drops the failure line of the default watchman template at zero failures', () => {
    const text = renderTemplate(DEFAULT_WATCHMAN_MESSAGE, { elapsed: 5, running: 2, failed: 0 })
    assert.match(text, /已经运行了 5 分钟/)
    assert.match(text, /当前 2 个 ai 仍在执行。/)
    assert.doesNotMatch(text, /已失败/)
    // Removing the line must not leave a blank line behind.
    assert.ok(!text.includes('\n\n已失败'))
  })

  it('keeps the failure line of the default watchman template otherwise', () => {
    const text = renderTemplate(DEFAULT_WATCHMAN_MESSAGE, { elapsed: 5, running: 1, failed: 2 })
    assert.match(text, /已失败 2 个。/)
  })
})
