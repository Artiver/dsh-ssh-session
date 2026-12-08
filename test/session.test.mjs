/**
 * Unit tests of the registry session over a fake sidebar terminal.
 * @module dsh-ssh-session/test/session
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SshSession, TAKEN_OVER, bridgeExit, notices, promptCount, tailBytes, withoutNotices } from '../lib/session.js'

async function until(predicate, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/** A sidebar terminal as the session sees it: text arrives through `emit`. */
function fakeTerminal() {
  let revision = 0
  const waiters = new Set()
  const state = { text: '', info: { state: 'running', control: 'agent', exitCode: null }, writes: [], signals: [], closed: 0 }
  const wake = () => {
    revision += 1
    for (const waiter of [...waiters]) {
      waiters.delete(waiter)
      waiter.resolve(revision)
    }
  }
  const terminal = {
    pid: 4242,
    get info() { return state.info },
    get revision() { return revision },
    changed: (after, signal) => new Promise((resolve, reject) => {
      if (revision > after) return resolve(revision)
      const waiter = { resolve }
      waiters.add(waiter)
      signal.addEventListener('abort', () => {
        waiters.delete(waiter)
        reject(new Error('aborted'))
      }, { once: true })
    }),
    write: async (data) => { state.writes.push(data) },
    drain: async () => {},
    read: () => ({ text: state.text, totalLines: 1, lineBegin: 0, lineEnd: 1, truncated: false }),
    mark: () => ({ lines: () => ({ lines: state.text.split('\n'), truncated: false }), dispose() {} }),
    inspectForeground: async () => undefined,
    signal: async (signal) => {
      state.signals.push(signal)
      return 77
    },
    close: async () => {
      state.closed += 1
      state.info = { ...state.info, state: 'exited', exitCode: 0 }
      wake()
    },
  }
  return { terminal, state, emit: (text) => { state.text += text; wake() } }
}

/** A session whose bridge already reported the given events. */
function sessionWith(t, events, overrides = {}) {  const directory = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-session-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'events')
  writeFileSync(file, events)
  const fake = fakeTerminal()
  const session = new SshSession(fake.terminal, 'root@fake:~# ', {
    events: file,
    promptTailGraceMs: 60,
    idleSilenceMs: 150,
    markerIdleMs: 500,
    timeoutMs: 2_000,
    maxReadBytes: 4_096,
    ...overrides,
  })
  return { ...fake, session, file }
}

test('a new prompt marker ends a send as stdin_read with the output written since', async (t) => {
  const { session, state, emit, file } = sessionWith(t, 'mr')
  const send = session.startSend({ text: 'ls', submit: true })
  await until(() => state.writes.length === 1)
  assert.deepEqual(state.writes, ['ls\r'])
  emit('file-a  file-b\r\n')
  appendFileSync(file, 'p')
  const result = await send.done
  assert.equal(result.waitReason, 'stdin_read')
  assert.match(result.viewport, /file-a  file-b/)
  assert.deepEqual(result.sessionStatus, { kind: 'running' })
  assert.equal(result.truncated, false)
})

test('a send without marker support ends as inferred_idle after the idle silence', async (t) => {
  const { session, emit } = sessionWith(t, 'sr')
  const send = session.startSend({ text: 'ls', submit: true })
  emit('only-file\r\n')
  const result = await send.done
  assert.equal(result.waitReason, 'inferred_idle')
  assert.match(result.viewport, /only-file/)
})

test('with marker support a quiet command is not reported idle before the longer marker idle', async (t) => {
  const { session, emit } = sessionWith(t, 'mr')
  const send = session.startSend({ text: 'sleep', submit: true })
  emit('working\r\n')
  const startedAt = Date.now()
  const result = await send.done
  assert.equal(result.waitReason, 'inferred_idle')
  assert.ok(Date.now() - startedAt >= 400, 'the send waits for markerIdleMs, not idleSilenceMs')
})

test('a send ends with the deadline as timeout when nothing is printed', async (t) => {
  const { session } = sessionWith(t, 'mr', { timeoutMs: 200 })
  const result = await session.startSend({ text: 'top', submit: true }).done
  assert.equal(result.waitReason, 'timeout')
})

