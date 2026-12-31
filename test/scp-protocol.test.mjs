/**
 * Unit tests of the classic SCP wire protocol and the remote scp command
 * templates: fixed argument quoting, C/T record parsing, status responses,
 * exact-size data reads, backpressure and cancellation.
 * @module dsh-ssh-session/test/scp-protocol
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Duplex } from 'node:stream'
import { EventEmitter } from 'node:events'
import { parseRemotePath } from '../lib/transfer/path.js'
import { sanitizeRemoteText } from '../lib/transfer/text.js'
import { quotePosix, scpSinkCommand, scpSourceCommand } from '../lib/scp/command.js'
import {
  ScpChannel, ScpProtocolError, ScpRemoteError, formatFileRecord, parseFileRecord,
} from '../lib/scp/protocol.js'
import { looksLikeMissingRemoteFile } from '../lib/scp/transfer.js'

/** A duplex stream whose readable side is fed by the test and whose writes are collected, not echoed. */
class ScriptedStream extends Duplex {
  constructor() {
    super()
    this.writes = []
    this.seenError = undefined
  }
  _read() {}
  _write(chunk, _encoding, callback) {
    this.writes.push(Buffer.from(chunk))
    callback()
  }
  feed(...chunks) {
    for (const chunk of chunks) this.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'))
  }
  finish() {
    this.push(null)
  }
}

/** A writable stream for backpressure tests. */
class BlockedStream extends EventEmitter {
  constructor() {
    super()
    this.writes = []
  }
  async *[Symbol.asyncIterator]() {
    // No readable input is needed for write tests.
  }
  write(data) {
    this.writes.push(Buffer.from(data))
    return false
  }
}

test('quotePosix wraps a path in one shell word and refuses NUL', () => {
  assert.equal(quotePosix('/home/u/file.txt'), "'/home/u/file.txt'")
  assert.equal(quotePosix('a b'), "'a b'")
  assert.equal(quotePosix(''), "''")
  assert.equal(quotePosix("it's"), "'it'\\''s'")
  assert.equal(quotePosix('$(touch /tmp/x); rm -rf /'), "'$(touch /tmp/x); rm -rf /'")
  assert.throws(() => quotePosix('a\0b'), /must not contain NUL/)
})

test('the remote scp commands quote every argument and keep relative paths off option parsing', () => {
  assert.equal(scpSourceCommand(parseRemotePath('/home/u/a b')), "scp -f '/home/u/a b'")
  assert.equal(scpSourceCommand(parseRemotePath('file.txt')), "scp -f './file.txt'")
  assert.equal(scpSourceCommand(parseRemotePath('~/sub/f')), "scp -f './sub/f'")
  assert.equal(scpSourceCommand(parseRemotePath('-r')), "scp -f './-r'")
  assert.equal(scpSourceCommand(parseRemotePath("/tmp/a'b")), "scp -f '/tmp/a'\\''b'")
  assert.equal(scpSourceCommand(parseRemotePath('/a/../b')), "scp -f '/b'")

  assert.equal(scpSinkCommand(parseRemotePath('/home/u/file')), "scp -t -d '/home/u'")
  assert.equal(scpSinkCommand(parseRemotePath('/file')), "scp -t -d '/'")
  assert.equal(scpSinkCommand(parseRemotePath('~/file')), "scp -t -d '.'")
  assert.equal(scpSinkCommand(parseRemotePath('file')), "scp -t -d '.'")
  assert.equal(scpSinkCommand(parseRemotePath('sub/file')), "scp -t -d './sub'")
  assert.equal(scpSinkCommand(parseRemotePath("/tmp/a'b/file")), "scp -t -d '/tmp/a'\\''b'")
  assert.equal(scpSinkCommand(parseRemotePath('a/../sub/file')), "scp -t -d './sub'")
  assert.equal(scpSinkCommand(parseRemotePath('sub/../-rf')), "scp -t -d '.'")
})

