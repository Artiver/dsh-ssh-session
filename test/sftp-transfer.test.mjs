/**
 * Integration tests of SFTP uploads and downloads over the local fake host's
 * SFTP subsystem: absolute/home/relative paths through realpath, file bytes,
 * permissions, overwrite and exclusive creation, remote failures, local
 * cleanup and cancellation.
 * @module dsh-ssh-session/test/sftp-transfer
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { downloadSftp, uploadSftp } from '../lib/sftp/transfer.js'
import { loadEntry } from '../lib/hosts.js'
import { parseRemotePath, resolveLocalDownload, resolveLocalUpload } from '../lib/transfer/path.js'
import { startFakeHost } from './fake-host.mjs'
import { ACCOUNT, configForHosts, workspace } from './session-support.mjs'

/** Start a fake host, a workspace and a host entry configured for SFTP. */
async function setup(t, { account = ACCOUNT, hostSettings = {}, configOverrides = {} } = {}) {
  const host = await startFakeHost({ ...account, ...hostSettings })
  t.after(host.close)
  const room = workspace(t)
  const config = configForHosts(t, {
    nas: { host: '127.0.0.1', port: host.port, ...account, fileTransfer: 'sftp' },
  }, configOverrides)
  const entry = loadEntry(config.hostsFile, 'nas')
  return { host, room, config, entry }
}

/** Resolve a workspace upload source; the file must already exist. */
const localUpload = (room, name) => resolveLocalUpload(room.root, name)
/** Resolve a workspace download destination. */
const localDownload = (room, name) => resolveLocalDownload(room.root, name)

test('upload creates a remote file over SFTP without starting a shell or su', async (t) => {
  const { host, room, config, entry } = await setup(t)
  room.write('hello.txt', 'hello sftp', 0o640)
  const result = await uploadSftp({
    config, entry, local: await localUpload(room, 'hello.txt'), remote: parseRemotePath('/home/ubuntu/hello.txt'),
  })
  assert.deepEqual(result, { bytes: 10, overwritten: false })
  assert.equal(host.readRemote('/home/ubuntu/hello.txt').toString(), 'hello sftp')
  if (process.platform !== 'win32') {
    assert.equal(statSync(host.localPath('/home/ubuntu/hello.txt')).mode & 0o777, 0o640 & ~process.umask())
  }
  // Only the SFTP subsystem was opened; no su, shell or scp exec took place.
  assert.ok(host.log.some(([kind]) => kind === 'sftp'))
  assert.equal(host.log.some(([kind]) => kind === 'exec' || kind === 'shell' || kind === 'su'), false)
  // The server saw an OPEN on the absolute path, created exclusively.
  const open = host.log.find(([kind, event]) => kind === 'sftp' && event === 'OPEN')
  assert.equal(open[2], '/home/ubuntu/hello.txt')
  assert.equal((open[3] & 0x20) !== 0, true)
})

test('home-relative and relative paths are resolved through SFTP realpath of the login home', async (t) => {
  const { host, room, config, entry } = await setup(t)
  host.writeRemote('/home/ubuntu/docs/.keep', '')
  host.writeRemote('/home/ubuntu/sub/.keep', '')
  room.write('a.txt', 'A')
  room.write('b.txt', 'B')
  const home = await uploadSftp({
    config, entry, local: await localUpload(room, 'a.txt'), remote: parseRemotePath('~/docs/a.txt'),
  })
  assert.deepEqual(home, { bytes: 1, overwritten: false })
  assert.equal(host.readRemote('/home/ubuntu/docs/a.txt').toString(), 'A')
  const relative = await uploadSftp({
    config, entry, local: await localUpload(room, 'b.txt'), remote: parseRemotePath('sub/b.txt'),
  })
  assert.deepEqual(relative, { bytes: 1, overwritten: false })
  assert.equal(host.readRemote('/home/ubuntu/sub/b.txt').toString(), 'B')
  assert.ok(host.log.some(([kind, event, path]) => kind === 'sftp' && event === 'REALPATH' && path === '.'))
  assert.ok(host.log.some(([kind, event, path]) => kind === 'sftp' && event === 'OPEN' && path === '/home/ubuntu/sub/b.txt'))

  // A relative download resolves its source the same way.
  const local = await localDownload(room, 'back.txt')
  const result = await downloadSftp({ config, entry, local, remote: parseRemotePath('~/docs/a.txt') })
  assert.deepEqual(result, { bytes: 1, overwritten: false })
  assert.equal(readFileSync(room.path('back.txt'), 'utf8'), 'A')
})

