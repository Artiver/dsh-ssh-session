/**
 * Tests of the plugin's registration: the backends follow the host file, and the
 * model guidance survives a broken one.
 * @module dsh-ssh-session/test/apply
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, resolveConfig } from '../index.js'

const ENTRY = { host: '10.0.0.5', username: 'ubuntu', password: 'login-secret', rootPassword: 'root-secret' }

/** Modification times move forward by a growing offset, so no two writes in these tests share one. */
let offset = 0

/** The host file with one valid entry per alias. */
function hostTable(aliases) {
  return JSON.stringify({ hosts: Object.fromEntries(aliases.map((alias) => [alias, ENTRY])) })
}

/** Write text to a file with a modification time later than that of any earlier write. */
function writeLater(file, text) {
  writeFileSync(file, text)
  const time = new Date(Date.now() + (offset += 60_000))
  utimesSync(file, time, time)
}

/**
 * A plugin context that records what the plugin registers. A `connection` is
 * served only when the test passes one, as in a profile with the Web GUI.
 */
function harness(t, { connection } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-apply-'))
  const state = { backends: [], sections: [], warnings: [], effects: [], injections: [] }
  t.after(() => {
    for (const dispose of state.effects.splice(0)) dispose?.()
    rmSync(directory, { recursive: true, force: true })
  })
  const ctx = {
    logger: { warn: (message) => state.warnings.push(message) },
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
    '/api/ssh-session.hosts.text',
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
