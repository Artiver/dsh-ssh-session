/**
 * Unit tests of the backend's launch decisions: the commands typed into each shell family,
 * the batch launcher, and the sessions whose terminal cannot start.
 * @module dsh-ssh-session/test/backend
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { confinedTerminalProblem, launchCommand, shellFamily, writeLauncher } from '../lib/backend.js'
import { exitDetails, startup } from '../lib/session.js'

test('the launch command follows the terminal shell and the platform', () => {
  assert.equal(shellFamily({ path: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', name: 'pwsh' }), 'powershell')
  assert.equal(shellFamily({ path: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', name: 'powershell' }), 'powershell')
  assert.equal(shellFamily({ path: 'C:\\Windows\\System32\\cmd.exe', name: 'cmd' }), 'cmd')
  assert.equal(shellFamily({ path: '/bin/bash', name: 'bash' }), 'posix')
  assert.equal(launchCommand('powershell', true), '& $env:DSH_SSH_LAUNCH')
  assert.equal(launchCommand('cmd', true), '"%DSH_SSH_LAUNCH%"')
  assert.equal(launchCommand('powershell', false), '& $env:DSH_SSH_NODE $env:DSH_SSH_BRIDGE')
  assert.equal(launchCommand('posix', true), '"$DSH_SSH_NODE" "$DSH_SSH_BRIDGE"')
})

test('the batch launcher names the executables only through environment variables', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-launcher-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const launcher = writeLauncher(directory)
  assert.equal(readFileSync(launcher, 'utf8'), '@"%DSH_SSH_NODE%" "%DSH_SSH_BRIDGE%"\r\n')
  // Every character is ASCII, so cmd.exe reads it the same in every code page.
  assert.ok(/^[\x00-\x7f]*$/.test(readFileSync(launcher, 'utf8')))
})

test('a confined session on the Windows Desktop build is refused before a terminal opens', () => {
  for (const mode of ['read-only', 'workspace-write']) {
    const problem = confinedTerminalProblem({ mode }, 'win32', true)
    assert.match(problem, new RegExp(`sandbox mode "${mode}"`))
    assert.match(problem, /Switch the session to full access/)
    assert.match(problem, /No terminal was opened/)
  }
  assert.equal(confinedTerminalProblem({ mode: 'danger-full-access' }, 'win32', true), undefined)
  // A console Node Host, and other platforms, are not known to fail and are left to the startup check.
  assert.equal(confinedTerminalProblem({ mode: 'read-only' }, 'win32', false), undefined)
  assert.equal(confinedTerminalProblem({ mode: 'read-only' }, 'darwin', true), undefined)
  assert.equal(confinedTerminalProblem({ mode: 'read-only' }, 'linux', true), undefined)
})

test('a shell that exits during startup is reported with its state, exit code and last screen lines', async () => {
  const terminal = {
    pid: 1,
    revision: 1,
    info: { state: 'exited', exitCode: 127, error: undefined },
    read: () => ({ text: 'PS C:\\work> \n[dsh-ssh-session:ab12] connecting\nlast line\r\nearlier line', totalLines: 4, lineBegin: 0, lineEnd: 4, truncated: false }),
  }
  assert.equal(exitDetails(terminal), 'state: exited; exit code: 127; screen: PS C:\\work>  | last line | earlier line')
  terminal.info = { state: 'failed', exitCode: null, error: 'spawn failed' }
  assert.equal(exitDetails(terminal), 'state: failed; error: spawn failed; screen: PS C:\\work>  | last line | earlier line')
  terminal.read = () => { throw new Error('unavailable') }
  assert.equal(exitDetails(terminal), 'state: failed; error: spawn failed')
  // A screen that cannot be read at all, as after the terminal closed, still yields the diagnostic.
  await assert.rejects(startup({ ...terminal, info: { state: 'exited', exitCode: 127 } }, { startupTimeoutMs: 50, startupSilenceMs: 10, probeIntervalMs: 10, maxReadBytes: 1024 }, new AbortController().signal),
    (error) => error.message === 'The terminal shell exited during startup (state: exited; exit code: 127)')
})
