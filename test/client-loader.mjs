/**
 * The browser's module loader as far as the browser half needs it in a test.
 * Every script of the package registers itself the way it does in the browser,
 * and `require.async` hands back a chunk's exports the way DSH does once the
 * chunk's script has run; a chunk receives another chunk through `require`.
 * @module dsh-ssh-session/test/client-loader
 */
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'

/** The scripts of the browser half: the entry `client.js` and a chunk beside it, `client.<name>.js`. */
export const CLIENT_SCRIPT = /^client(?:\.[a-z-]+)?\.js$/

/**
 * Run every script of the browser half against a React of the test's choosing.
 * @param React - what `require('react')` returns.
 * @returns the plugin the entry registers; `chunk(file, react)`, which returns
 *   the exports of one chunk by its file name, such as `client.hosts-model.js`,
 *   drawn with the given React and its own chunks likewise; and `scripts`, what
 *   each script registered: its `id`, its `chunk` name and the chunks it `deps` on.
 */
export async function loadClient(React) {
  const registrations = new Map()
  globalThis.window = { __ModuleLoader__: { load: (registration) => registrations.set(registration.chunk ?? '', registration) } }
  const directory = new URL('../', import.meta.url)
  for (const file of (await readdir(directory)).filter((name) => CLIENT_SCRIPT.test(name)).sort()) {
    await import(new URL(file, directory))
  }
  /** The exports made so far, by the React they were made with and then by script. */
  const loaded = new WeakMap()
  /**
   * Run one registered factory against a React.
   * @param file - a chunk's file name, or an empty string for the entry.
   * @param react - the React its components are drawn with.
   */
  function chunk(file, react = React) {
    let exports = loaded.get(react)
    if (exports === undefined) loaded.set(react, (exports = new Map()))
    if (!exports.has(file)) {
      const registration = registrations.get(file)
      assert.ok(registration !== undefined, `${file || 'client.js'} did not register`)
      /** The `require` a factory receives: React from the module table, and the chunks of this package. */
      const require = (specifier) => (specifier === 'react' ? react : chunk(specifier.slice(2), react))
      require.async = async (specifier) => chunk(specifier.slice(2), react)
      exports.set(file, registration.factory(require))
    }
    return exports.get(file)
  }
  const scripts = [...registrations.values()].map(({ id, chunk, deps }) => ({ id, chunk, deps }))
  return { plugin: chunk(''), chunk, scripts }
}
