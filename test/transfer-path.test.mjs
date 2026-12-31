/**
 * Tests of the local workspace and remote path rules both transfer protocols
 * share: files stay inside the session workspace through links too, and a
 * remote path names one POSIX file.
 * @module dsh-ssh-session/test/transfer-path
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseRemotePath, resolveLocalDownload, resolveLocalUpload } from '../lib/transfer/path.js'
import { workspace } from './session-support.mjs'

/** Create a symbolic link, returning false where the platform does not permit one. */
function link(t, target, path, type) {
  try {
    symlinkSync(target, path, type)
    return true
  } catch (error) {
    if (error?.code === 'EPERM' || error?.code === 'EACCES') {
      t.skip('creating a symbolic link is not permitted here')
      return false
    }
    throw error
  }
}

test('an upload source resolves inside the workspace and reports its size and permissions', async (t) => {
  const room = workspace(t)
  room.write('notes.txt', 'hello', 0o640)
  room.write('sub/data.bin', Buffer.from([0, 1, 2, 3]), 0o600)
  const one = await resolveLocalUpload(room.root, 'notes.txt')
  assert.equal(one.given, 'notes.txt')
  assert.equal(one.path, room.path('notes.txt'))
  assert.equal(one.size, 5)
  // Windows reports every writable file as 0o666; the bits are advisory there.
  if (process.platform !== 'win32') assert.equal(one.mode & 0o777, 0o640)
  // Subdirectories and absolute paths inside the workspace are equally valid.
  const nested = await resolveLocalUpload(room.root, join(room.root, 'sub', 'data.bin'))
  assert.equal(nested.path, room.path('sub/data.bin'))
  assert.equal(nested.size, 4)
  // A link inside the workspace to a file inside it is resolved to its target.
  if (!link(t, room.path('notes.txt'), room.path('alias.txt'))) return
  const linked = await resolveLocalUpload(room.root, 'alias.txt')
  assert.equal(linked.path, room.path('notes.txt'))
})

test('an upload source cannot escape the workspace or name a non-regular file', async (t) => {
  const room = workspace(t)
  const outside = workspace(t)
  outside.write('secret.txt', 'outside')
  room.write('dir/inner.txt', 'inner')
  room.dir('folder')
  if (!link(t, outside.path('secret.txt'), room.path('escape.txt'))) return
  if (!link(t, outside.root, room.path('escape-dir'))) return
  const cases = [
    [undefined, /localPath must be a non-empty string/],
    ['   ', /localPath must be a non-empty string/],
    ['a\0b', /must not contain NUL/],
    ['x'.repeat(4097), /localPath is too long/],
    ['.', /localPath must stay inside the session workspace/],
    [room.root, /localPath must stay inside the session workspace/],
    ['../outside.txt', /localPath must stay inside the session workspace/],
    [join(outside.root, 'secret.txt'), /localPath must stay inside the session workspace/],
    ['missing.txt', /local file "missing\.txt" does not exist/],
    ['folder', /localPath must name a regular file/],
    ['escape.txt', /localPath must resolve inside the session workspace/],
    ['escape-dir/secret.txt', /localPath must resolve inside the session workspace/],
  ]
  for (const [input, expected] of cases) {
    await assert.rejects(resolveLocalUpload(room.root, input), expected, String(input))
  }
  await assert.rejects(resolveLocalUpload(join(room.root, 'gone'), 'a.txt'), /the session workspace is not available/)
})

test('a download destination resolves inside the workspace and reports whether a file is there', async (t) => {
  const room = workspace(t)
  room.write('exists.txt', 'old')
  room.dir('sub')
  const fresh = await resolveLocalDownload(room.root, 'new.txt')
  assert.deepEqual(fresh, { given: 'new.txt', path: room.path('new.txt'), parent: room.root, exists: false })
  const existing = await resolveLocalDownload(room.root, 'exists.txt')
  assert.equal(existing.exists, true)
  assert.equal(existing.path, room.path('exists.txt'))
  const nested = await resolveLocalDownload(room.root, 'sub/file.txt')
  assert.deepEqual(nested, { given: 'sub/file.txt', path: room.path('sub/file.txt'), parent: room.path('sub'), exists: false })
  // An absolute destination inside the workspace is accepted and canonicalized.
  const absolute = await resolveLocalDownload(room.root, join(room.root, 'sub', 'abs.txt'))
  assert.equal(absolute.path, room.path('sub/abs.txt'))
})

