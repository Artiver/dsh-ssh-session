/**
 * Tests of the dedicated SSH connection each transfer opens: success,
 * cancellation before and during the connection, cancellation during an
 * action, and errors passed through without a connection leak.
 * @module dsh-ssh-session/test/transfer-client
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { withTransferClient } from '../lib/transfer/client.js'
import { loadEntry } from '../lib/hosts.js'
import { startFakeHost } from './fake-host.mjs'
import { startFakeSocks } from './fake-socks.mjs'
import { ACCOUNT, configForHosts } from './session-support.mjs'

/** A host entry and config for a local fake host. */
async function fixture(t, extra = {}) {
  const host = await startFakeHost(ACCOUNT)
  t.after(host.close)
  const config = configForHosts(t, {
    nas: { host: '127.0.0.1', port: host.port, ...ACCOUNT, ...extra },
  })
  return { host, config, entry: loadEntry(config.hostsFile, 'nas') }
}

test('withTransferClient runs an action on a connected client and returns its result', async (t) => {
  const { host, config, entry } = await fixture(t)
  let connected
  const result = await withTransferClient(config, entry, undefined, async (client) => {
    connected = client
    return 'done'
  })
  assert.equal(result, 'done')
  assert.equal(typeof connected.exec, 'function')
  // The connection was authenticated as the login account, never through su.
  assert.ok(host.log.some(([kind, method, accepted]) => kind === 'authentication' && method === 'password' && accepted === 'accepted'))
  assert.equal(host.log.some(([kind]) => kind === 'exec' || kind === 'su'), false)
})

test('an action error is passed through unchanged when the transfer was not cancelled', async (t) => {
  const { host, config, entry } = await fixture(t)
  const failure = new Error('remote protocol failed')
  await assert.rejects(withTransferClient(config, entry, new AbortController().signal, async () => { throw failure }), (error) => error === failure)
  assert.ok(host.log.length > 0)
})

test('a pre-aborted transfer rejects with its reason before connecting', async (t) => {
  const { host, config, entry } = await fixture(t)
  const stop = new AbortController()
  const reason = new Error('already cancelled')
  stop.abort(reason)
  let called = false
  await assert.rejects(withTransferClient(config, entry, stop.signal, async () => { called = true }), (error) => error === reason)
  assert.equal(called, false)
  assert.deepEqual(host.log, [])
})

test('cancelling during the proxy hop rejects with the abort reason and never connects', async (t) => {
  const host = await startFakeHost(ACCOUNT)
  t.after(host.close)
  const proxy = await startFakeSocks({ silent: true })
  t.after(proxy.close)
  const config = configForHosts(t, {
    nas: {
      host: 'nas.test', port: host.port, ...ACCOUNT,
      proxy: { host: '127.0.0.1', port: proxy.port },
    },
  })
  const entry = loadEntry(config.hostsFile, 'nas')
  const stop = new AbortController()
  const reason = new Error('proxy attempt cancelled')
  let called = false
  const pending = withTransferClient(config, entry, stop.signal, async () => { called = true })
  setTimeout(() => stop.abort(reason), 30)
  await assert.rejects(pending, (error) => error === reason)
  assert.equal(called, false)
  assert.deepEqual(host.log, [])
})

test('cancelling while an action is pending ends the connection and rejects with the reason', async (t) => {
  const { config, entry } = await fixture(t)
  const stop = new AbortController()
  const reason = new Error('cancelled mid-action')
  let client
  const pending = withTransferClient(config, entry, stop.signal, (connected) => {
    client = connected
    return new Promise((resolve, reject) => {
      connected.once('close', () => reject(new Error('connection closed')))
    })
  })
  const deadline = Date.now() + 5_000
  while (client === undefined && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.ok(client !== undefined)
  stop.abort(reason)
  await assert.rejects(pending, (error) => error === reason)
})

test('a connection failure without cancellation is reported without credentials', async (t) => {
  const server = net.createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  const config = configForHosts(t, {
    nas: { host: '127.0.0.1', port, username: 'ubuntu', password: 'secret-password' },
  })
  const entry = loadEntry(config.hostsFile, 'nas')
  let called = false
  await assert.rejects(withTransferClient(config, entry, undefined, async () => { called = true }), (error) => {
    assert.match(error.message, /^cannot connect to the host \(/)
    assert.ok(!error.message.includes('secret-password'))
    return true
  })
  assert.equal(called, false)
})