test('looksLikeMissingRemoteFile matches missing-file messages only', () => {
  for (const text of [
    'scp: /x: No such file or directory',
    'scp: x: No such file',
    'path does not exist',
    '没有那个文件或目录',
    '文件不存在',
  ]) assert.equal(looksLikeMissingRemoteFile(text), true, text)
  for (const text of ['Permission denied', 'scp: /x: Is a directory', 'Connection closed', 'protocol error']) {
    assert.equal(looksLikeMissingRemoteFile(text), false, text)
  }
})

test('C records parse with a bounded mode, size and single base name', () => {
  assert.deepEqual(parseFileRecord('C0644 123 notes.txt'), { mode: 0o644, size: 123, filename: 'notes.txt' })
  assert.deepEqual(parseFileRecord('C4755 0 a b c'), { mode: 0o4755, size: 0, filename: 'a b c' })
  assert.deepEqual(parseFileRecord(`C0000 ${Number.MAX_SAFE_INTEGER} x`), { mode: 0, size: Number.MAX_SAFE_INTEGER, filename: 'x' })
  for (const line of [
    'C644 1 x', 'C06444 1 x', 'C0888 1 x', 'C0644 12.5 x', 'C0644 -1 x', 'C0644 1',
    'C0644 1 ', 'C0644 1 a/b', 'C0644 1 .', 'C0644 1 ..', 'C0644 1 a\0b', 'D0755 0 dir', '',
  ]) {
    assert.throws(() => parseFileRecord(line), (error) => {
      assert.ok(error instanceof ScpProtocolError, line)
      assert.match(error.message, /invalid SCP (file record|file size|file name)/, line)
      return true
    })
  }
  assert.throws(() => parseFileRecord('C0644 9007199254740992 x'), /invalid SCP file size/)
})

test('formatFileRecord writes a four-digit octal mode and refuses names that would break the protocol', () => {
  assert.equal(formatFileRecord({ mode: 0o644, size: 6, filename: 'a b.txt' }), 'C0644 6 a b.txt\n')
  assert.equal(formatFileRecord({ mode: 0o104755, size: 0, filename: 'x' }), 'C4755 0 x\n')
  assert.equal(formatFileRecord({ mode: 0, size: 0, filename: 'empty' }), 'C0000 0 empty\n')
  for (const size of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '5']) {
    assert.throws(() => formatFileRecord({ mode: 0o644, size, filename: 'x' }), /the local file size is not a safe integer/)
  }
  for (const filename of ['', '.', '..', 'a/b', 'a\rb', 'a\nb', 'a\0b']) {
    assert.throws(() => formatFileRecord({ mode: 0o644, size: 1, filename }), /not valid for the SCP protocol/, JSON.stringify(filename))
  }
  assert.equal(formatFileRecord({ mode: 0o644, size: 1, filename: 'b'.repeat(200) }), `C0644 1 ${'b'.repeat(200)}\n`)
})

test('readStatus returns on NUL and turns error statuses into sanitized remote or protocol errors', async () => {
  const stream = new ScriptedStream()
  const channel = new ScpChannel(stream)
  stream.feed(Buffer.from([0]))
  await channel.readStatus()

  stream.feed(Buffer.from('\x01scp: permission denied \u001b[31mhere\u001b[0m\n'))
  await assert.rejects(channel.readStatus(), (error) => {
    assert.ok(error instanceof ScpRemoteError)
    assert.equal(error.message, 'scp: permission denied here')
    assert.equal(error.fatal, false)
    return true
  })
  stream.feed(Buffer.from([2]), 'fatal: disk\rfull\n')
  await assert.rejects(channel.readStatus(), (error) => {
    assert.ok(error instanceof ScpRemoteError)
    assert.equal(error.message, 'fatal: disk full')
    assert.equal(error.fatal, true)
    return true
  })
  stream.feed(Buffer.from('\x01\n'))
  await assert.rejects(channel.readStatus(), (error) => error instanceof ScpRemoteError && error.message === 'the remote scp reported an error')
  stream.feed(Buffer.from('unexpected line\n'))
  await assert.rejects(channel.readStatus(), (error) => {
    assert.ok(error instanceof ScpProtocolError)
    assert.match(error.message, /unexpected SCP status: unexpected line/)
    return true
  })
  // A reader that starts after the stream ended reports an unexpected ending instead of hanging.
  const ended = new ScriptedStream()
  ended.finish()
  await assert.rejects(new ScpChannel(ended).readStatus(), /the remote SCP stream ended unexpectedly/)
})

