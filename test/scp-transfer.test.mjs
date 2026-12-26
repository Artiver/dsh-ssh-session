/**
 * Integration tests of SCP uploads and downloads over the local fake host's
 * `scp -f` / `scp -t -d` exec peer: single files, absolute/home/relative
 * paths, quoting, overwrite rules, errors, cancellation and cleanup.
 * @module dsh-ssh-session/test/scp-transfer
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { uploadScp, downloadScp } from '../lib/scp/transfer.js'
import { loadEntry } from '../lib/hosts.js'
import { parseRemotePath, resolveLocalDownload, resolveLocalUpload } from '../lib/transfer/path.js'
import { startFakeHost } from './fake-host.mjs'
import { ACCOUNT, configForHosts, workspace } from './session-support.mjs'

/** Start a fake host, a workspace and a host entry configured for SCP. */
async function setup(t, { account = ACCOUNT, hostSettings = {}, configOverrides = {}, fileTransfer = 'scp' } = {}) {
  const host = await startFakeHost({ ...account, ...hostSettings })
  t.after(host.close)
  const room = workspace(t)
  const config = configForHosts(t, {
    nas: { host: '127.0.0.1', port: host.port, ...account, fileTransfer },
  }, configOverrides)
  const entry = loadEntry(config.hostsFile, 'nas')
  return { host, room, config, entry }
}

/** Resolve a workspace upload source; the file must already exist. */
const localUpload = (room, name) => resolveLocalUpload(room.root, name)

/** Normalized result for comparison without relying on platform path separators in assertions. */
const remotePath = (path) => parseRemotePath(path)

test('upload creates a missing remote file through scp -t -d and reports its bytes and origin', async (t) => {
  const { host, room, config, entry } = await setup(t)
  room.write('hello.txt', 'hello scp', 0o640)
  const local = await localUpload(room, 'hello.txt')
  const remote = remotePath('/home/ubuntu/hello.txt')
  assert.equal(remote.normalized, '/home/ubuntu/hello.txt')
  const result = await uploadScp({ config, entry, local, remote })
  assert.deepEqual(result, { bytes: 9, overwritten: false })
  assert.equal(host.readRemote('/home/ubuntu/hello.txt').toString(), 'hello scp')
  if (process.platform !== 'win32') {
    assert.equal(statSync(host.localPath('/home/ubuntu/hello.txt')).mode & 0o777, 0o640 & ~process.umask())
  }
  // It probed with scp -f first, then wrote with scp -t -d, quoting both paths.
  assert.ok(host.log.some(([kind, command]) => kind === 'exec' && command === "scp -f '/home/ubuntu/hello.txt'"))
  assert.ok(host.log.some(([kind, command]) => kind === 'exec' && command === "scp -t -d '/home/ubuntu'"))
  assert.deepEqual(host.log.filter(([kind]) => kind === 'scp').map(([, mode, arg]) => [mode, arg]), [
    ['source', '/home/ubuntu/hello.txt'],
    ['sink', '/home/ubuntu'],
  ])
})

test('upload resolves home-relative and relative remote paths against the login home', async (t) => {
  const { host, room, config, entry } = await setup(t)
  room.write('a.txt', 'A')
  room.write('b.txt', 'B')
  host.writeRemote('/home/ubuntu/docs/.keep', '')
  host.writeRemote('/home/ubuntu/sub/.keep', '')
  const home = await uploadScp({
    config, entry, local: await localUpload(room, 'a.txt'), remote: parseRemotePath('~/docs/a.txt'),
  })
  assert.deepEqual(home, { bytes: 1, overwritten: false })
  assert.equal(host.readRemote('/home/ubuntu/docs/a.txt').toString(), 'A')
  const relative = await uploadScp({
    config, entry, local: await localUpload(room, 'b.txt'), remote: parseRemotePath('sub/b.txt'),
  })
  assert.deepEqual(relative, { bytes: 1, overwritten: false })
  assert.equal(host.readRemote('/home/ubuntu/sub/b.txt').toString(), 'B')
  // Home-relative and relative commands still use scp paths relative to the login home.
  assert.ok(host.log.some(([kind, command]) => kind === 'exec' && command === "scp -t -d './docs'"))
  assert.ok(host.log.some(([kind, command]) => kind === 'exec' && command === "scp -t -d './sub'"))
})