test('the end of the bridge makes a pending send and the session exit with its code', async (t) => {
  const { session, file, state } = sessionWith(t, 'mr')
  assert.deepEqual(session.status(), { kind: 'running' })
  const send = session.startSend({ text: 'exit', submit: true })
  appendFileSync(file, 'p')
  await new Promise((resolve) => setTimeout(resolve, 150))
  appendFileSync(file, 'x0;')
  const result = await send.done
  assert.equal(result.waitReason, 'session_exit')
  assert.deepEqual(result.sessionStatus, { kind: 'exited', exitCode: 0, signal: null })
  assert.deepEqual(session.status(), { kind: 'exited', exitCode: 0, signal: null })
  assert.throws(() => session.startSend({ text: 'ls', submit: true }), /has ended/)
  assert.equal(state.closed, 0)
})

test('an interrupt is typed as Ctrl-C or Ctrl-Z; other signals go to the local bridge', async (t) => {
  const { session, state } = sessionWith(t, 'mr')
  assert.deepEqual(await session.signal('SIGINT'), { delivered: true, targetPgid: 4242 })
  assert.deepEqual(await session.signal('SIGTSTP'), { delivered: true, targetPgid: 4242 })
  assert.deepEqual(state.writes, ['\x03', '\x1a'])
  assert.deepEqual(await session.signal('SIGTERM'), { delivered: true, targetPgid: 77 })
  assert.deepEqual(state.signals, ['SIGTERM'])
})

test('a cancelled send interrupts the command it started', async (t) => {
  const { session, state } = sessionWith(t, 'mr', { idleSilenceMs: 100 })
  const send = session.startSend({ text: 'sleep 100', submit: true })
  await until(() => state.writes.length === 1)
  assert.equal(send.cancel(), true)
  // Like the sidebar backend, the wait then ends by readiness or deadline; the tool records the abort.
  assert.ok(['inferred_idle', 'timeout'].includes((await send.done).waitReason))
  assert.deepEqual(state.writes, ['sleep 100\r', '\x03'])
})

test('after the person takes over the terminal the session refuses input and leaves it open', async (t) => {
  const { session, state } = sessionWith(t, 'mr')
  state.info = { ...state.info, control: 'user' }
  assert.throws(() => session.startSend({ text: 'ls', submit: true }), (error) => error.message === TAKEN_OVER)
  await assert.rejects(session.signal('SIGINT'), (error) => error.message === TAKEN_OVER)
  await session.close('model request')
  assert.equal(state.closed, 0)
})

test('before takeover closing the session closes the terminal and ends a pending send', async (t) => {
  const { session, state } = sessionWith(t, 'mr')
  const send = session.startSend({ text: 'sleep 100', submit: true })
  await session.close('model request')
  assert.equal(state.closed, 1)
  assert.equal((await send.done).waitReason, 'session_exit')
})

test('text helpers keep the status lines of the bridge away from the model', () => {
  const screen = 'PS C:\\work> & $env:DSH_SSH_LAUNCH\n[dsh-ssh-session:ab12] connecting to host "nas"\nroot@nas:~# \n[dsh-ssh-session:ab12] error: su rejected the root password'
  assert.equal(withoutNotices(screen), 'PS C:\\work> & $env:DSH_SSH_LAUNCH\nroot@nas:~# ')
  assert.deepEqual(notices(screen), ['connecting to host "nas"', 'error: su rejected the root password'])
  assert.equal(withoutNotices('a\r\n[dsh-ssh-session:x] b\r\nc'), 'a\nc')
  assert.deepEqual(bridgeExit('mrpp'), undefined)
  assert.equal(bridgeExit('mrppx3;'), 3)
  assert.equal(promptCount('mrpp'), 2)
})

test('text bounds keep the newest bytes without splitting a code point', () => {
  assert.deepEqual(tailBytes('abc', 10), { text: 'abc', truncated: false })
  const bounded = tailBytes('a€b€c', 6)
  assert.deepEqual(bounded, { text: 'b€c', truncated: true })
  assert.equal(Buffer.byteLength(bounded.text, 'utf8'), 5)
  assert.equal(bounded.text.length, 3)
})

test('only one send runs at a time', async (t) => {
  const { session } = sessionWith(t, 'mr')
  const send = session.startSend({ text: 'first', submit: true })
  assert.throws(() => session.startSend({ text: 'second', submit: true }), /active send/)
  await session.close('model request')
  await send.done
})
