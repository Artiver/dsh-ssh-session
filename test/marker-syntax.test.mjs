/**
 * Checks the marker setup line with a real bash when one is reachable, so a syntax slip that
 * leaves an interactive shell at its continuation prompt cannot pass the fake shell.
 * @module dsh-ssh-session/test/marker-syntax
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MARKER_SETUP } from '../lib/ssh2-client.js'

/** @returns a shell command that runs `bash -n` on a file, or undefined when bash cannot be reached here. */
function bashSyntaxCheck(file) {
  // On Windows `bash` is the WSL launcher, which needs the file under /mnt.
  const posix = process.platform === 'win32' ? file.replace(/^([A-Za-z]):[\\/]/, (_match, drive) => `/mnt/${drive.toLowerCase()}/`).replaceAll('\\', '/') : file
  const run = spawnSync('bash', ['-n', posix], { encoding: 'utf8', timeout: 20_000, windowsHide: true })
  if (run.error !== undefined || run.status === null) return undefined
  return { status: run.status, stderr: run.stderr }
}

test('the marker setup line is complete bash', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-syntax-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'marker.sh')
  writeFileSync(file, `${MARKER_SETUP}\n`)
  const result = bashSyntaxCheck(file)
  if (result === undefined) {
    t.diagnostic('no bash reachable on this machine; the syntax check with a real bash was skipped')
    t.skip('bash is not available')
    return
  }
  assert.equal(result.status, 0, result.stderr)

  // The rule that bit once: a brace group closed without a semicolon is an incomplete line.
  writeFileSync(file, `${MARKER_SETUP.replace(/; }$/, ' }')}\n`)
  assert.notEqual(bashSyntaxCheck(file).status, 0)
})