test('a remote file name with spaces, quotes and shell syntax is written literally', async (t) => {
  const { host, room, config, entry } = await setup(t)
  room.write('payload.txt', 'literal')
  const name = "a b'c$(touch pwned);d.txt"
  const remote = parseRemotePath(`/home/ubuntu/${name}`)
  const result = await uploadScp({ config, entry, local: await localUpload(room, 'payload.txt'), remote })
  assert.deepEqual(result, { bytes: 7, overwritten: false })
  assert.equal(host.readRemote(`/home/ubuntu/${name}`).toString(), 'literal')
  assert.equal(host.existsRemote('/home/ubuntu/pwned'), false)
  assert.ok(host.log.some(([kind, command]) => kind === 'exec' && command.includes("'\\''")))
  // Download reads that exact file back to the chosen local path.
  const local = await resolveLocalDownload(room.root, 'back.txt')
  const downloaded = await downloadScp({ config, entry, local, remote })
  assert.equal(downloaded.bytes, 7)
  assert.equal(readFileSync(room.path('back.txt'), 'utf8'), 'literal')
})

test('empty and multi-chunk files transfer byte for byte in both directions', async (t) => {
  const { host, room, config, entry } = await setup(t)
  room.write('empty.bin', '')
  const emptyUpload = await uploadScp({
    config, entry, local: await localUpload(room, 'empty.bin'), remote: parseRemotePath('/home/ubuntu/empty.bin'),
  })
  assert.deepEqual(emptyUpload, { bytes: 0, overwritten: false })
  assert.equal(host.readRemote('/home/ubuntu/empty.bin').length, 0)

  const size = 150_000
  const content = Buffer.alloc(size)
  for (let index = 0; index < size; index += 1) content[index] = (index * 31 + 7) % 256
  room.write('big.bin', content)
  const upload = await uploadScp({
    config, entry, local: await localUpload(room, 'big.bin'), remote: parseRemotePath('/home/ubuntu/big.bin'),
  })
  assert.deepEqual(upload, { bytes: size, overwritten: false })
  assert.equal(host.readRemote('/home/ubuntu/big.bin').equals(content), true)

  const local = await resolveLocalDownload(room.root, 'big-back.bin')
  const download = await downloadScp({ config, entry, local, remote: parseRemotePath('/home/ubuntu/big.bin') })
  assert.equal(download.bytes, size)
  assert.equal(readFileSync(room.path('big-back.bin')).equals(content), true)

  // And a multi-chunk remote file downloads identically.
  const pieces = Buffer.alloc(100_000)
  for (let index = 0; index < pieces.length; index += 1) pieces[index] = index % 253
  host.writeRemote('/home/ubuntu/remote.bin', pieces)
  const back = await resolveLocalDownload(room.root, 'remote-back.bin')
  const fromRemote = await downloadScp({ config, entry, local: back, remote: parseRemotePath('/home/ubuntu/remote.bin') })
  assert.equal(fromRemote.bytes, pieces.length)
  assert.equal(readFileSync(room.path('remote-back.bin')).equals(pieces), true)
})

test('download applies the remote permission bits, best effort', async (t) => {
  const { host, room, config, entry } = await setup(t)
  host.writeRemote('/home/ubuntu/perm.txt', 'perm', 0o751)
  const local = await resolveLocalDownload(room.root, 'perm.txt')
  const result = await downloadScp({ config, entry, local, remote: parseRemotePath('/home/ubuntu/perm.txt') })
  assert.deepEqual(result, { bytes: 4, overwritten: false })
  if (process.platform !== 'win32') {
    assert.equal(statSync(room.path('perm.txt')).mode & 0o777, 0o751 & ~process.umask())
  }
})

