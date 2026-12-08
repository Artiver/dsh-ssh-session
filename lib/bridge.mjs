/**
 * Standalone SSH bridge: the process that runs inside one sidebar terminal.
 *
 * It connects to a configured host with ssh2, runs `su - <rootUsername>` on a
 * remote PTY, answers the root password prompt once, and then relays bytes
 * between the local terminal and the remote shell. Every setting arrives
 * through `DSH_SSH_*` environment variables and the host file is read here, so
 * no credential is ever written to the terminal, the command line or the events
 * file.
 *
 * The events file receives one token per event so the Host side can follow the
 * session without parsing the screen: `t` keyboard input reaches the bridge,
 * `m` prompt markers are available, `s` they are not, `r` the root shell is
 * ready, `p` a prompt was printed and `x<code>;` the bridge is exiting.
 *
 * Exit codes: 2 connection, login or host-key failure; 3 the root password was
 * rejected; 4 `su` is unavailable; 5 the remote channel failed; 6 the SSH
 * connection was lost; otherwise the exit status of the remote shell.
 * @module dsh-ssh-session/bridge
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { HostsError, loadEntry } from './hosts.js'
import { AUTH_FAILURE, DEFAULT_SU_PROMPT, MARKER, MARKER_SETUP, UNAVAILABLE, connectChain, loadSsh2, splitDirectories } from './ssh2-client.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** @param value - environment text. @param fallback - value used when it is not a positive number. @returns the milliseconds. */
function milliseconds(value, fallback) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}


/**
 * Run the bridge until the remote shell or the connection ends.
 * @throws HostsError or Error when the session cannot start.
 */
