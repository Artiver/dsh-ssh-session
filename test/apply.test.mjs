/**
 * Tests of the plugin's registration: the backends follow the host file, and the
 * model guidance survives a broken one.
 * @module dsh-ssh-session/test/apply
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, resolveConfig } from '../index.js'
import { startFakeHost } from './fake-host.mjs'
import { ACCOUNT } from './session-support.mjs'
import { writeLater } from './support.mjs'

const ENTRY = { host: '10.0.0.5', username: 'ubuntu', password: 'login-secret', rootPassword: 'root-secret' }

/** The host file with one valid entry per alias. */
function hostTable(aliases) {
  return JSON.stringify({ hosts: Object.fromEntries(aliases.map((alias) => [alias, ENTRY])) })
}

/**
 * A plugin context that records what the plugin registers. A `connection` is
 * served only when the test passes one, as in a profile with the Web GUI.
 */
function harness(t, { connection, approval } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-apply-'))
  const state = { backends: [], tools: [], sections: [], warnings: [], effects: [], injections: [] }
  t.after(() => {
    for (const dispose of state.effects.splice(0)) dispose?.()
    rmSync(directory, { recursive: true, force: true })
  })
  const ctx = {
    logger: { warn: (message) => state.warnings.push(message) },
    get: (service) => (service === 'approval' ? approval : undefined),
    effect: (setup) => {
      const dispose = setup()
      state.effects.push(dispose)
      return dispose
    },
    // A requested service runs its callback only where the test serves it.
    inject: (services, callback) => {
      state.injections.push(services)
      if (services.every((service) => ctx[service] !== undefined)) callback(ctx)
    },
    terminals: {
      registerBackend: (backend) => {
        state.backends.push(backend)
        return () => {
          const index = state.backends.indexOf(backend)
          if (index >= 0) state.backends.splice(index, 1)
        }
      },
    },
    tools: {
      register: (tool) => {
        state.tools.push(tool)
        return () => {
          const index = state.tools.indexOf(tool)
          if (index >= 0) state.tools.splice(index, 1)
        }
      },
    },
    workingDirectory: {
      ensure: async () => directory,
      host: () => undefined,
    },
    systemPrompt: {
      getSectionOrder: () => 1710,
      section: (definition) => {
        state.sections.push(definition)
        return () => {}
      },
    },
    ...(connection === undefined ? {} : { connection }),
  }
  const config = { hostsFile: join(directory, 'hosts.json'), knownHostsFile: join(directory, 'known-hosts.json') }
  return { ctx, config, state }
}

/** @param state - what a harness recorded. @returns the registered backend types. */
const types = (state) => state.backends.map((backend) => backend.type)

/** @param state - what a harness recorded. @returns the guidance resolved for the next model step. */
const guidanceNow = (state) => state.sections[0].text()

/** @param state - what a harness recorded. @returns the registered transfer tools. */
const toolNames = (state) => state.tools.map((tool) => tool.name).sort()