test('upload refuses an existing remote file unless overwrite is set, and reports overwritten accurately', async (t) => {
  const { host, room, config, entry } = await setup(t)
  room.write('new.txt', 'new content')
  host.writeRemote('/home/ubuntu/target.txt', 'old content')
  const local = await localUpload(room, 'new.txt')
  const remote = parseRemotePath('/home/ubuntu/target.txt')
  await assert.rejects(uploadScp({ config, entry, local, remote }), /remote path "\/home\/ubuntu\/target\.txt" already exists; set overwrite to true to replace it/)
  assert.equal(host.readRemote('/home/ubuntu/target.txt').toString(), 'old content')
  // Only the source probe ran; the sink did not start.
  assert.equal(host.log.some(([kind]) => kind === 'exec' && String(host.log.at(-1)?.[1]).startsWith('scp -t')), false)

  const replaced = await uploadScp({ config, entry, local, remote, overwrite: true })
  assert.deepEqual(replaced, { bytes: 11, overwritten: true })
  assert.equal(host.readRemote('/home/ubuntu/target.txt').toString(), 'new content')

  // Overwrite on a target that does not exist still succeeds and reports that nothing was replaced.
  host.writeRemote('/home/ubuntu/other.txt', 'x')
  const fresh = await uploadScp({
    config, entry, local, remote: parseRemotePath('/home/ubuntu/fresh.txt'), overwrite: true,
  })
  assert.deepEqual(fresh, { bytes: 11, overwritten: false })
  assert.equal(host.readRemote('/home/ubuntu/fresh.txt').toString(), 'new content')
})

test('an overwrite probe that fails for another reason does not stop the upload', async (t) => {
  const { host, room, config, entry } = await setup(t, {
    hostSettings: { scp: { sourceError: 'Permission denied' } },
  })
  room.write('new.txt', 'written')
  host.writeRemote('/home/ubuntu/target.txt', 'old content')
  const local = await localUpload(room, 'new.txt')
  const remote = parseRemotePath('/home/ubuntu/target.txt')
  // Without overwrite the failed probe is an error, not "missing".
  await assert.rejects(uploadScp({ config, entry, local, remote }), /cannot check the remote file: scp: \/home\/ubuntu\/target\.txt: Permission denied/)
  // With overwrite the probe failure leaves the replaced flag uncertain, and the sink still writes.
  const result = await uploadScp({ config, entry, local, remote, overwrite: true })
  assert.deepEqual(result, { bytes: 7, overwritten: false })
  assert.equal(host.readRemote('/home/ubuntu/target.txt').toString(), 'written')
})

test('upload failures from the remote sink or a missing local source are reported safely', async (t) => {
  const { host, room, config, entry } = await setup(t)
  room.write('new.txt', 'data')
  const local = await localUpload(room, 'new.txt')
  await assert.rejects(uploadScp({
    config, entry, local, remote: parseRemotePath('/no/such/dir/file.txt'),
  }), /scp: \/no\/such\/dir: No such file or directory/)
  assert.equal(host.existsRemote('/no/such/dir/file.txt'), false)

  // A workspace file that vanished or changed after resolution is refused before the remote write.
  const removed = local
  rmSync(room.path('new.txt'))
  await assert.rejects(uploadScp({
    config, entry, local: removed, remote: parseRemotePath('/home/ubuntu/removed.txt'),
  }), /cannot read the local file \(ENOENT\)/)
  assert.equal(host.existsRemote('/home/ubuntu/removed.txt'), false)

  const changed = local
  host.writeRemote('/home/ubuntu/existing.txt', 'old')
  room.write('new.txt', 'longer than before')
  await assert.rejects(uploadScp({
    config, entry, local: changed, remote: parseRemotePath('/home/ubuntu/changed.txt'),
  }), /the local file changed before the upload started/)
  assert.equal(host.existsRemote('/home/ubuntu/changed.txt'), false)
})

test('download reports a missing remote file, a directory and a remote source failure', async (t) => {
  const { host, room, config, entry } = await setup(t)
  const missingLocal = await resolveLocalDownload(room.root, 'missing.txt')
  await assert.rejects(downloadScp({
    config, entry, local: missingLocal, remote: parseRemotePath('/home/ubuntu/missing.txt'),
  }), /No such file or directory/)
  assert.equal(existsSync(room.path('missing.txt')), false)

  const dirLocal = await resolveLocalDownload(room.root, 'dir.txt')
  host.writeRemote('/home/ubuntu/folder/.keep', '')
  await assert.rejects(downloadScp({
    config, entry, local: dirLocal, remote: parseRemotePath('/home/ubuntu/folder'),
  }), /directory transfers are not supported|remote scp failed/)
  assert.equal(existsSync(room.path('dir.txt')), false)

  const failedHost = await startFakeHost({ ...ACCOUNT, scp: { sourceError: 'Permission denied' } })
  t.after(failedHost.close)
  const failedConfig = configForHosts(t, {
    nas: { host: '127.0.0.1', port: failedHost.port, ...ACCOUNT, fileTransfer: 'scp' },
  })
  const failedEntry = loadEntry(failedConfig.hostsFile, 'nas')
  const failedLocal = await resolveLocalDownload(room.root, 'denied.txt')
  await assert.rejects(downloadScp({
    config: failedConfig, entry: failedEntry, local: failedLocal, remote: parseRemotePath('/home/ubuntu/secret.txt'),
  }), /scp: \/home\/ubuntu\/secret\.txt: Permission denied/)
  assert.equal(existsSync(room.path('denied.txt')), false)
})

