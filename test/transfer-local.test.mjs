/**
 * Tests of the transfer helpers that do not speak a wire protocol: local
 * cancellation, remote text cleanup, chunked local reads and writes, and
 * download targets that are replaced only once they are complete.
 * @module dsh-ssh-session/test/transfer-local
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { abortError, raceAbort } from '../lib/transfer/abort.js'
import { codeOf, localWriteError, openLocalSource, replaceLocalFile, writeAll, withDownloadTarget } from '../lib/transfer/local.js'
import { sanitizeRemoteText } from '../lib/transfer/text.js'
import { workspace } from './session-support.mjs'

test('abortError prefers the signal reason and names a plain cancellation AbortError', () => {
  assert.equal(abortError(undefined).name, 'AbortError')
  assert.equal(abortError(undefined).message, 'File transfer was aborted')
  const reason = new RangeError('deadline passed')
  assert.equal(abortError({ reason }), reason)
  assert.equal(abortError({ reason: 'stop now' }).message, 'stop now')
  assert.equal(abortError({ reason: 5 }).message, '5')
})

test('raceAbort rejects at once when already aborted and removes its listener when the operation settles', async () => {
  const aborted = new AbortController()
  aborted.abort(new Error('cancelled'))
  assert.throws(() => raceAbort(new Promise(() => {}), aborted.signal), /cancelled/)
  // Without a signal, the promise is returned untouched.
  const plain = Promise.resolve('value')
  assert.equal(raceAbort(plain), plain)
  assert.equal(await raceAbort(plain, undefined), 'value')

  const listeners = new Set()
  const signal = {
    aborted: false,
    reason: undefined,
    addEventListener: (_name, listener) => listeners.add(listener),
    removeEventListener: (_name, listener) => listeners.delete(listener),
  }
  assert.equal(await raceAbort(Promise.resolve('ok'), signal), 'ok')
  assert.equal(listeners.size, 0)
  const rejected = raceAbort(Promise.reject(Object.assign(new Error('nope'), { code: 'EBUSY' })), signal)
  await assert.rejects(rejected, (error) => error.code === 'EBUSY')
  assert.equal(listeners.size, 0)

  let abortedWhilePending
  const pendingSignal = {
    aborted: false,
    reason: undefined,
    addEventListener: (_name, listener) => { abortedWhilePending = listener },
    removeEventListener: () => {},
  }
  const pending = raceAbort(new Promise(() => {}), pendingSignal)
  pendingSignal.reason = new Error('stopped midway')
  abortedWhilePending()
  pendingSignal.aborted = true
  await assert.rejects(pending, /stopped midway/)
  // An in-flight operation that rejects after the signal aborted is not left as an unhandled rejection.
  let rejectLate
  const late = new Promise((_resolve, reject) => { rejectLate = reject })
  assert.throws(() => raceAbort(late, aborted.signal), /cancelled/)
  rejectLate(new Error('operation failed later'))
  await new Promise((resolve) => setImmediate(resolve))
})

test('sanitizeRemoteText drops escape sequences and control characters and bounds one line', () => {
  const messy = '\u001b]0;title\u0007\u001b[31mred\u001b[0m\r\nline\twith  spaces\u0000\u0007 end'
  assert.equal(sanitizeRemoteText(messy), 'red line with spaces end')
  assert.equal(sanitizeRemoteText(Buffer.from('from a buffer')), 'from a buffer')
  assert.equal(sanitizeRemoteText('   '), '')
  assert.equal(sanitizeRemoteText('x'.repeat(500)).length, 300)
  assert.equal(sanitizeRemoteText('abcdefghij', 4), 'abcd')
})

test('writeAll respects short writes and reports refused writes as local file errors', async () => {
  const written = []
  const handle = {
    async write(buffer, offset, length) {
      const take = Math.min(2, length)
      written.push(buffer.subarray(offset, offset + take).toString())
      return { bytesWritten: take }
    },
  }
  await writeAll(handle, Buffer.from('abcdefg'))
  assert.deepEqual(written, ['ab', 'cd', 'ef', 'g'])

  // An empty buffer needs no write at all.
  let calls = 0
  await writeAll({ async write() { calls += 1; return { bytesWritten: 0 } } }, Buffer.alloc(0))
  assert.equal(calls, 0)
  await assert.rejects(writeAll({ async write() { return { bytesWritten: 0 } } }, Buffer.from('x')), /no bytes written/)
  await assert.rejects(writeAll({ async write() { throw Object.assign(new Error('secret path /private'), { code: 'EACCES' }) } }, Buffer.from('x')), (error) => {
    assert.equal(error.message, 'cannot write the local file (EACCES)')
    assert.ok(!error.message.includes('/private'))
    return true
  })
  assert.equal(localWriteError({ code: 'ENOSPC' }).message, 'cannot write the local file (ENOSPC)')
  assert.equal(localWriteError(new Error('raw')).message, 'cannot write the local file (error)')
})

test('replaceLocalFile moves a finished temporary file over the target', async (t) => {
  const room = workspace(t)
  const temporary = room.write('temp.part', 'new content')
  const target = room.write('target.txt', 'old content')
  await replaceLocalFile(temporary, target)
  assert.equal(readFileSync(target, 'utf8'), 'new content')
  assert.equal(existsSync(temporary), false)
  // A directory in the target's place cannot be replaced, and the error names the system code only.
  room.dir('blocked')
  await assert.rejects(replaceLocalFile(target, room.path('blocked')), (error) => {
    assert.match(error.message, /^cannot replace the local file \((EISDIR|ENOTEMPTY|EPERM)\)$/)
    return true
  })
  // On Windows the rename is refused with EPERM and the retry's rm with ERR_FS_EISDIR,
  // which is reported by the code the rename has on other systems.
  assert.equal(codeOf({ code: 'ERR_FS_EISDIR' }), 'EISDIR')
})

test('an upload reads its source in chunks and refuses a file that changed', async (t) => {
  const room = workspace(t)
  const size = 150_000
  const content = Buffer.alloc(size)
  for (let index = 0; index < size; index += 1) content[index] = index % 251
  room.write('big.bin', content, 0o640)
  const local = { path: room.path('big.bin'), size }
  const source = await openLocalSource(local)
  try {
    // Windows reports every writable file as 0o666; the bits are advisory there.
    if (process.platform !== 'win32') assert.equal(source.mode & 0o777, 0o640)
    assert.equal(source.size, size)
    const chunks = []
    const sent = await source.pump(async (piece, offset) => {
      chunks.push({ offset, text: piece.toString('binary') })
    })
    assert.equal(sent, size)
    assert.ok(chunks.length >= 3)
    assert.equal(chunks[0].offset, 0)
    let expectedOffset = 0
    for (const chunk of chunks) {
      assert.equal(chunk.offset, expectedOffset)
      expectedOffset += Buffer.byteLength(chunk.text, 'binary')
    }
    assert.equal(Buffer.concat(chunks.map(({ text }) => Buffer.from(text, 'binary'))).equals(content), true)
  } finally {
    await source.close()
  }

  // A source that is gone or is not a regular file is refused.
  await assert.rejects(openLocalSource({ path: room.path('missing'), size: 1 }), /cannot read the local file \(ENOENT\)/)
  room.dir('folder')
  await assert.rejects(openLocalSource({ path: room.path('folder'), size: 0 }), /localPath must name a regular file/)
  // The size must still be the size the path rules resolved.
  await assert.rejects(openLocalSource({ path: room.path('big.bin'), size: size + 1 }), /the local file changed before the upload started/)
  // A file that shrinks while it is pumped is refused, not reported as a short successful upload.
  room.write('shrink.txt', 'abcdef')
  const shrink = await openLocalSource({ path: room.path('shrink.txt'), size: 6 })
  try {
    truncateSync(room.path('shrink.txt'), 2)
    await assert.rejects(shrink.pump(async () => {}), /the local file changed during the upload/)
  } finally {
    await shrink.close()
  }
  // Growing a file does not send beyond the announced size.
  room.write('grow.txt', 'abcd')
  const grow = await openLocalSource({ path: room.path('grow.txt'), size: 4 })
  try {
    appendFileSync(room.path('grow.txt'), 'more')
    const received = []
    assert.equal(await grow.pump(async (piece) => { received.push(piece.toString()) }), 4)
    assert.equal(received.join(''), 'abcd')
  } finally {
    await grow.close()
  }
})

test('withDownloadTarget creates a new local file and refuses to replace an existing one without overwrite', async (t) => {
  const room = workspace(t)
  const local = { given: 'new.txt', path: room.path('new.txt'), parent: room.root, exists: false }
  const result = await withDownloadTarget(local, { overwrite: false, tag: 'test' }, async (open) => {
    const handle = await open()
    await writeAll(handle, Buffer.from('downloaded'))
    await handle.close()
    return { bytes: 10, mode: 0o640 }
  })
  assert.deepEqual(result, { bytes: 10, overwritten: false })
  assert.equal(readFileSync(room.path('new.txt'), 'utf8'), 'downloaded')
  if (process.platform !== 'win32') {
    assert.equal(statSync(room.path('new.txt')).mode & 0o777, 0o640 & ~process.umask())
    assert.equal(statSync(room.path('new.txt')).isFile(), true)
  }

  // An existing target with overwrite false is left untouched, and a race that creates it before open is too.
  room.write('old.txt', 'old')
  const existing = { given: 'old.txt', path: room.path('old.txt'), parent: room.root, exists: true }
  await assert.rejects(withDownloadTarget(existing, { overwrite: false, tag: 'test' }, async (open) => {
    await open()
    return { bytes: 0 }
  }), /local file "old\.txt" already exists; set overwrite to true to replace it/)
  assert.equal(readFileSync(room.path('old.txt'), 'utf8'), 'old')
  const raced = { given: 'race.txt', path: room.path('race.txt'), parent: room.root, exists: false }
  writeFileSync(room.path('race.txt'), 'raced')
  await assert.rejects(withDownloadTarget(raced, { overwrite: false, tag: 'test' }, async (open) => {
    await open()
    return { bytes: 0 }
  }), /local file "race\.txt" already exists/)
  assert.equal(readFileSync(room.path('race.txt'), 'utf8'), 'raced')
})

test('withDownloadTarget writes beside an overwritten file and replaces it only once complete', async (t) => {
  const room = workspace(t)
  room.write('old.txt', 'old content')
  const local = { given: 'old.txt', path: room.path('old.txt'), parent: room.root, exists: true }
  let temporary
  const result = await withDownloadTarget(local, { overwrite: true, tag: 'sftp' }, async (open) => {
    const handle = await open()
    temporary = readdirSync(room.root).find((name) => name.startsWith('.dsh-sftp-') && name.endsWith('.part'))
    assert.ok(temporary !== undefined)
    await writeAll(handle, Buffer.from('new content'))
    await handle.close()
    return { bytes: 11, mode: 0o600 }
  })
  assert.deepEqual(result, { bytes: 11, overwritten: true })
  assert.equal(temporary.startsWith('.dsh-sftp-'), true)
  assert.equal(existsSync(join(room.root, temporary)), false)
  assert.equal(readFileSync(room.path('old.txt'), 'utf8'), 'new content')
  // Exported permissions are applied before the finished file takes the target's place.
  if (process.platform !== 'win32') assert.equal(statSync(room.path('old.txt')).mode & 0o777, 0o600 & ~process.umask())

  // overwrite true with no existing file reports that nothing was replaced.
  const fresh = { given: 'fresh.txt', path: room.path('fresh.txt'), parent: room.root, exists: false }
  const created = await withDownloadTarget(fresh, { overwrite: true, tag: 'scp' }, async (open) => {
    const handle = await open()
    await writeAll(handle, Buffer.from('fresh'))
    await handle.close()
    return { bytes: 5 }
  })
  assert.deepEqual(created, { bytes: 5, overwritten: false })
  assert.equal(readFileSync(room.path('fresh.txt'), 'utf8'), 'fresh')
})

test('a failed or cancelled download leaves no new file and keeps an overwritten one intact', async (t) => {
  const room = workspace(t)
  const failure = new Error('remote side failed')
  const fresh = { given: 'new.txt', path: room.path('new.txt'), parent: room.root, exists: false }
  await assert.rejects(withDownloadTarget(fresh, { overwrite: false, tag: 'test' }, async (open) => {
    const handle = await open()
    await writeAll(handle, Buffer.from('partial'))
    await handle.close()
    throw failure
  }), failure)
  assert.equal(existsSync(room.path('new.txt')), false)

  room.write('old.txt', 'old content')
  const existing = { given: 'old.txt', path: room.path('old.txt'), parent: room.root, exists: true }
  await assert.rejects(withDownloadTarget(existing, { overwrite: true, tag: 'test' }, async (open) => {
    const handle = await open()
    await writeAll(handle, Buffer.from('partial'))
    await handle.close()
    throw failure
  }), failure)
  assert.equal(readFileSync(room.path('old.txt'), 'utf8'), 'old content')
  assert.deepEqual(readdirSync(room.root).sort(), ['old.txt'])

  // Cancellation wins over the protocol error the closed connection produced.
  const stop = new AbortController()
  const reason = new Error('cancelled by the caller')
  await assert.rejects(withDownloadTarget(fresh, { overwrite: false, tag: 'test', signal: stop.signal }, async (open) => {
    const handle = await open()
    stop.abort(reason)
    await handle.close()
    throw new Error('socket closed')
  }), (error) => error === reason)
  assert.equal(existsSync(room.path('new.txt')), false)

  // Failing to replace the target reports the local failure and removes the temporary file.
  room.dir('blocked')
  writeFileSync(join(room.path('blocked'), 'keep.txt'), 'keep')
  const blocked = { given: 'blocked', path: room.path('blocked'), parent: room.root, exists: true }
  await assert.rejects(withDownloadTarget(blocked, { overwrite: true, tag: 'test' }, async (open) => {
    const handle = await open()
    await writeAll(handle, Buffer.from('replacement'))
    await handle.close()
    return { bytes: 11 }
  }), /cannot replace the local file \((EISDIR|ENOTEMPTY|EPERM)\)/)
  assert.deepEqual(readdirSync(room.root).sort(), ['blocked', 'old.txt'])
  assert.equal(readFileSync(join(room.path('blocked'), 'keep.txt'), 'utf8'), 'keep')
})
