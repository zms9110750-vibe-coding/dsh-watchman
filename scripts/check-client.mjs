/**
 * Verify the built client bundle before it can be shipped.
 *
 * Checks the module-loader envelope (first statement, exact package id, factory
 * shape), the packaging purity rule (no runtime import of a Harness client
 * package, no bare ESM import), and that the bundle exports `apply`.
 *
 * @module scripts/check-client
 */

import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const code = readFileSync('lib/client.js', 'utf8')
const firstLine = code.split('\n', 1)[0] ?? ''
const problems = []

if (!firstLine.startsWith('window.__ModuleLoader__.load(')) {
  problems.push('first line must start with "window.__ModuleLoader__.load("')
}
if (!firstLine.includes(`id: ${JSON.stringify(pkg.name)}`)) {
  problems.push(`bundle id must equal package.json name (${pkg.name})`)
}
if (!code.includes('factory: (require) =>')) {
  problems.push('bundle must expose "factory: (require) =>"')
}
if (!/return module\.exports;/.test(code)) {
  problems.push('factory must return module.exports')
}
if (/require\(\s*['"]@deepseek-ai\//.test(code)) {
  problems.push('bundle requires a Harness client package at runtime (purity gate)')
}
if (/^\s*(import|export)\s/m.test(code)) {
  problems.push('bundle contains a bare ESM statement instead of CommonJS')
}
if (!/\bexports\.apply\s*=/.test(code)) {
  problems.push('bundle does not export apply')
}
if (!/\bexports\.inject\s*=/.test(code)) {
  problems.push('bundle does not export inject')
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`check-client: ${problem}`)
  process.exit(1)
}
console.log(`check-client: ok (${Buffer.byteLength(code)} bytes, id=${pkg.name})`)
