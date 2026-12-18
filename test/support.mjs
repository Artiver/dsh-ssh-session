/**
 * Helpers the route and file tests share.
 *
 * The Host routes are registered on a Web connection that keeps one route per
 * path, and a host file's revision is a digest of its content, so the tests
 * that exercise either need the same small fakes. One copy keeps the fakes
 * from drifting apart.
 * @module dsh-ssh-session/test/support
 */
import assert from 'node:assert/strict'
import { utimesSync, writeFileSync } from 'node:fs'
import { EditorError } from '../lib/editor-http.js'

/** Modification times move forward by a growing offset, so no two writes in the tests share one. */
let offset = 0

/**
 * A modification time later than that of any earlier write.
 * @returns the time.
 */
export function nextWriteTime() {
  return new Date(Date.now() + (offset += 60_000))
}

/**
 * Write text to a file with a modification time later than that of any earlier write.
 * @param file - the file to write.
 * @param text - its content.
 */
export function writeLater(file, text) {
  writeFileSync(file, text)
  const time = nextWriteTime()
  utimesSync(file, time, time)
}

/** A Web connection that keeps the routes registered on it, one per path as the real one does. */
export function connection() {
  const routes = new Map()
  return {
    routes,
    fetch: {
      register: (route) => {
        if (routes.has(route.path)) throw new Error(`exact Fetch route "${route.path}" is already registered`)
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
  }
}

/** Call a registered route as the Web connection would. */
export const call = (route, init = {}) => route.fetch(new Request(`http://127.0.0.1${route.path}`, init))

/** A POST body as a form or the dialog sends it. */
export const posted = (value) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) })

/** What a refusal comes to, or nothing when the operation succeeded. */
export function refusalOf(operation) {
  try {
    operation()
    return undefined
  } catch (error) {
    assert.ok(error instanceof EditorError, `expected an EditorError, got ${error}`)
    return { status: error.status, body: error.body }
  }
}