test('a remote path with spaces, quotes and shell syntax is sent literally over SFTP', async (t) => {
  const { host, room, config, entry } = await setup(t)
  room.write('payload.txt', 'literal')
  const name = "a b'c$(touch pwned);d.txt"
  const remote = parseRemotePath(`/home/ubuntu/${name}`)
  const result = await uploadSftp({ config, entry, local: await localUpload(room, 'payload.txt'), remote })
  assert.deepEqual(result, { bytes: 7, overwritten: false })
  assert.equal(host.readRemote(`/home/ubuntu/${name}`).toString(), 'literal')
  assert.equal(host.existsRemote('/home/ubuntu/pwned'), false)
  const local = await localDownload(room, 'back.txt')
  const back = await downloadSftp({ config, entry, local, remote })
  assert.deepEqual(back, { bytes: 7, overwritten: false })
  assert.equal(readFileSync(room.path('back.txt'), 'utf8'), 'literal')
})

test('empty and multi-chunk files transfer byte for byte in both directions over SFTP', async (t) => {
  const { host, room, config, entry } = await setup(t)
  room.write('empty.bin', '')
  const empty = await uploadSftp({
    config, entry, local: await localUpload(room, 'empty.bin'), remote: parseRemotePath('/home/ubuntu/empty.bin'),
  })
  assert.deepEqual(empty, { bytes: 0, overwritten: false })
  assert.equal(host.readRemote('/home/ubuntu/empty.bin').length, 0)
  const emptyBack = await downloadSftp({
    config, entry, local: await localDownload(room, 'empty-back.bin'), remote: parseRemotePath('/home/ubuntu/empty.bin'),
  })
  assert.deepEqual(emptyBack, { bytes: 0, overwritten: false })
  assert.equal(readFileSync(room.path('empty-back.bin')).length, 0)

  const size = 150_000
  const content = Buffer.alloc(size)
  for (let index = 0; index < size; index += 1) content[index] = (index * 17 + 3) % 256
  room.write('big.bin', content)
  const uploaded = await uploadSftp({
    config, entry, local: await localUpload(room, 'big.bin'), remote: parseRemotePath('/home/ubuntu/big.bin'),
  })
  assert.deepEqual(uploaded, { bytes: size, overwritten: false })
  assert.equal(host.readRemote('/home/ubuntu/big.bin').equals(content), true)
  const downloaded = await downloadSftp({
    config, entry, local: await localDownload(room, 'big-back.bin'), remote: parseRemotePath('/home/ubuntu/big.bin'),
  })
  assert.deepEqual(downloaded, { bytes: size, overwritten: false })
  assert.equal(readFileSync(room.path('big-back.bin')).equals(content), true)
  // Multiple READ and WRITE requests were needed for the chunked transfer.
  assert.ok(host.log.filter(([kind, event]) => kind === 'sftp' && event === 'WRITE').length >= 3)
  assert.ok(host.log.filter(([kind, event]) => kind === 'sftp' && event === 'READ').length >= 3)
})

test('download applies the remote permission bits to the new local file', async (t) => {
  const { host, room, config, entry } = await setup(t)
  host.writeRemote('/home/ubuntu/perm.txt', 'perm', 0o751)
  const local = await localDownload(room, 'perm.txt')
  const result = await downloadSftp({ config, entry, local, remote: parseRemotePath('/home/ubuntu/perm.txt') })
  assert.deepEqual(result, { bytes: 4, overwritten: false })
  assert.equal(readFileSync(room.path('perm.txt'), 'utf8'), 'perm')
  if (process.platform !== 'win32') {
    assert.equal(statSync(room.path('perm.txt')).mode & 0o777, 0o751 & ~process.umask())
  }
})

