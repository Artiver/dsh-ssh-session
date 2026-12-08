/**
 * End-to-end tests of the bridge against the local fake SSH host.
 * @module dsh-ssh-session/test/bridge
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ssh2Directory, startFakeHost } from './fake-host.mjs'

const bridge = join(import.meta.dirname, '..', 'lib', 'bridge.mjs')
const ACCOUNT = { username: 'ubuntu', password: 'login-secret', rootPassword: 'root-secret' }

async function until(predicate, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the bridge')
    await delay(25)
  }
}

/**
 * Hosts and bridges of one test, torn down in an order that lets every server close:
 * a connected bridge keeps its connection alive, so bridges end first.
 */
function setup(t) {
  const children = []
  const servers = []
  t.after(async () => {
    for (const child of children) child.kill()
    await Promise.all(servers.map((server) => server.close()))
  })
  return {
    async host(port = 0) {
      const host = await startFakeHost(ACCOUNT, port)
      servers.push(host)
      return host
    },
    bridge(settings) {
      const directory = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-test-'))
      const hosts = join(directory, 'hosts.json')
      writeFileSync(hosts, JSON.stringify({ hosts: { fake: { host: '127.0.0.1', port: settings.port, ...settings.account } } }))
      const events = join(directory, 'events')
      const child = spawn(process.execPath, [bridge], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          DSH_SSH_HOSTS_FILE: hosts,
          DSH_SSH_ALIAS: 'fake',
          DSH_SSH_EVENTS: events,
          DSH_SSH_TAG: 'testtag',
          DSH_SSH_TRUST_FILE: settings.trustFile ?? join(directory, 'known-hosts.json'),
          DSH_SSH_TRUST_POLICY: settings.policy ?? 'tofu',
          DSH_SSH_MODULE_DIRS: ssh2Directory(),
          DSH_SSH_CONNECT_TIMEOUT: '8000',
          DSH_SSH_SU_TIMEOUT: '5000',
          DSH_SSH_PROMPT_MARKER: settings.marker === false ? '0' : '1',
        },
      })
      child.stdin.on('error', () => {})
      children.push(child)
      let output = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => { output += chunk })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk) => { output += chunk })
      return {
        child,
        directory,
        output: () => output,
        exited: new Promise((resolve) => child.once('exit', (code) => resolve(code))),
        events: () => {
          try {
            return readFileSync(events, 'utf8')
          } catch {
            // The bridge creates the file when it starts.
            return ''
          }
        },
      }
    },
  }
}

test('the bridge logs in, answers su once, installs the prompt marker and relays commands', async (t) => {
  const { host, bridge } = setup(t)
  const server = await host()
  const run = bridge({ port: server.port, account: ACCOUNT })

  await until(() => run.events().includes('r'))
  assert.equal(run.events(), 'mr')
  assert.deepEqual(server.log.filter(([kind, method]) => kind === 'authentication' && method === 'password'), [['authentication', 'password', 'accepted']])
  assert.deepEqual(server.log.filter(([kind]) => kind === 'su'), [['su', 'accepted']])

  run.child.stdin.write('echo hello\r')
  await until(() => run.events().includes('p'))
  await until(() => run.output().includes('hello'))
  assert.match(run.output(), /root@fake:~# echo hello/)
  // The passwords never reach the screen.
  assert.ok(!run.output().includes('root-secret'))
  assert.ok(!run.output().includes('login-secret'))

  run.child.stdin.write('exit\r')
  assert.equal(await run.exited, 0)
  assert.match(run.events(), /x0;$/)
})

test('a rejected root password ends the session with exit code 3 and no retry', async (t) => {
  const { host, bridge } = setup(t)
  const server = await host()
  const run = bridge({ port: server.port, account: { ...ACCOUNT, rootPassword: 'wrong-secret' } })

  assert.equal(await run.exited, 3)
  assert.match(run.events(), /x3;$/)
  assert.match(run.output(), /rejected the root password/)
  assert.ok(!run.output().includes('wrong-secret'))
  assert.deepEqual(server.log.filter(([kind]) => kind === 'su'), [['su', 'rejected']])
})

test('a rejected login ends the session with exit code 2', async (t) => {
  const { host, bridge } = setup(t)
  const server = await host()
  const run = bridge({ port: server.port, account: { ...ACCOUNT, password: 'wrong-login' } })

  assert.equal(await run.exited, 2)
  assert.match(run.events(), /x2;$/)
  assert.match(run.output(), /rejected the login account or password/)
  assert.ok(!run.output().includes('wrong-login'))
})

test('a changed host key is refused and a strict policy refuses unknown hosts', async (t) => {
  const { host, bridge } = setup(t)
  const first = await host()
  const trusted = bridge({ port: first.port, account: ACCOUNT })
  await until(() => trusted.events().includes('r'))
  trusted.child.kill()
  const trustFile = join(trusted.directory, 'known-hosts.json')
  await until(() => existsSync(trustFile))

  // Another key presented on the same address and port: a changed host key.
  await first.close()
  const second = await host(first.port)
  const changed = bridge({ port: second.port, account: ACCOUNT, trustFile })
  assert.equal(await changed.exited, 2)
  assert.match(changed.output(), /host key is not trusted/)
  assert.deepEqual(second.log, [])

  // Strict mode never trusts an unknown host.
  const strict = bridge({ port: second.port, account: ACCOUNT, policy: 'strict' })
  assert.equal(await strict.exited, 2)
  assert.match(strict.output(), /host key is not trusted/)
})

test('without the prompt marker the session is ready and relies on output silence', async (t) => {
  const { host, bridge } = setup(t)
  const server = await host()
  const run = bridge({ port: server.port, account: ACCOUNT, marker: false })

  await until(() => run.events().includes('r'))
  assert.equal(run.events(), 'sr')
  run.child.stdin.write('echo plain\r')
  await until(() => run.output().includes('plain'))
  assert.ok(!server.log.some(([kind, command]) => kind === 'command' && String(command).startsWith('export')))
})