test('readRecord skips acknowledged T records and rejects directories, unknown records and NULs', async () => {
  const stream = new ScriptedStream()
  const channel = new ScpChannel(stream)
  stream.feed('T1700000000 0 1700000000 0\nC0755 3 hi\n')
  assert.deepEqual(await channel.readRecord(), { mode: 0o755, size: 3, filename: 'hi' })
  assert.deepEqual(stream.writes, [Buffer.from([0])])
  assert.deepEqual(channel.chunk.subarray(channel.offset).toString(), '') // all consumed

  stream.feed('D0755 0 folder\n')
  await assert.rejects(channel.readRecord(), /directory transfers are not supported/)
  stream.feed('Tbad record\n')
  await assert.rejects(channel.readRecord(), /invalid SCP timestamp record/)
  stream.feed(Buffer.from([0]))
  await assert.rejects(channel.readRecord(), /unexpected NUL byte in an SCP record/)
  stream.feed('Xunknown\n')
  await assert.rejects(channel.readRecord(), /unexpected SCP record: Xunknown/)
  stream.feed('\x01remote error\r\n')
  await assert.rejects(channel.readRecord(), (error) => error instanceof ScpRemoteError && error.message === 'remote error')
  stream.feed('\x02fatal error\n')
  await assert.rejects(channel.readRecord(), (error) => error instanceof ScpRemoteError && error.fatal === true)
  stream.feed('\x01\n')
  await assert.rejects(channel.readRecord(), (error) => error instanceof ScpRemoteError && error.message === 'the remote scp reported an error')
  stream.finish()
  await assert.rejects(channel.readRecord(), /the remote SCP stream ended unexpectedly/)
})

test('control lines are bounded and can be cancelled while waiting for data', async () => {
  const bounded = new ScriptedStream()
  const channel = new ScpChannel(bounded, { maxErrorLine: 5, maxRecordLine: 10 })
  bounded.feed('\x01toolong\n')
  await assert.rejects(channel.readStatus(), /the remote SCP control line is too long/)
  const boundedRecord = new ScriptedStream()
  boundedRecord.feed('C0644 1234567890123 x\n')
  await assert.rejects(new ScpChannel(boundedRecord, { maxRecordLine: 10 }).readRecord(), /the remote SCP control line is too long/)

  const stop = new AbortController()
  const silent = new EventEmitter()
  silent.on = EventEmitter.prototype.on
  silent[Symbol.asyncIterator] = () => ({ next: () => new Promise(() => {}) })
  const waiting = new ScpChannel(silent)
  const reason = new Error('caller cancelled')
  const pending = waiting.readStatus(stop.signal)
  stop.abort(reason)
  await assert.rejects(pending, (error) => error === reason)
  // An already-aborted signal fails before touching the stream.
  const pre = new AbortController()
  pre.abort(new Error('already stopped'))
  await assert.rejects(new ScpChannel(silent).readRecord(pre.signal), /already stopped/)
})

