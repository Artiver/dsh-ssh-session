/**
 * Unit tests of the SSH client loader, which must hand the session a real
 * constructor whatever shape the module system gives the CommonJS package.
 * @module dsh-ssh-session/test/ssh2-client
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadSsh2 } from '../lib/ssh2-client.js'
import { ssh2Directory } from './fake-host.mjs'

test('the SSH client loads as a constructor from a named node_modules directory', async () => {
  const module = await loadSsh2([ssh2Directory()])
  assert.equal(typeof module.Client, 'function')
})

test('the SSH client loads as a constructor through a bare import', async () => {
  const module = await loadSsh2()
  assert.equal(typeof module.Client, 'function')
})
