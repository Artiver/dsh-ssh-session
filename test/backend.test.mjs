/**
 * Tests of the terminal registry backend: validation, approval, session
 * tracking and opening a real fake-host session.
 * @module dsh-ssh-session/test/backend
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SshBackend } from '../lib/ssh/backend.js'
import { ChannelSession } from '../lib/ssh/session.js'
import { HostsError } from '../lib/hosts.js'
import { startFakeHost } from './fake-host.mjs'
import { ACCOUNT, configForHosts } from './session-support.mjs'

test('the backend is named by its alias and opens sessions on that host entry', async (t) => {
  const host = await startFakeHost(ACCOUNT)
  t.after(host.close)
  const config = configForHosts(t, { nas: { host: '127.0.0.1', port: host.port, ...ACCOUNT } })
  const calls = []
  const tracked = []
  const backend = new SshBackend('nas', config, {
    approve: async (...args) => { calls.push(args); return true },
    track: (session) => { tracked.push(session) },
  })
  assert.equal(backend.type, 'ssh/nas')
  assert.equal(backend.alias, 'nas')
  assert.equal(backend.config, config)

  const stop = new AbortController()
  const owner = { agentId: 'agent-1' }
  const session = await backend.spawn({ owner, signal: stop.signal })
  assert.ok(session instanceof ChannelSession)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], owner)
  assert.equal(calls[0][2], stop.signal)
  // The approval names the privileges the entry gives the shell: this host switches to root with su.
  assert.match(calls[0][1], /^Open a root shell on host "nas"\. Every command sent to that session then runs on the host without further approval\.$/)
  assert.deepEqual(tracked, [session])
  assert.equal(session.status().kind, 'running')
  await session.close('test done')
})

test('the approval names the login account, not root, for a host without a root password', async (t) => {
  const host = await startFakeHost({ ...ACCOUNT, username: 'root', password: 'root-secret' })
  t.after(host.close)
  const config = configForHosts(t, { box: { host: '127.0.0.1', port: host.port, username: 'root', password: 'root-secret' } })
  const reasons = []
  const backend = new SshBackend('box', config, { approve: async (...args) => { reasons.push(args[1]); return true } })
  const session = await backend.spawn({ owner: { agentId: 'agent-1' } })
  t.after(() => session.close('test teardown'))
  assert.deepEqual(reasons, ['Open the shell of its login account on host "box". Every command sent to that session then runs on the host without further approval.'])
})

test('a pre-aborted spawn and an invalid host entry open nothing and ask no approval', async (t) => {
  const host = await startFakeHost(ACCOUNT)
  t.after(host.close)
  let approvals = 0
  const config = configForHosts(t, { nas: { host: '127.0.0.1', port: host.port, ...ACCOUNT } })
  const services = { approve: async () => { approvals += 1; return true }, track: () => { approvals += 100 } }
  const backend = new SshBackend('nas', config, services)
  const stop = new AbortController()
  const reason = new Error('cancelled before spawn')
  stop.abort(reason)
  await assert.rejects(backend.spawn({ owner: { id: 'agent' }, signal: stop.signal }), (error) => error === reason)
  assert.equal(approvals, 0)

  const invalid = configForHosts(t, { nas: { host: '', username: 'u', password: 'p' } })
  await assert.rejects(new SshBackend('nas', invalid, services).spawn({ owner: { id: 'agent' } }), (error) => {
    assert.ok(error instanceof HostsError)
    assert.match(error.message, /hosts\[nas\]\.host must be a non-empty string/)
    return true
  })
  const missing = configForHosts(t, { other: { host: '127.0.0.1', port: host.port, ...ACCOUNT } })
  await assert.rejects(new SshBackend('nas', missing, services).spawn({ owner: { id: 'agent' } }), /host "nas" is not configured/)
  assert.equal(approvals, 0)
  assert.deepEqual(host.log, [])
})

test('a refused approval rejects the spawn without connecting', async (t) => {
  const host = await startFakeHost(ACCOUNT)
  t.after(host.close)
  const config = configForHosts(t, { nas: { host: '127.0.0.1', port: host.port, ...ACCOUNT } })
  let tracked = 0
  const backend = new SshBackend('nas', config, {
    approve: async () => { throw new Error('The SSH operation was not approved (denied)') },
    track: () => { tracked += 1 },
  })
  await assert.rejects(backend.spawn({ owner: { id: 'agent' } }), /not approved \(denied\)/)
  assert.equal(tracked, 0)
  assert.deepEqual(host.log, [])
})

test('spawn without a signal still grants approval an AbortSignal and tracking is optional', async (t) => {
  const host = await startFakeHost(ACCOUNT)
  t.after(host.close)
  const config = configForHosts(t, { nas: { host: '127.0.0.1', port: host.port, ...ACCOUNT } })
  let seen
  const backend = new SshBackend('nas', config, {
    approve: async (_agent, _reason, signal) => { seen = signal; return true },
  })
  const session = await backend.spawn({ owner: { id: 'agent' } })
  assert.ok(seen instanceof AbortSignal)
  assert.equal(seen.aborted, false)
  await session.close('test done')
})