test('upload refuses an existing remote file unless overwrite is set, and reports overwritten accurately', async (t) => {
  const { host, room, config, entry } = await setup(t)
  room.write('new.txt', 'new content')
  host.writeRemote('/home/ubuntu/target.txt', 'old content', 0o600)
  const local = await localUpload(room, 'new.txt')
  const remote = parseRemotePath('/home/ubuntu/target.txt')
  await assert.rejects(uploadSftp({ config, entry, local, remote }), /remote path "\/home\/ubuntu\/target\.txt" already exists; set overwrite to true to replace it/)
  assert.equal(host.readRemote('/home/ubuntu/target.txt').toString(), 'old content')
  assert.equal(host.log.some(([kind, event]) => kind === 'sftp' && event === 'OPEN'), false)

  const replaced = await uploadSftp({ config, entry, local, remote, overwrite: true })
  assert.deepEqual(replaced, { bytes: 11, overwritten: true })
  assert.equal(host.readRemote('/home/ubuntu/target.txt').toString(), 'new content')
  if (process.platform !== 'win32') assert.equal(statSync(host.localPath('/home/ubuntu/target.txt')).mode & 0o777, 0o600 & ~process.umask())

  const fresh = await uploadSftp({
    config, entry, local, remote: parseRemotePath('/home/ubuntu/fresh.txt'), overwrite: true,
  })
  assert.deepEqual(fresh, { bytes: 11, overwritten: false })
  assert.equal(host.readRemote('/home/ubuntu/fresh.txt').toString(), 'new content')

  // A directory in the remote target's place is refused before opening it.
  host.writeRemote('/home/ubuntu/folder/.keep', '')
  await assert.rejects(uploadSftp({ config, entry, local, remote: parseRemotePath('/home/ubuntu/folder') }), /remote path "\/home\/ubuntu\/folder" is not a regular file/)
  await assert.rejects(uploadSftp({ config, entry, local, remote: parseRemotePath('/home/ubuntu/folder'), overwrite: true }), /is not a regular file/)
})

test('a target created between the stat probe and an exclusive open is reported as existing', async (t) => {
  const { host, room, config, entry } = await setup(t, { hostSettings: { sftp: { createBeforeOpen: true } } })
  room.write('new.txt', 'new content')
  await assert.rejects(uploadSftp({
    config, entry, local: await localUpload(room, 'new.txt'), remote: parseRemotePath('/home/ubuntu/race.txt'),
  }), /remote path "\/home\/ubuntu\/race\.txt" already exists; set overwrite to true to replace it/)
  assert.equal(host.readRemote('/home/ubuntu/race.txt').toString(), 'raced')
})

test('download reports a missing remote file, a directory and an invalid remote size', async (t) => {
  const { host, room, config, entry } = await setup(t)
  await assert.rejects(downloadSftp({
    config, entry, local: await localDownload(room, 'missing.txt'), remote: parseRemotePath('/home/ubuntu/missing.txt'),
  }), /remote path "\/home\/ubuntu\/missing\.txt" does not exist \(No such file or directory\)/)
  assert.equal(existsSync(room.path('missing.txt')), false)

  host.writeRemote('/home/ubuntu/folder/.keep', '')
  await assert.rejects(downloadSftp({
    config, entry, local: await localDownload(room, 'folder.txt'), remote: parseRemotePath('/home/ubuntu/folder'),
  }), /remote path "\/home\/ubuntu\/folder" is not a regular file/)
  assert.equal(existsSync(room.path('folder.txt')), false)

  // A server that reports an invalid size is refused before a local file is opened.
  const bad = await setup(t, { hostSettings: { sftp: { sizeOverride: Number.MAX_SAFE_INTEGER + 1 } } })
  bad.host.writeRemote('/home/ubuntu/bad.bin', 'data')
  await assert.rejects(downloadSftp({
    config: bad.config, entry: bad.entry, local: await localDownload(bad.room, 'bad.bin'), remote: parseRemotePath('/home/ubuntu/bad.bin'),
  }), /the remote file has an invalid size/)
  assert.equal(existsSync(bad.room.path('bad.bin')), false)
})

