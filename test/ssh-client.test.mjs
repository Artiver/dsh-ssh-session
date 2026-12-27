/**
 * Unit tests of the SSH client helpers: host-key fingerprints and trust,
 * secret-free connection errors, opening one connection, and aborting before
 * a connection is attempted.
 * @module dsh-ssh-session/test/ssh-client
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import net from 'node:net'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  connectEntry, createHostVerifier, describeConnectError, endConnection, fingerprint, openConnection, loadSsh2, trustHostKey,
} from '../lib/ssh/client.js'
import { ssh2Directory } from './fake-host.mjs'

/** A temporary directory removed with the test. */
function tempDir(t) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-client-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

/** A trust-file path inside a fresh temporary directory. */
function trustFile(t) {
  return join(tempDir(t), 'data', 'known-hosts.json')
}

test('fingerprint is the OpenSSH-style unpadded base64 SHA-256 of the key blob', () => {
  const blob = Buffer.from('host-key-blob')
  const expected = createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')
  assert.equal(fingerprint(blob), `SHA256:${expected}`)
  assert.equal(fingerprint(blob).includes('='), false)
  assert.notEqual(fingerprint(blob), fingerprint(Buffer.from('another-key')))
})

test('a tofu verifier records the first key in a 0600 file under a 0700 directory', { skip: process.platform === 'win32' }, (t) => {
  const file = trustFile(t)
  const rejected = { value: false }
  const verify = createHostVerifier(file, false, 'nas.test:2222', rejected)
  assert.equal(verify(Buffer.from('key-one')), true)
  assert.equal(rejected.value, false)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(statSync(join(file, '..')).mode & 0o777, 0o700)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { 'nas.test:2222': fingerprint(Buffer.from('key-one')) })
  // Once accepted, the same verifier does not read the file again.
  writeFileSync(file, '{broken')
  assert.equal(verify(Buffer.from('anything')), true)
})

test('a trust file records one host per key and preserves the others', (t) => {
  const file = trustFile(t)
  const rejected = { value: false }
  assert.equal(createHostVerifier(file, false, 'a:22', rejected)(Buffer.from('key-a')), true)
  assert.equal(createHostVerifier(file, false, 'b:2200', rejected)(Buffer.from('key-b')), true)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
    'a:22': fingerprint(Buffer.from('key-a')),
    'b:2200': fingerprint(Buffer.from('key-b')),
  })
  // A known host with the recorded key is accepted again without rewriting.
  const before = readFileSync(file, 'utf8')
  assert.equal(createHostVerifier(file, true, 'a:22', rejected)(Buffer.from('key-a')), true)
  assert.equal(readFileSync(file, 'utf8'), before)
})

test('a changed key is always refused, and strict policy refuses an unknown host', (t) => {
  const file = trustFile(t)
  assert.equal(createHostVerifier(file, false, 'nas:22', { value: false })(Buffer.from('original')), true)
  const changedRejected = { value: false }
  const verifyChanged = createHostVerifier(file, false, 'nas:22', changedRejected)
  assert.equal(verifyChanged(Buffer.from('different')), false)
  assert.equal(changedRejected.value, true)
  assert.equal(changedRejected.reason, 'changed')
  assert.equal(changedRejected.recorded, fingerprint(Buffer.from('original')))
  assert.equal(changedRejected.presented, fingerprint(Buffer.from('different')))
  // The refused key did not replace the recorded one.
  assert.equal(JSON.parse(readFileSync(file, 'utf8'))['nas:22'], fingerprint(Buffer.from('original')))

  const strictFile = join(tempDir(t), 'strict.json')
  const strictRejected = { value: false }
  assert.equal(createHostVerifier(strictFile, true, 'nas:22', strictRejected)(Buffer.from('original')), false)
  assert.equal(strictRejected.value, true)
  assert.equal(strictRejected.reason, 'unknown')
  assert.equal(strictRejected.recorded, undefined)
  assert.equal(strictRejected.presented, fingerprint(Buffer.from('original')))
  assert.equal(existsSync(strictFile), false)
})