test('readData delivers the exact declared size across chunks and leaves following bytes for the next read', async () => {
  const stream = new ScriptedStream()
  const channel = new ScpChannel(stream)
  stream.feed(Buffer.from('ab'))
  const pieces = []
  await channel.readData(5, async (piece) => {
    pieces.push(piece.toString())
    // The second chunk arrives once the first has been delivered: a stream hands over
    // everything buffered before a read as one chunk on some Node versions.
    if (pieces.length === 1) stream.feed(Buffer.from('cdef'))
  })
  assert.deepEqual(pieces, ['ab', 'cde'])
  assert.equal(await channel.readByte(), 'f'.charCodeAt(0))
  stream.feed('g')
  assert.equal(await channel.readByte(), 'g'.charCodeAt(0))
  // One chunk longer than the declared size is cut, and the rest stays for the next read.
  const merged = new ScriptedStream()
  const mergedChannel = new ScpChannel(merged)
  merged.feed(Buffer.from('abcdef'))
  const whole = []
  await mergedChannel.readData(5, async (piece) => { whole.push(piece.toString()) })
  assert.deepEqual(whole, ['abcde'])
  assert.equal(await mergedChannel.readByte(), 'f'.charCodeAt(0))

  // Zero bytes reads nothing and never waits for input.
  let called = false
  await channel.readData(0, async () => { called = true })
  assert.equal(called, false)
  // An early end is a protocol error, and a failing sink aborts the read.
  const short = new ScriptedStream()
  const shortChannel = new ScpChannel(short)
  short.feed('ab')
  short.finish()
  await assert.rejects(shortChannel.readData(6, async () => {}), /the remote SCP stream ended unexpectedly/)
  const failing = new ScriptedStream()
  const failingChannel = new ScpChannel(failing)
  failing.feed('abcdef')
  const sinkError = new Error('local disk full')
  await assert.rejects(failingChannel.readData(6, async () => { throw sinkError }), (error) => error === sinkError)
})

test('writing handles backpressure, stream errors, closed streams and cancellation', async () => {
  const stream = new ScriptedStream()
  const channel = new ScpChannel(stream)
  await channel.ack()
  // The error line a remote scp writes: 0x01, the sanitized text, a newline.
  await channel.write(Buffer.from(`\x01${sanitizeRemoteText('line one\nline two\u001b[31m!\u001b[0m').replaceAll('\n', ' ')}\n`))
  await channel.sendFileRecord({ mode: 0o644, size: 2, filename: 'a.txt' })
  await channel.write('', undefined)
  assert.deepEqual(stream.writes.map((buffer) => buffer.toString('latin1')), ['\0', '\x01line one line two !\n', 'C0644 2 a.txt\n'])

  // Backpressure waits for drain, then for error or close when the peer fails instead.
  const blocked = new BlockedStream()
  const backpressured = new ScpChannel(blocked)
  let settled = false
  const drained = backpressured.ack().then(() => { settled = true })
  await Promise.resolve()
  assert.equal(settled, false)
  blocked.emit('drain')
  await drained
  assert.equal(settled, true)

  const errored = new BlockedStream()
  const failing = new ScpChannel(errored)
  const onError = failing.ack()
  await Promise.resolve()
  errored.emit('error', new Error('boom \u001b[31mprivate\u001b[0m'))
  await assert.rejects(onError, (error) => {
    assert.ok(error instanceof ScpProtocolError)
    assert.match(error.message, /^the remote SCP stream failed \(boom private\)$/)
    return true
  })
  assert.equal(errored.listenerCount('drain'), 0)
  assert.equal(errored.listenerCount('close'), 0)

  const closed = new BlockedStream()
  const closedChannel = new ScpChannel(closed)
  const onClose = closedChannel.ack()
  await Promise.resolve()
  closed.emit('close')
  await assert.rejects(onClose, /the remote SCP stream closed during a write/)
  assert.equal(closed.listenerCount('error'), 1) // only the constructor's listener stays

  const throwingStream = new EventEmitter()
  throwingStream[Symbol.asyncIterator] = () => ({ next: () => new Promise(() => {}) })
  throwingStream.write = () => { throw Object.assign(new Error('socket is gone'), { code: 'EPIPE' }) }
  await assert.rejects(new ScpChannel(throwingStream).ack(), /the remote SCP stream rejected a write/)
  // A cancelled write rejects before writing anything.
  const stop = new AbortController()
  stop.abort(new Error('cancelled before write'))
  const untouched = new ScriptedStream()
  await assert.rejects(new ScpChannel(untouched).ack(stop.signal), /cancelled before write/)
  assert.deepEqual(untouched.writes, [])
})