async function run() {
  const env = process.env
  const { Client } = await loadSsh2(splitDirectories(env.DSH_SSH_MODULE_DIRS))
  const { entry, jump } = loadEntry(env.DSH_SSH_HOSTS_FILE, env.DSH_SSH_ALIAS)
  const connectTimeoutMs = milliseconds(env.DSH_SSH_CONNECT_TIMEOUT, 20_000)
  const suTimeoutMs = milliseconds(env.DSH_SSH_SU_TIMEOUT, 30_000)
  const events = env.DSH_SSH_EVENTS
  const marker = env.DSH_SSH_PROMPT_MARKER !== '0'
  const chain = []
  let client
  let channel
  let done = false

  const label = `[dsh-ssh-session:${env.DSH_SSH_TAG ?? 'ssh'}]`
  const say = (text) => { process.stdout.write(`\r\n${label} ${text}\r\n`) }
  const event = (token) => {
    if (events === undefined) return
    try {
      appendFileSync(events, token)
    } catch {
      // The events file is advisory; without it the Host falls back to output silence.
    }
  }
  const finish = (code, notice) => {
    if (done) return
    done = true
    for (const opened of chain) {
      try { opened.end() } catch { /* the connection is already gone */ }
    }
    event(`x${code};`)
    if (notice === undefined) {
      process.exit(code)
      return
    }
    // Leave only after the last message reached the terminal.
    process.stdout.write(`\r\n${label} ${notice}\r\n`, () => process.exit(code))
  }
  const fail = (text, code) => finish(code, `error: ${text}`)

  if (events !== undefined) {
    try {
      mkdirSync(dirname(events), { recursive: true })
      writeFileSync(events, '')
    } catch {
      // Readiness then relies on output silence alone.
    }
  }
  say(`connecting to host "${env.DSH_SSH_ALIAS}"`)

  try {
    chain.push(...await connectChain(Client, entry, jump, {
      trustFile: env.DSH_SSH_TRUST_FILE,
      strict: env.DSH_SSH_TRUST_POLICY === 'strict',
      timeoutMs: connectTimeoutMs,
    }))
    client = chain.at(-1)
  } catch (error) {
    return fail(error.message, 2)
  }

  client.on('error', () => finish(6, 'error: the SSH connection was lost'))
  try {
    channel = await new Promise((resolve, reject) => {
      client.exec(`su - ${entry.rootUsername}`, { pty: { term: 'xterm-256color', cols: process.stdout.columns || 160, rows: process.stdout.rows || 40 } }, (error, stream) => error ? reject(error) : resolve(stream))
    })
  } catch (error) {
    return fail(`cannot start su on the host (${String(error?.message ?? error).slice(0, 200)})`, 5)
  }

  const decoder = new StringDecoder('utf8')
  const prompt = new RegExp(entry.suPromptPattern ?? DEFAULT_SU_PROMPT, 'i')
  let phase = 'login'
  let answered = false
  let inputOpen = false
  let lastOutput = performance.now()
  let prompts = 0
  let pre = ''
  let scanTail = ''
  const promptTimer = setTimeout(() => {
    if (!answered && phase === 'login') {
      phase = 'shell'
      say('notice: su did not ask for a password; type it in this terminal if one is required')
    }
  }, suTimeoutMs)

  const until = async (predicate, timeoutMs) => {
    const deadline = performance.now() + timeoutMs
    while (!predicate()) {
      if (performance.now() >= deadline) return false
      await sleep(50)
    }
    return true
  }
  const quiet = async (silenceMs, timeoutMs) => until(() => performance.now() - lastOutput >= silenceMs, timeoutMs)

  channel.on('data', (chunk) => {
    lastOutput = performance.now()
    const text = decoder.write(chunk)
    if (phase === 'login') {
      pre = (pre + text).slice(-16_384)
      if (AUTH_FAILURE.test(pre)) return fail('su rejected the root password', 3)
      if (UNAVAILABLE.test(pre)) return fail('su is not available on the host', 4)
      if (answered && prompt.test(pre)) return fail('su asked for the root password again, so it rejected the password', 3)
      if (!answered && prompt.test(pre)) {
        answered = true
        clearTimeout(promptTimer)
        pre = ''
        // The login phase continues until the root shell has been quiet: su may still report a rejected password.
        channel.write(`${entry.rootPassword}\n`)
      }
    } else {
      const marked = (scanTail + text).includes(MARKER)
      scanTail = (scanTail + text).slice(-16)
      if (marked) prompts += 1
      if (marked && phase === 'live') event('p')
    }
    process.stdout.write(chunk)
  })
  channel.once('close', (code) => finish(Number.isInteger(code) ? code : 0, `session ended (exit ${code ?? 'unknown'})`))
  channel.once('error', () => finish(5, 'error: the remote channel failed'))

  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true)
    // Tells the Host that keyboard input reaches the bridge.
    event('t')
  }
  process.stdin.on('data', (chunk) => { if (inputOpen) channel.write(chunk) })
  process.stdin.once('end', () => finish(0))
  process.stdin.resume()
  const resize = () => { if (channel !== undefined) channel.setWindow(process.stdout.rows || 24, process.stdout.columns || 80, 0, 0) }
  process.stdout.on('resize', resize)

  await quiet(1_000, 20_000)
  if (done) return
  phase = 'shell'
  if (marker) {
    const before = prompts
    channel.write(' stty -echo\n')
    await quiet(300, 5_000)
    channel.write(`${MARKER_SETUP}\n`)
    await quiet(300, 5_000)
    channel.write(' stty echo\n')
    if (await until(() => prompts > before, 4_000)) {
      event('m')
    } else {
      // The shell may be waiting to complete the line: cancel it and let it answer, so the session does not start at a continuation prompt.
      const sentAt = performance.now()
      channel.write('\x03')
      await until(() => lastOutput >= sentAt, 2_000)
      event('s')
      await quiet(300, 3_000)
    }
    if (done) return
  } else {
    event('s')
  }
  phase = 'live'
  inputOpen = true
  event('r')
}

run().catch((error) => {
  const text = error instanceof HostsError ? error.message : `cannot start the SSH session (${String(error?.message ?? error).slice(0, 200)})`
  const events = process.env.DSH_SSH_EVENTS
  if (events !== undefined) {
    try {
      appendFileSync(events, 'x2;')
    } catch {
      // The Host then reports the timeout together with the text on the screen.
    }
  }
  process.stdout.write(`\r\n[dsh-ssh-session:${process.env.DSH_SSH_TAG ?? 'ssh'}] error: ${text}\r\n`, () => process.exit(2))
})