test('an explicitly confirmed host key replaces only the reviewed record', (t) => {
  const file = trustFile(t)
  const old = fingerprint(Buffer.from('key-old'))
  const fresh = fingerprint(Buffer.from('key-new'))
  const other = fingerprint(Buffer.from('key-other'))
  createHostVerifier(file, false, 'nas:22', { value: false })(Buffer.from('key-old'))
  createHostVerifier(file, false, 'other:22', { value: false })(Buffer.from('key-other'))

  // A confirmation that still names the recorded fingerprint writes the new key and keeps the rest.
  assert.deepEqual(trustHostKey(file, 'nas:22', fresh, old), { key: 'nas:22', previous: old, fingerprint: fresh })
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { 'nas:22': fresh, 'other:22': other })
  // Repeating the same confirmation is harmless and does not rewrite the file.
  const before = readFileSync(file, 'utf8')
  assert.deepEqual(trustHostKey(file, 'nas:22', fresh, old), { key: 'nas:22', previous: fresh, fingerprint: fresh })
  assert.equal(readFileSync(file, 'utf8'), before)
  // A stale confirmation cannot overwrite a key the person has not seen.
  assert.throws(() => trustHostKey(file, 'nas:22', old, null), { code: 'conflict' })
  assert.equal(JSON.parse(readFileSync(file, 'utf8'))['nas:22'], fresh)
  // A strictly unknown host can be trusted explicitly from no previous record.
  assert.deepEqual(trustHostKey(file, 'new:2222', old, null), { key: 'new:2222', previous: null, fingerprint: old })
  assert.throws(() => trustHostKey(file, 'nas:22', 'not-a-fingerprint', fresh), { code: 'invalid' })
})

test('autoTrust accepts and records a changed or unknown key', (t) => {
  const file = trustFile(t)
  createHostVerifier(file, false, 'nas:22', { value: false })(Buffer.from('old-key'))
  createHostVerifier(file, false, 'other:22', { value: false })(Buffer.from('other-key'))
  const rejected = { value: false }
  assert.equal(createHostVerifier(file, true, 'nas:22', rejected, true)(Buffer.from('new-key')), true)
  assert.equal(rejected.value, false)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
    'nas:22': fingerprint(Buffer.from('new-key')),
    'other:22': fingerprint(Buffer.from('other-key')),
  })
  // Under strict policy an unknown host is still accepted and recorded when autoTrust is on.
  assert.equal(createHostVerifier(file, true, 'new:2222', rejected, true)(Buffer.from('first-key')), true)
  assert.equal(JSON.parse(readFileSync(file, 'utf8'))['new:2222'], fingerprint(Buffer.from('first-key')))
  // A trust file that cannot be written still refuses the key instead of trusting it only in memory.
  const blocked = join(tempDir(t), 'blocked.json')
  mkdirSync(blocked)
  const blockedRejected = { value: false }
  assert.equal(createHostVerifier(blocked, false, 'nas:22', blockedRejected, true)(Buffer.from('key')), false)
  assert.equal(blockedRejected.reason, 'unwritable')
})

test('an absent or malformed trust file is treated as having no known hosts', (t) => {
  for (const content of ['{broken', '[]', 'null', '"text"', '5']) {
    const file = join(tempDir(t), 'known.json')
    writeFileSync(file, content)
    const rejected = { value: false }
    assert.equal(createHostVerifier(file, false, 'nas:22', rejected)(Buffer.from('key')), true, content)
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { 'nas:22': fingerprint(Buffer.from('key')) })
    const strictRejected = { value: false }
    writeFileSync(file, content)
    assert.equal(createHostVerifier(file, true, 'nas:22', strictRejected)(Buffer.from('key')), false, content)
    assert.equal(strictRejected.value, true)
  }
})

test('a trust file that cannot be written refuses the unknown key', (t) => {
  const directory = tempDir(t)
  // A directory where the trust file should be makes the replace fail.
  const file = join(directory, 'blocked.json')
  mkdirSync(file)
  const rejected = { value: false }
  assert.equal(createHostVerifier(file, false, 'nas:22', rejected)(Buffer.from('key')), false)
  assert.equal(rejected.value, true)

  // A read-only directory refuses the temporary file as well.
  if (process.platform !== 'win32') {
    const readonly = join(directory, 'readonly')
    mkdirSync(readonly)
    chmodSync(readonly, 0o500)
    try {
      const rejectedReadonly = { value: false }
      assert.equal(createHostVerifier(join(readonly, 'known.json'), false, 'nas:22', rejectedReadonly)(Buffer.from('key')), false)
      assert.equal(rejectedReadonly.value, true)
    } finally {
      chmodSync(readonly, 0o700)
    }
  }
})