test('the host file is checked on demand, and on a timer only when one is configured', async (t) => {
  assert.equal(resolveConfig({}).hostsRescanMs, 0)
  const { ctx, config, state } = harness(t)
  apply(ctx, config)
  assert.deepEqual(types(state), [])
  writeLater(config.hostsFile, hostTable(['nas']))
  // Nothing polls: the file is read when the guidance is resolved.
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.deepEqual(types(state), [])
  guidanceNow(state)
  assert.deepEqual(types(state), ['ssh/nas'])

  const timed = harness(t)
  apply(timed.ctx, { ...timed.config, hostsRescanMs: 20 })
  writeLater(timed.config.hostsFile, hostTable(['router']))
  const deadline = Date.now() + 5_000
  while (types(timed.state).length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.deepEqual(types(timed.state), ['ssh/router'])
})

test('the guidance is registered once and offers a host added after startup at the next model step', (t) => {
  const { ctx, config, state } = harness(t)
  writeLater(config.hostsFile, hostTable(['nas']))
  apply(ctx, config)
  assert.equal(state.sections.length, 1)
  assert.deepEqual(types(state), ['ssh/nas'])
  assert.match(guidanceNow(state), /Configured hosts: "ssh\/nas"\./)
  // The shell's privileges follow the host entry, which the model cannot see, so both cases are named.
  assert.match(guidanceNow(state), /as root or, when the host is configured without a root password, as its login account, and every command sent to it runs there without further approval\./)
  assert.match(guidanceNow(state), /A user message that mentions "\/ssh-<host>" means the configured host "ssh\/<host>"; operate on that host\./)
  // The transfer tool describes itself; the guidance names no transfer rule.
  assert.doesNotMatch(guidanceNow(state), /file_transfer/)
  const transfer = state.tools.find((tool) => tool.name === 'file_transfer')
  assert.match(transfer.parameters.properties.host.description, /ssh\/ types of terminal_open/)

  writeLater(config.hostsFile, hostTable(['nas', 'router']))
  assert.match(guidanceNow(state), /Configured hosts: "ssh\/nas", "ssh\/router"\./)
  assert.deepEqual(types(state), ['ssh/nas', 'ssh/router'])
  assert.equal(state.sections.length, 1)
})

test('a host removed from the file can no longer be opened', (t) => {
  const { ctx, config, state } = harness(t)
  writeLater(config.hostsFile, hostTable(['nas', 'router']))
  apply(ctx, config)
  writeLater(config.hostsFile, hostTable(['router']))
  assert.match(guidanceNow(state), /Configured hosts: "ssh\/router"\./)
  assert.deepEqual(types(state), ['ssh/router'])
})

test('a missing host file is not reported, and a broken one is logged once per change', (t) => {
  const { ctx, config, state } = harness(t)
  apply(ctx, config)
  assert.match(guidanceNow(state), /Configured hosts: none yet\./)
  guidanceNow(state)
  // No file yet is an installation with no hosts configured, not a problem.
  assert.deepEqual(state.warnings, [])

  writeLater(config.hostsFile, hostTable(['nas']))
  assert.match(guidanceNow(state), /Configured hosts: "ssh\/nas"\./)
  guidanceNow(state)
  assert.deepEqual(state.warnings, [])

  writeLater(config.hostsFile, '{"hosts": [')
  assert.match(guidanceNow(state), /Configured hosts: none yet\./)
  guidanceNow(state)
  assert.deepEqual(state.warnings, ['ssh-session: the SSH host file is not valid JSON; no SSH host can be opened until the file is fixed'])

  // Removing the file again is not a new problem either.
  rmSync(config.hostsFile)
  assert.match(guidanceNow(state), /Configured hosts: none yet\./)
  guidanceNow(state)
  assert.equal(state.warnings.length, 1)
})

test('an invalid entry is logged when it appears and not at every check', (t) => {
  const { ctx, config, state } = harness(t)
  writeLater(config.hostsFile, JSON.stringify({ hosts: { nas: ENTRY, broken: { ...ENTRY, password: '' } } }))
  apply(ctx, config)
  assert.deepEqual(types(state), ['ssh/nas'])
  assert.deepEqual(state.warnings, ['ssh-session: hosts[broken].password must be a non-empty string; that host cannot be opened'])
  guidanceNow(state)
  guidanceNow(state)
  assert.equal(state.warnings.length, 1)
})

test('the host-file editor is served where the Web connection is, and what it writes is registered at once', async (t) => {
  // Without the Web GUI the plugin asks for the connection and stays a backend only.
  const plain = harness(t)
  apply(plain.ctx, plain.config)
  assert.deepEqual(plain.state.injections, [['connection']])

  // The Web connection keeps one route per path, and refuses a second one on the same path.
  const routes = new Map()
  const connection = { fetch: { register: (route) => {
    if (routes.has(route.path)) throw new Error(`exact Fetch route "${route.path}" is already registered`)
    routes.set(route.path, route)
    return () => routes.delete(route.path)
  } } }
  const web = harness(t, { connection })
  apply(web.ctx, web.config)
  assert.deepEqual([...routes.keys()].sort(), [
    '/api/ssh-session.data',
    '/api/ssh-session.data.delete',
    '/api/ssh-session.hosts',
    '/api/ssh-session.hosts.template',
    '/api/ssh-session.hosts.test',
    '/api/ssh-session.hosts.text',
    '/api/ssh-session.hosts.trust',
  ])

  const saved = await routes.get('/api/ssh-session.hosts').fetch(new Request('http://127.0.0.1/api/ssh-session.hosts', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ revision: null, entries: [{ alias: 'nas', entry: ENTRY }] }),
  }))
  assert.equal(saved.status, 200)
  // The new host is registered by the save itself; no model step is needed for it.
  assert.deepEqual(types(web.state), ['ssh/nas'])
  assert.match(guidanceNow(web.state), /Configured hosts: "ssh\/nas"\./)

  // The routes leave with the plugin.
  for (const dispose of web.state.effects.splice(0)) dispose?.()
  assert.equal(routes.size, 0)
})