test('a download destination refuses invalid input, escapes, links and non-file targets', async (t) => {
  const room = workspace(t)
  const outside = workspace(t)
  outside.write('target.txt', 'outside')
  room.write('file.txt', 'file')
  room.write('link-target.txt', 'inside')
  room.dir('sub')
  if (!link(t, room.path('link-target.txt'), room.path('symlink.txt'))) return
  if (!link(t, outside.path('target.txt'), room.path('escape.txt'))) return
  if (!link(t, outside.root, room.path('escape-dir'))) return
  const cases = [
    ['', /localPath must be a non-empty string/],
    ['a\0b', /must not contain NUL/],
    ['x'.repeat(4097), /localPath is too long/],
    ['.', /localPath must stay inside the session workspace/],
    ['..', /localPath must stay inside the session workspace/],
    ['../outside.txt', /localPath must stay inside the session workspace/],
    [join(outside.root, 'target.txt'), /localPath must stay inside the session workspace/],
    ['missing-dir/file.txt', /the parent directory of localPath does not exist/],
    ['file.txt/child.txt', /the parent of localPath is not a directory/],
    ['escape-dir/new.txt', /localPath must stay inside the session workspace/],
    ['symlink.txt', /localPath must not be a symbolic link/],
    ['escape.txt', /localPath must not be a symbolic link/],
    ['sub', /localPath must name a regular file/],
  ]
  for (const [input, expected] of cases) {
    await assert.rejects(resolveLocalDownload(room.root, input), expected, String(input))
  }
  // A file where the parent directory is expected is caught before the target check.
  room.write('notadirectory', 'x')
  await assert.rejects(resolveLocalDownload(room.root, 'notadirectory/child.txt'), /the parent of localPath is not a directory/)
  await assert.rejects(resolveLocalDownload(join(room.root, 'gone'), 'a.txt'), /the session workspace is not available/)
})

test('a remote path is parsed into absolute, home-relative or relative POSIX forms', () => {
  assert.deepEqual(parseRemotePath('/home/ubuntu/notes.txt'), {
    original: '/home/ubuntu/notes.txt', kind: 'absolute', normalized: '/home/ubuntu/notes.txt', parent: '/home/ubuntu', name: 'notes.txt',
  })
  assert.deepEqual(parseRemotePath('/a/./b/../c'), {
    original: '/a/./b/../c', kind: 'absolute', normalized: '/a/c', parent: '/a', name: 'c',
  })
  assert.deepEqual(parseRemotePath('~/file.txt'), {
    original: '~/file.txt', kind: 'home', normalized: 'file.txt', parent: '.', name: 'file.txt',
  })
  assert.deepEqual(parseRemotePath('~/sub/file'), {
    original: '~/sub/file', kind: 'home', normalized: 'sub/file', parent: 'sub', name: 'file',
  })
  assert.deepEqual(parseRemotePath('file.txt'), {
    original: 'file.txt', kind: 'relative', normalized: 'file.txt', parent: '.', name: 'file.txt',
  })
  assert.deepEqual(parseRemotePath('a//b/./c'), {
    original: 'a//b/./c', kind: 'relative', normalized: 'a/b/c', parent: 'a/b', name: 'c',
  })
  // Spaces, quotes, shell metacharacters and unicode are just path text.
  const tricky = parseRemotePath("/tmp/a b'c$(x);d/文件") // eslint-disable-line no-template-curly-in-string
  assert.equal(tricky.name, '文件')
  assert.equal(tricky.parent, "/tmp/a b'c$(x);d")
})

test('a remote path refuses directories, bad tildes, control characters and oversized names', () => {
  const cases = [
    [undefined, /remotePath must be a non-empty string/],
    ['', /remotePath must be a non-empty string/],
    ['a\0b', /must not contain NUL, CR or LF/],
    ['a\nb', /must not contain NUL, CR or LF/],
    ['a\rb', /must not contain NUL, CR or LF/],
    ['/a/b/', /must name a file, not a directory/],
    ['/', /must name a file, not a directory/],
    ['~/', /must name a file, not a directory/],
    ['dir/.', /must name a file, not a directory/],
    ['dir/..', /must name a file, not a directory/],
    ['.', /must name a file, not a directory/],
    ['..', /must name a file, not a directory/],
    ['~other/file', /may use "~\/" for the login home/],
    ['~', /may use "~\/" for the login home/],
    [`/${'x'.repeat(4096)}`, /remotePath is too long/],
    [`/${'n'.repeat(256)}`, /the remote file name must be at most 255 bytes/],
    [`/${'é'.repeat(128)}`, /the remote file name must be at most 255 bytes/],
  ]
  for (const [input, expected] of cases) {
    assert.throws(() => parseRemotePath(input), expected, JSON.stringify(input))
  }
  // 255 bytes of a multibyte name is accepted.
  assert.equal(parseRemotePath(`/${'é'.repeat(127)}a`).name.length, 128)
})