test('download overwrite replaces an existing local file only after the data is complete', async (t) => {
  const { host, room, config, entry } = await setup(t)
  host.writeRemote('/home/ubuntu/new.txt', 'replacement content', 0o600)
  room.write('local.txt', 'old content', 0o640)
  const local = await resolveLocalDownload(room.root, 'local.txt')
  assert.equal(local.exists, true)
  // Without overwrite the remote fetch cannot replace it, and the existing local file stays.
  await assert.rejects(downloadScp({
    config, entry, local, remote: parseRemotePath('/home/ubuntu/new.txt'),
  }), /local file "local\.txt" already exists; set overwrite to true to replace it/)
  assert.equal(readFileSync(room.path('local.txt'), 'utf8'), 'old content')

  const result = await downloadScp({
    config, entry, local, remote: parseRemotePath('/home/ubuntu/new.txt'), overwrite: true,
  })
  assert.equal(result.bytes, 19)
  assert.equal(result.overwritten, true)
  assert.equal(readFileSync(room.path('local.txt'), 'utf8'), 'replacement content')
  if (process.platform !== 'win32') assert.equal(statSync(room.path('local.txt')).mode & 0o777, 0o600 & ~process.umask())
})

test('cancelling a download removes the partial local file and keeps an existing target intact', async (t) => {
  const { host, room, config, entry } = await setup(t, {
    hostSettings: { scp: { delayDataMs: 60 } },
  })
  const payload = Buffer.alloc(48 * 1024, 'z')
  host.writeRemote('/home/ubuntu/slow.bin', payload)
  const fresh = await resolveLocalDownload(room.root, 'fresh.bin')
  const stop = new AbortController()
  const reason = new Error('download cancelled by caller')
  const pending = downloadScp({
    config, entry, local: fresh, remote: parseRemotePath('/home/ubuntu/slow.bin'), signal: stop.signal,
  })
  // Wait until the transfer has started reading the remote file, then cancel it.
  const deadline = Date.now() + 5_000
  while (!host.log.some(([kind, mode]) => kind === 'scp' && mode === 'source') && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  await new Promise((resolve) => setTimeout(resolve, 40))
  stop.abort(reason)
  await assert.rejects(pending, (error) => error === reason)
  assert.equal(existsSync(room.path('fresh.bin')), false)

  // The same cancellation over an existing target leaves it untouched and no temporary file behind.
  room.write('old.bin', 'old')
  const existing = await resolveLocalDownload(room.root, 'old.bin')
  const second = new AbortController()
  const secondReason = new Error('second cancellation')
  const pendingOverwrite = downloadScp({
    config, entry, local: existing, remote: parseRemotePath('/home/ubuntu/slow.bin'), overwrite: true, signal: second.signal,
  })
  await new Promise((resolve) => setTimeout(resolve, 120))
  second.abort(secondReason)
  await assert.rejects(pendingOverwrite, (error) => error === secondReason)
  assert.equal(readFileSync(room.path('old.bin'), 'utf8'), 'old')
  assert.equal(existsSync(room.path('old.bin')), true)
})

test('a pre-aborted upload or download rejects without contacting the host', async (t) => {
  const { host, room, config, entry } = await setup(t)
  room.write('a.txt', 'a')
  const stop = new AbortController()
  const reason = new Error('already cancelled')
  stop.abort(reason)
  const localUploadPath = await localUpload(room, 'a.txt')
  await assert.rejects(uploadScp({
    config, entry, local: localUploadPath, remote: parseRemotePath('/home/ubuntu/x'), signal: stop.signal,
  }), (error) => error === reason)
  const localDownloadPath = await resolveLocalDownload(room.root, 'x')
  await assert.rejects(downloadScp({
    config, entry, local: localDownloadPath, remote: parseRemotePath('/home/ubuntu/x'), signal: stop.signal,
  }), (error) => error === reason)
  assert.deepEqual(host.log, [])
})