test('the transfer tool is registered once and removed with the plugin', (t) => {
  const { ctx, config, state } = harness(t)
  apply(ctx, config)
  assert.deepEqual(toolNames(state), ['file_transfer'])
  // The transfer schema is a plain tool definition, not a host-only helper.
  const [tool] = state.tools
  assert.equal(tool.parameters.type, 'object')
  assert.deepEqual([...tool.parameters.required].sort(), ['direction', 'host', 'localPath', 'remotePath'])
  assert.equal(typeof tool.output.schema, 'object')
  assert.equal(typeof tool.output.render, 'function')
  assert.equal(typeof tool.execute, 'function')
  for (const dispose of state.effects.splice(0)) dispose?.()
  assert.deepEqual(state.tools, [])
  assert.deepEqual(state.backends, [])
})

test('with approval always both a session and a transfer ask the approval service', async (t) => {
  const requests = []
  const approval = {
    request: async (request) => {
      requests.push(request)
      return 'denied'
    },
  }
  const { ctx, config, state } = harness(t, { approval })
  writeLater(config.hostsFile, JSON.stringify({ hosts: {
    nas: { host: '127.0.0.1', port: 1, username: 'ubuntu', password: 'login-secret' },
  } }))
  apply(ctx, { ...config, approval: 'always' })
  // The session backend asks before connecting, naming the alias and the terminal tool.
  const backend = state.backends.find((candidate) => candidate.type === 'ssh/nas')
  await assert.rejects(backend.spawn({ owner: { id: 'agent-1' } }), /not approved \(denied\)/)
  assert.equal(requests[0].agent.id, 'agent-1')
  assert.equal(requests[0].toolName, 'terminal_open')
  assert.match(requests[0].reason, /host "nas"/)
  assert.ok(requests[0].signal instanceof AbortSignal)

  // A transfer asks for its own tool name, after validating the host and local path.
  const uploadPath = join(config.hostsFile, '..', 'upload.txt')
  writeFileSync(uploadPath, 'payload')
  const transfer = state.tools.find((tool) => tool.name === 'file_transfer')
  const signal = new AbortController().signal
  await assert.rejects(transfer.execute({ direction: 'upload', host: 'nas', localPath: 'upload.txt', remotePath: '/tmp/remote.txt' }, {
    agent: { id: 'agent-1' }, signal,
  }), /not approved \(denied\)/)
  assert.equal(requests[1].toolName, 'file_transfer')
  assert.equal(requests[1].agent.id, 'agent-1')
  assert.match(requests[1].reason, /Upload local file "upload\.txt" to host "nas".*SCP/)
})

test('with approval always a missing approval service refuses the operation', async (t) => {
  const { ctx, config, state } = harness(t)
  writeLater(config.hostsFile, JSON.stringify({ hosts: {
    nas: { host: '127.0.0.1', port: 1, username: 'ubuntu', password: 'login-secret' },
  } }))
  apply(ctx, { ...config, approval: 'always' })
  const backend = state.backends.find((candidate) => candidate.type === 'ssh/nas')
  await assert.rejects(backend.spawn({ owner: { id: 'agent-1' } }), /requires approval, but no approval service is available/)
})

test('a changed host key during a runtime connection is confirmed through the approval prompt and retried', async (t) => {
  const first = await startFakeHost(ACCOUNT)
  const requests = []
  const approval = {
    request: async (request) => {
      requests.push(request)
      return 'allowed-once'
    },
  }
  const { ctx, config, state } = harness(t, { approval })
  const host = { host: '127.0.0.1', port: first.port, username: ACCOUNT.username, password: ACCOUNT.password }
  writeLater(config.hostsFile, JSON.stringify({ hosts: { nas: host } }))
  apply(ctx, {
    ...config, promptTailGraceMs: 60, idleSilenceMs: 150, markerIdleMs: 500, timeoutMs: 3_000,
    suPromptTimeoutMs: 5_000, connectTimeoutMs: 8_000,
  })
  const backend = state.backends.find((candidate) => candidate.type === 'ssh/nas')
  const agent = { id: 'agent-1' }
  const initial = await backend.spawn({ owner: agent })
  await initial.close('test done')
  // TOFU records the first key without asking anyone.
  assert.deepEqual(requests, [])
  await first.close()

  const updated = await startFakeHost(ACCOUNT, first.port)
  t.after(updated.close)
  const session = await backend.spawn({ owner: agent })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].agent, agent)
  assert.equal(requests[0].toolName, 'terminal_open')
  assert.match(requests[0].reason, /SSH host key of "nas".*changed/)
  assert.match(requests[0].reason, /Recorded fingerprint: SHA256:/)
  assert.match(requests[0].reason, /Current fingerprint: SHA256:/)
  assert.match(requests[0].displayReason.zh, /SSH 主机 "nas".*已经变化/)
  assert.ok(requests[0].signal instanceof AbortSignal)
  const send = session.startSend({ text: 'echo confirmed', submit: true })
  const result = await send.done
  assert.match(result.viewport, /confirmed/)
  await session.close('test done')
  assert.ok(updated.log.some(([kind, command]) => kind === 'command' && command === 'echo confirmed'))
})

