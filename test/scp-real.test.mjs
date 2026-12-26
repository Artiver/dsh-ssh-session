/**
 * Validates the SCP protocol implementation directly against a real OpenSSH
 * `scp -f` / `scp -t -d` process when one is installed; skipped otherwise.
 * @module dsh-ssh-session/test/scp-real
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Duplex } from 'node:stream'
import { ScpChannel } from '../lib/scp/protocol.js'

/** @returns whether an OpenSSH-compatible `scp` command can be started here. */
function hasScp() {
  const result = spawnSync('scp', ['-h'], { encoding: 'utf8', timeout: 10_000, windowsHide: true })
  return result.error === undefined
}

/**
 * Wrap one `scp` child process as the duplex byte stream ScpChannel expects.
 * @param arguments_ - command-line arguments.
 * @param cwd - working directory of the local peer.
 * @returns the duplex stream, a promise for its exit and the collected stderr.
 */
function scpStream(arguments_, cwd) {
  const child = spawn('scp', arguments_, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
  child.stdin.on('error', () => {})
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal, stderr }))
  })
  const stream = new Duplex({
    read() {},
    write(chunk, _encoding, callback) {
      if (child.stdin.write(chunk)) callback()
      else child.stdin.once('drain', callback)
    },
    final(callback) {
      child.stdin.end()
      callback()
    },
  })
  child.stdout.on('data', (chunk) => { stream.push(chunk) })
  child.stdout.on('end', () => { stream.push(null) })
  child.once('error', (error) => { stream.destroy(error) })
  return { stream, exited }
}

test('the protocol reads a file from a real scp -f', { skip: !hasScp() && 'scp is not installed' }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-realscp-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const content = Buffer.from('real scp source payload\n')
  writeFileSync(join(directory, 'source file.txt'), content)
  const { stream, exited } = scpStream(['-f', 'source file.txt'], directory)
  t.after(() => stream.destroy())
  const channel = new ScpChannel(stream)
  await channel.ack()
  const record = await channel.readRecord()
  assert.equal(record.filename, 'source file.txt')
  assert.equal(record.size, content.length)
  await channel.ack()
  const chunks = []
  await channel.readData(record.size, async (piece) => { chunks.push(Buffer.from(piece)) })
  await channel.readStatus()
  await channel.ack()
  stream.end()
  assert.equal(Buffer.concat(chunks).equals(content), true)
  assert.equal((await exited).code, 0)
})

test('the protocol writes a file to a real scp -t -d', { skip: !hasScp() && 'scp is not installed' }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-realscp-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const { stream, exited } = scpStream(['-t', '-d', directory], directory)
  t.after(() => stream.destroy())
  const channel = new ScpChannel(stream)
  await channel.readStatus()
  const content = Buffer.from('written by the plugin protocol\n')
  await channel.sendFileRecord({ mode: 0o640, size: content.length, filename: 'uploaded.bin' })
  await channel.readStatus()
  await channel.write(content)
  await channel.ack()
  await channel.readStatus()
  stream.end()
  assert.equal((await exited).code, 0)
  assert.equal(readFileSync(join(directory, 'uploaded.bin')).equals(content), true)
  if (process.platform !== 'win32') {
    assert.equal(statSync(join(directory, 'uploaded.bin')).mode & 0o777, 0o640 & ~process.umask())
  }
})