test('describeConnectError explains refusals without echoing a credential', () => {
  assert.equal(describeConnectError(new Error('secret-password'), { value: true }), 'the host key is not trusted: it changed since it was first accepted, or the trust policy is strict')
  assert.match(
    describeConnectError(new Error('secret-password'), { value: true, reason: 'changed', recorded: 'SHA256:old', presented: 'SHA256:new' }),
    /^the host key is not trusted: it changed since it was first accepted, or the trust policy is strict; .*SSH hosts panel/,
  )
  assert.equal(describeConnectError({ level: 'client-authentication', message: 'bad secret' }, { value: false }), 'the host rejected the login account or password')
  assert.equal(describeConnectError({ level: 'client-timeout', message: 'timed out' }, { value: false }), 'the connection timed out')
  assert.equal(describeConnectError(new Error('socket closed'), { value: false }), 'cannot connect to the host (socket closed)')
  assert.equal(describeConnectError({ message: 'x'.repeat(300) }, { value: false }).length, 'cannot connect to the host ()'.length + 200)
  assert.equal(describeConnectError(undefined, { value: false }), 'cannot connect to the host (undefined)')
})

test('endConnection ends a client and tolerates one that is already gone', () => {
  let ended = 0
  endConnection({ end: () => { ended += 1 } })
  assert.equal(ended, 1)
  endConnection({ end: () => { throw new Error('already gone') } })
})

test('openConnection passes the configured target, trust check and optional tunnel socket', (t) => {
  const connections = []
  class FakeClient extends EventEmitter {
    connect(connection) {
      connections.push(connection)
      if (this.shouldFail) this.emit('error', new Error('refused'))
      else this.emit('ready')
    }
    end() {}
  }
  const file = trustFile(t)
  const rejected = { value: false }
  return (async () => {
    const client = await openConnection(FakeClient, { host: 'nas.test', port: 2222, username: 'ubuntu', password: 'secret' }, {
      timeoutMs: 1_234, trustFile: file, strict: false, rejectedKey: rejected,
    })
    assert.ok(client instanceof FakeClient)
    const connection = connections[0]
    assert.equal(connection.host, 'nas.test')
    assert.equal(connection.port, 2222)
    assert.equal(connection.username, 'ubuntu')
    assert.equal(connection.password, 'secret')
    assert.equal(connection.readyTimeout, 1_234)
    assert.equal(connection.keepaliveInterval, 15_000)
    assert.equal(connection.keepaliveCountMax, 3)
    assert.equal('sock' in connection, false)
    assert.equal(typeof connection.hostVerifier, 'function')
    assert.equal(connection.hostVerifier(Buffer.from('key')), true)
    assert.equal(JSON.parse(readFileSync(file, 'utf8'))['nas.test:2222'], fingerprint(Buffer.from('key')))

    const sock = { kind: 'tunnel' }
    await openConnection(FakeClient, { host: 'nas.test', port: 22, username: 'u', password: 'p' }, {
      timeoutMs: 10, trustFile: file, strict: true, rejectedKey: { value: false }, sock,
    })
    assert.equal(connections[1].sock, sock)

    class FailingClient extends FakeClient {
      shouldFail = true
    }
    await assert.rejects(
      openConnection(FailingClient, { host: 'nas.test', port: 22, username: 'u', password: 'p' }, {
        timeoutMs: 10, trustFile: file, strict: false, rejectedKey: { value: false },
      }),
      /refused/,
    )
  })()
})

test('a pre-aborted connectEntry rejects without opening a network connection', async (t) => {
  const directory = tempDir(t)
  const config = {
    hostsFile: join(directory, 'missing.json'),
    knownHostsFile: join(directory, 'known.json'),
    hostKeyPolicy: 'tofu',
    connectTimeoutMs: 1_000,
    moduleDirs: [ssh2Directory()],
  }
  const stop = new AbortController()
  const reason = new Error('already cancelled')
  stop.abort(reason)
  await assert.rejects(connectEntry(config, {
    host: '127.0.0.1', port: 1, username: 'ubuntu', password: 'secret-password', useSu: false,
  }, stop.signal), (error) => error === reason)

  // A refused connection is reported without the password.
  const server = net.createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  await assert.rejects(connectEntry(config, {
    host: '127.0.0.1', port, username: 'ubuntu', password: 'secret-password', useSu: false,
  }), (error) => {
    assert.match(error.message, /^cannot connect to the host \(/)
    assert.ok(!error.message.includes('secret-password'))
    return true
  })
  const loaded = await loadSsh2([ssh2Directory()])
  assert.equal(typeof loaded.Client, 'function')
})