test('a declined host key confirmation leaves the trust store untouched and opens nothing', async (t) => {
  const first = await startFakeHost(ACCOUNT)
  const approval = { request: async () => 'rejected' }
  const { ctx, config, state } = harness(t, { approval })
  const host = { host: '127.0.0.1', port: first.port, username: ACCOUNT.username, password: ACCOUNT.password }
  writeLater(config.hostsFile, JSON.stringify({ hosts: { nas: host } }))
  apply(ctx, { ...config, connectTimeoutMs: 8_000 })
  const backend = state.backends.find((candidate) => candidate.type === 'ssh/nas')
  const initial = await backend.spawn({ owner: { id: 'agent-1' } })
  await initial.close('test done')
  await first.close()

  const updated = await startFakeHost(ACCOUNT, first.port)
  t.after(updated.close)
  await assert.rejects(backend.spawn({ owner: { id: 'agent-1' } }), /the new key was not confirmed/)
  assert.deepEqual(updated.log, [])
})

test('autoTrustHostKey connects after a host update without asking approval', async (t) => {
  const first = await startFakeHost(ACCOUNT)
  const requests = []
  const approval = {
    request: async (request) => {
      requests.push(request)
      return 'rejected'
    },
  }
  const { ctx, config, state } = harness(t, { approval })
  const host = { host: '127.0.0.1', port: first.port, username: ACCOUNT.username, password: ACCOUNT.password }
  writeLater(config.hostsFile, JSON.stringify({ hosts: { nas: host } }))
  apply(ctx, {
    ...config, autoTrustHostKey: true, promptTailGraceMs: 60, idleSilenceMs: 150, markerIdleMs: 500,
    timeoutMs: 3_000, suPromptTimeoutMs: 5_000, connectTimeoutMs: 8_000,
  })
  const backend = state.backends.find((candidate) => candidate.type === 'ssh/nas')
  const initial = await backend.spawn({ owner: { id: 'agent-1' } })
  await initial.close('test done')
  await first.close()

  const updated = await startFakeHost(ACCOUNT, first.port)
  t.after(updated.close)
  const session = await backend.spawn({ owner: { id: 'agent-1' } })
  assert.deepEqual(requests, [])
  const send = session.startSend({ text: 'echo auto', submit: true })
  assert.match((await send.done).viewport, /auto/)
  await session.close('test done')
})

test('autoTrustHostKey reads a volatile config reference without remounting the plugin', (t) => {
  let enabled = false
  const ref = { get: () => enabled }
  const { ctx, config, state } = harness(t)
  writeLater(config.hostsFile, hostTable(['nas']))
  apply(ctx, { ...config, autoTrustHostKey: ref })
  const backend = state.backends[0]
  assert.equal(backend.config.autoTrustHostKey, false)
  enabled = true
  assert.equal(backend.config.autoTrustHostKey, true)
  enabled = false
  assert.equal(backend.config.autoTrustHostKey, false)
})

test('the numeric Settings fields follow volatile config references without remounting the plugin', (t) => {
  const values = {
    maxReadBytes: 1_024,
    connectTimeoutMs: 5_000,
    suPromptTimeoutMs: 6_000,
    transferTimeoutMs: 7_000,
    cols: 120,
    rows: 30,
  }
  const refs = Object.fromEntries(Object.entries(values).map(([field]) => [field, { get: () => values[field] }]))
  const { ctx, config, state } = harness(t)
  writeLater(config.hostsFile, hostTable(['nas']))
  apply(ctx, { ...config, ...refs })
  const backend = state.backends[0]
  for (const [field, value] of Object.entries(values)) assert.equal(backend.config[field], value, field)
  Object.assign(values, {
    maxReadBytes: 2_048,
    connectTimeoutMs: 5_500,
    suPromptTimeoutMs: 6_500,
    transferTimeoutMs: 7_500,
    cols: 100,
    rows: 20,
  })
  for (const [field, value] of Object.entries(values)) assert.equal(backend.config[field], value, field)
  const transfer = state.tools.find((tool) => tool.name === 'file_transfer')
  assert.equal(transfer.timeoutMs, 7_500)
})

test('the plugin exports the services it waits for', async () => {
  const module = await import('../index.js')
  assert.deepEqual([...module.inject].sort(), ['systemPrompt', 'terminals', 'tools', 'workingDirectory'])
})