test('remote SFTP failures are reported safely and leave no partial local file', async (t) => {
  const room = workspace(t)
  const cases = [
    ['failRealpath', '~/a.txt', /remote sftp realpath failed/],
    ['failStat', '/home/ubuntu/a.txt', /remote sftp stat failed/],
    ['failOpen', '/home/ubuntu/a.txt', /remote sftp open failed/],
    ['noHome', '~/a.txt', /the remote SFTP server returned no home directory/],
  ]
  for (const [key, remotePath, expected] of cases) {
    const { config, entry } = await setup(t, { hostSettings: { sftp: { [key]: true } } })
    room.write('new.txt', 'data')
    await assert.rejects(uploadSftp({
      config, entry, local: await localUpload(room, 'new.txt'), remote: parseRemotePath(remotePath),
    }), expected, key)
  }

  // A read failure while writing leaves the remote partial file (uploads are not atomic), but reports the error.
  const failingWrite = await setup(t, { hostSettings: { sftp: { failWrite: true } } })
  failingWrite.room.write('write.txt', 'data')
  await assert.rejects(uploadSftp({
    config: failingWrite.config,
    entry: failingWrite.entry,
    local: await localUpload(failingWrite.room, 'write.txt'),
    remote: parseRemotePath('/home/ubuntu/partial.txt'),
  }), /remote sftp write failed/)
  assert.equal(failingWrite.host.existsRemote('/home/ubuntu/partial.txt'), true)

  const failingClose = await setup(t, { hostSettings: { sftp: { failClose: true } } })
  failingClose.room.write('close.txt', 'data')
  await assert.rejects(uploadSftp({
    config: failingClose.config,
    entry: failingClose.entry,
    local: await localUpload(failingClose.room, 'close.txt'),
    remote: parseRemotePath('/home/ubuntu/closed.txt'),
  }), /remote sftp close failed/)

  // A remote read or close failure during download removes the fresh local target.
  for (const key of ['failOpen', 'failRead', 'failClose']) {
    const bad = await setup(t, { hostSettings: { sftp: { [key]: true } } })
    bad.host.writeRemote('/home/ubuntu/source.bin', Buffer.alloc(70_000, 'x'))
    await assert.rejects(downloadSftp({
      config: bad.config, entry: bad.entry, local: await localDownload(bad.room, 'target.bin'), remote: parseRemotePath('/home/ubuntu/source.bin'),
    }), /remote sftp (open|read|close) failed/, key)
    assert.equal(existsSync(bad.room.path('target.bin')), false, key)
    assert.deepEqual(readdirSync(bad.room.root), [], key)
  }

  // An empty DATA response before the declared size is reached is an error and cleans up too.
  const empty = await setup(t, { hostSettings: { sftp: { emptyRead: true } } })
  empty.host.writeRemote('/home/ubuntu/source.bin', 'nonempty')
  await assert.rejects(downloadSftp({
    config: empty.config, entry: empty.entry, local: await localDownload(empty.room, 'target.bin'), remote: parseRemotePath('/home/ubuntu/source.bin'),
  }), /the download ended before the declared size was received/)
  assert.equal(existsSync(empty.room.path('target.bin')), false)

  // A status message from the server is reduced to one printable, bounded line.
  const noisy = await setup(t, { hostSettings: { sftp: { failOpen: { code: 4, message: 'bad \u001b[31mred\u001b[0m\r\nsecond line' } } } })
  noisy.room.write('new.txt', 'data')
  await assert.rejects(uploadSftp({
    config: noisy.config, entry: noisy.entry, local: await localUpload(noisy.room, 'new.txt'), remote: parseRemotePath('/home/ubuntu/a.txt'),
  }), (error) => {
    assert.match(error.message, /^remote sftp open failed: /)
    assert.ok(!error.message.includes('\u001b'))
    assert.ok(!error.message.includes('\n'))
    return true
  })
})

