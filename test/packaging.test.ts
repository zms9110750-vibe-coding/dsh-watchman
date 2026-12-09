import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

/** Package root, resolved from the compiled test location (`lib-test/test`). */
const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const pkg = JSON.parse(readFileSync(`${ROOT}package.json`, 'utf8')) as {
  main?: string
  types?: string
  exports: Record<string, { types?: string; default?: string } | string>
  files: string[]
  dsh: { bundle: { patch: string }; client: { platform: string; inject: string[] } }
}
const patch = readFileSync(`${ROOT}cordis.patch.yml`, 'utf8')

describe('packaging contract', () => {
  it('points the package root at the watchman entry', () => {
    assert.equal(pkg.main, './lib/watchman.js')
    assert.equal(pkg.types, './lib/watchman.d.ts')
    assert.deepEqual(pkg.exports['.'], {
      types: './lib/watchman.d.ts',
      default: './lib/watchman.js',
    })
    // The root and the explicit subpath are the same artifact.
    assert.deepEqual(pkg.exports['.'], pkg.exports['./watchman'])
  })

  it('keeps the two functional subpath entries intact', () => {
    assert.deepEqual(pkg.exports['./watchman'], {
      types: './lib/watchman.d.ts',
      default: './lib/watchman.js',
    })
    assert.deepEqual(pkg.exports['./spin-block'], {
      types: './lib/spin-block.d.ts',
      default: './lib/spin-block.js',
    })
  })

  it('declares exactly two rows, with the watchman row on the package root', () => {
    const rows = patch.match(/^\s+- id: /gm) ?? []
    assert.equal(rows.length, 2)
    assert.doesNotMatch(patch, /watchman-client/)
    // The root-name row is what makes the browser half discoverable.
    assert.match(patch, /- id: watchman\n\s+name: '@local\/dsh-watchman'\n/)
    assert.match(patch, /- id: spin-block\n\s+name: '@local\/dsh-watchman\/spin-block'/)
  })

  it('advertises the browser half', () => {
    assert.equal(pkg.dsh.client.platform, 'web')
    assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-locale'))
    assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-settings'))
  })

  it('ships the built client bundle', () => {
    assert.ok(pkg.files.includes('lib/client.js'))
  })

  it('registers one configuration page per row, keyed by package and row id', () => {
    const client = readFileSync(`${ROOT}client/index.tsx`, 'utf8')
    assert.match(client, /name: 'plugins\.row\.config'/)
    // Key form: `<package name>#<row id>`, one per profile entry.
    assert.match(client, /`\$\{BUNDLE_KEY\}#\$\{WATCHMAN_ENTRY\}`/)
    assert.match(client, /`\$\{BUNDLE_KEY\}#\$\{SPIN_ENTRY\}`/)
    // The bundle-level seat was the wrong layer: configuration belongs to a row.
    assert.doesNotMatch(client, /plugins\.bundle\.config/)
    // Earlier wrong seats must not come back either.
    assert.doesNotMatch(client, /settings\.plugins\.tab/)
  })
})
