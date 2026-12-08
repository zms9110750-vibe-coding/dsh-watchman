/**
 * Wrap the compiled CommonJS client half into the module-loader bundle format.
 *
 * The browser loader executes `lib/client.js` as one statement that hands a
 * factory to `window.__ModuleLoader__.load`; the factory's `require` resolves
 * only platform modules (react, react/jsx-runtime, react-dom), so the client
 * sources stay in a single file with no relative imports.
 *
 * @module scripts/build-client
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const source = readFileSync('.client-build/index.js', 'utf8')

const bundle = `window.__ModuleLoader__.load({ id: ${JSON.stringify(pkg.name)}, factory: (require) => {
var module = { exports: {} }; var exports = module.exports;
${source}
return module.exports;
} });
`

mkdirSync('lib', { recursive: true })
writeFileSync('lib/client.js', bundle)
rmSync('.client-build', { recursive: true, force: true })
console.log(`build-client: lib/client.js for ${pkg.name} (${Buffer.byteLength(bundle)} bytes)`)