test('download overwrite replaces the local file only after complete data, and keeps it on failure', async (t) => {
  const { host, room, config, entry } = await setup(t)
  host.writeRemote('/home/ubuntu/new.txt', 'replacement content', 0o600)
  room.write('local.txt', 'old content', 0o640)
  const local = await localDownload(room, 'local.txt')
  await assert.rejects(downloadSftp({
    config, entry, local, remote: parseRemotePath('/home/ubuntu/new.txt'),
  }), /local file "local\.txt" already exists; set overwrite to true to replace it/)
  assert.equal(readFileSync(room.path('local.txt'), 'utf8'), 'old content')

  const replaced = await downloadSftp({
    config, entry, local, remote: parseRemotePath('/home/ubuntu/new.txt'), overwrite: true,
  })
  assert.deepEqual(replaced, { bytes: 19, overwritten: true })
  assert.equal(readFileSync(room.path('local.txt'), 'utf8'), 'replacement content')
  if (process.platform !== 'win32') assert.equal(statSync(room.path('local.txt')).mode & 0o777, 0o600 & ~process.umask())

  // A failure while downloading over an existing target keeps the old content and leaves no temporary file.
  const failing = await setup(t, { hostSettings: { sftp: { failRead: true } } })
  failing.host.writeRemote('/home/ubuntu/source.bin', Buffer.alloc(70_000, 'y'))
  failing.room.write('old.bin', 'old')
  await assert.rejects(downloadSftp({
    config: failing.config,
    entry: failing.entry,
    local: await localDownload(failing.room, 'old.bin'),
    remote: parseRemotePath('/home/ubuntu/source.bin'),
    overwrite: true,
  }), /remote sftp read failed/)
  assert.equal(readFileSync(failing.room.path('old.bin'), 'utf8'), 'old')
  assert.deepEqual(readdirSync(failing.room.root), ['old.bin'])
})

test('cancelling an SFTP transfer aborts it and cleans up; a pre-aborted call never connects', async (t) => {
  const { host, room, config, entry } = await setup(t, {
    hostSettings: { sftp: { delayReadMs: 60 } },
  })
  host.writeRemote('/home/ubuntu/slow.bin', Buffer.alloc(150_000, 'z'))
  const stop = new AbortController()
  const reason = new Error('sftp download cancelled')
  const pending = downloadSftp({
    config, entry, local: await localDownload(room, 'slow.bin'), remote: parseRemotePath('/home/ubuntu/slow.bin'), signal: stop.signal,
  })
  const deadline = Date.now() + 5_000
  while (!host.log.some(([kind, event]) => kind === 'sftp' && event === 'READ') && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  stop.abort(reason)
  await assert.rejects(pending, (error) => error === reason)
  assert.equal(existsSync(room.path('slow.bin')), false)

  // A pre-aborted signal fails before a connection is made.
  const pre = await setup(t)
  pre.room.write('a.txt', 'a')
  const aborted = new AbortController()
  const abortedReason = new Error('already cancelled')
  aborted.abort(abortedReason)
  await assert.rejects(uploadSftp({
    config: pre.config, entry: pre.entry, local: await localUpload(pre.room, 'a.txt'), remote: parseRemotePath('/home/ubuntu/a.txt'), signal: aborted.signal,
  }), (error) => error === abortedReason)
  await assert.rejects(downloadSftp({
    config: pre.config, entry: pre.entry, local: await localDownload(pre.room, 'a.txt'), remote: parseRemotePath('/home/ubuntu/a.txt'), signal: aborted.signal,
  }), (error) => error === abortedReason)
  assert.deepEqual(pre.host.log, [])
})
