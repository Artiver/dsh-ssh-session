/**
 * Smoke test of the Windows launch path on the real machine: the generated
 * batch launcher starts the bridge under the chosen Node runtime, and inside a
 * real console (node-pty) PowerShell waits for it while the bridge owns the
 * keyboard. Prints PASS or FAIL lines; exits non-zero on failure.
 *
 * Run it under the DSH runtime with ELECTRON_RUN_AS_NODE=1, because node-pty
 * is read from the installation. DSH_SSH_TEST_NODE selects the bridge runtime
 * and DSH_SSH_TEST_SHELL the terminal shell.
 * @module dsh-ssh-session/test/launcher-smoke
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { writeLauncher } from '../lib/backend.js'
import { ssh2Directory, startFakeHost } from './fake-host.mjs'

const ACCOUNT = { username: 'ubuntu', password: 'login-secret', rootPassword: 'root-secret' }
const bridge = join(import.meta.dirname, '..', 'lib', 'bridge.mjs')
const results = []
const check = (name, ok, detail = '') => {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : `: ${detail}`}`)
}

const host = await startFakeHost(ACCOUNT)
const directory = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-launcher-'))
const hosts = join(directory, 'hosts.json')
writeFileSync(hosts, JSON.stringify({ hosts: { fake: { host: '127.0.0.1', port: host.port, ...ACCOUNT } } }))
const node = process.env.DSH_SSH_TEST_NODE || process.env.DSH_NODE_EXECUTABLE || process.execPath
const launcher = writeLauncher(directory)
const env = {
  ...process.env,
  ELECTRON_RUN_AS_NODE: '1',
  DSH_SSH_NODE: node,
  DSH_SSH_BRIDGE: bridge,
  DSH_SSH_LAUNCH: launcher,
  DSH_SSH_HOSTS_FILE: hosts,
  DSH_SSH_ALIAS: 'fake',
  DSH_SSH_TRUST_FILE: join(directory, 'known-hosts.json'),
  DSH_SSH_MODULE_DIRS: ssh2Directory(),
  DSH_SSH_CONNECT_TIMEOUT: '8000',
  DSH_SSH_SU_TIMEOUT: '5000',
}

/** A private events file per step, so a bridge of an earlier step cannot be mistaken for the current one. */
const eventsFor = (step) => join(directory, `events-${step}`)
const textOf = (file) => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}
const until = async (predicate, timeoutMs) => {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) return false
    await delay(50)
  }
  return true
}
const promptsIn = (text) => [...text].filter((character) => character === 'p').length

// 1. The batch launcher alone, with pipes instead of a console.
const piped = eventsFor('piped')
const viaCmd = spawn('cmd.exe', ['/d', '/c', launcher], { env: { ...env, DSH_SSH_EVENTS: piped }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
viaCmd.stdin.on('error', () => {})
let cmdOutput = ''
viaCmd.stdout.on('data', (chunk) => { cmdOutput += chunk })
check('batch launcher starts the bridge under the chosen runtime', await until(() => textOf(piped).includes('r') || viaCmd.exitCode !== null, 20_000), `node=${node} exit=${viaCmd.exitCode}`)
viaCmd.stdin.write('echo launcher\r')
check('the bridge relays input and reports the prompt', await until(() => textOf(piped).includes('p'), 8_000) && cmdOutput.includes('launcher'))
viaCmd.stdin.write('exit\r')
check('the bridge ends with the remote shell', await until(() => /x0;$/.test(textOf(piped)), 8_000))
await until(() => viaCmd.exitCode !== null, 5_000)
viaCmd.kill()

// 2. Inside a real console: PowerShell typed like the sidebar does.
const consoleEvents = eventsFor('console')
try {
  const fromInstallation = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const nodePty = createRequire(fromInstallation.resolve('@deepseek-ai/dsh-subprocess-local/package.json'))('node-pty')
  const shell = process.env.DSH_SSH_TEST_SHELL ?? 'pwsh.exe'
  const pty = nodePty.spawn(shell, ['-NoLogo', '-NoProfile'], { name: 'xterm-256color', cols: 140, rows: 30, env: { ...env, DSH_SSH_EVENTS: consoleEvents } })
  let screen = ''
  let lastOutput = Date.now()
  pty.onData((data) => {
    screen += data
    lastOutput = Date.now()
  })
  check('the terminal shell starts', await until(() => Date.now() - lastOutput > 1_500 && screen.length > 0, 20_000), `shell=${shell}`)
  pty.write('& $env:DSH_SSH_LAUNCH\r')
  check('the typed launch command reaches a ready root shell', await until(() => textOf(consoleEvents).includes('r'), 30_000), JSON.stringify(textOf(consoleEvents)))
  const before = promptsIn(textOf(consoleEvents))
  pty.write('echo conpty\r')
  check('keystrokes reach the remote shell while PowerShell waits', await until(() => promptsIn(textOf(consoleEvents)) > before, 10_000) && screen.includes('conpty'))
  check('the remote prompt is on screen', /root@fake:~#/.test(screen))
  check('the launch line is visible to the person and no password is', screen.includes('DSH_SSH_LAUNCH') && !screen.includes('root-secret') && !screen.includes('login-secret'))
  pty.write('exit\r')
  check('ending the remote shell returns to the local prompt', await until(() => /ended \(exit 0\)/.test(screen), 10_000))
  pty.kill()
} catch (error) {
  check('console test runs', false, String(error?.message ?? error).slice(0, 300))
}

host.close()
rmSync(directory, { recursive: true, force: true })
process.exit(results.every(Boolean) ? 0 : 1)
