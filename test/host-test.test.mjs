/**
 * Tests of the host connection test behind the editor's Test button: pulling
 * the identity line out of the transcript, validating the draft, opening the
 * same session a model request would, and never leaking a credential.
 * @module dsh-ssh-session/test/host-test
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HOSTS_TEST_ROUTE, HOSTS_TRUST_ROUTE, idOutputOf, testHostEntry, testSubmission, trustSubmission } from '../lib/web/host-test.js'
import { registerHostRoutes } from '../lib/web/host-editor.js'
import { validateEntry } from '../lib/hosts.js'
import { startFakeHost } from './fake-host.mjs'
import { ACCOUNT, configForHosts } from './session-support.mjs'
import { call, connection, posted } from './support.mjs'

const ID = 'uid=0(root) gid=0(root) groups=0(root)'

test('idOutputOf keeps only the line id printed', () => {
  assert.equal(idOutputOf(`root@fake:~# id\r\n${ID}\r\nroot@fake:~# `), ID)
  assert.equal(idOutputOf(`  ${ID}  `), ID)
  // Prompt lines, echoed commands and an unsuccessful output are not the identity line.
  assert.equal(idOutputOf('root@fake:~# id\r\nid: command not found\r\n'), undefined)
  assert.equal(idOutputOf('uid=abc(root)'), undefined)
  assert.equal(idOutputOf(''), undefined)
  assert.equal(idOutputOf(undefined), undefined)
})

test('testSubmission refuses a malformed or invalid draft before connecting', async (t) => {
  const config = configForHosts(t, {})
  for (const submission of [null, {}, { entry: 'not an object' }, { entry: [] }]) {
    await assert.rejects(testSubmission(config, submission), (error) => {
      assert.equal(error.name, 'EditorError')
      assert.equal(error.status, 400)
      assert.deepEqual(error.body, { error: 'invalid-request' })
      return true
    })
  }
  // Every broken field of the entry is reported by field and rule, never by value.
  const refused = await testSubmission(config, { entry: {
    host: '', port: 0, username: '', password: 'login-secret', rootUsername: '1; rm', fileTransfer: 'ftp',
    proxy: { host: 'proxy', password: 'proxy-secret' },
  } }).then(() => undefined, (error) => ({ status: error.status, body: error.body }))
  assert.equal(refused.status, 422)
  assert.equal(refused.body.error, 'invalid')
  assert.deepEqual(refused.body.problems, [
    { field: 'host', rule: 'required' },
    { field: 'username', rule: 'required' },
    { field: 'fileTransfer', rule: 'transfer' },
    { field: 'proxyUsername', rule: 'proxyUsername' },
    { field: 'port', rule: 'port' },
    { field: 'rootUsername', rule: 'account' },
  ])
  assert.ok(!JSON.stringify(refused.body).includes('login-secret'))
  assert.ok(!JSON.stringify(refused.body).includes('proxy-secret'))
  // The alias of a draft takes no part in the connection, so an unsaved host is tested with a placeholder name.
  const host = await startFakeHost(ACCOUNT)
  t.after(host.close)
  const result = await testSubmission(configForHosts(t, {}), {
    entry: { host: '127.0.0.1', port: host.port, ...ACCOUNT },
  })
  assert.equal(result.output, ID)
  assert.ok(host.log.some(([kind, command]) => kind === 'command' && command === 'id'))
})

test('testHostEntry opens the configured session, runs id, and closes it afterwards', async (t) => {
  const host = await startFakeHost(ACCOUNT)
  t.after(host.close)
  const config = configForHosts(t, {})
  const entry = validateEntry('nas', { host: '127.0.0.1', port: host.port, ...ACCOUNT })
  assert.equal((await testHostEntry(config, entry)).output, ID)
  assert.deepEqual(host.log.filter(([kind]) => kind === 'su'), [['su', 'accepted']])
  assert.ok(host.log.some(([kind, command]) => kind === 'command' && command === 'id'))
  // The test session is closed when the answer is returned: the same entry tests again without hanging.
  assert.equal((await testHostEntry(config, entry)).output, ID)
  assert.equal(host.log.filter(([kind, command]) => kind === 'command' && command === 'id').length, 2)
})

test('a rejected login or root password fails the test without echoing either secret', async (t) => {
  const host = await startFakeHost(ACCOUNT)
  t.after(host.close)
  const config = configForHosts(t, {})

  const badLogin = validateEntry('nas', { host: '127.0.0.1', port: host.port, ...ACCOUNT, password: 'wrong-login-secret' })
  const loginRefusal = await assert.rejects(testHostEntry(config, badLogin), (error) => {
    assert.equal(error.name, 'EditorError')
    assert.equal(error.status, 422)
    assert.equal(error.body.error, 'test-failed')
    assert.equal(error.body.detail, 'the host rejected the login account or password')
    assert.ok(!JSON.stringify(error.body).includes('wrong-login-secret'))
    return true
  })
  assert.notEqual(loginRefusal, false)

  const badRoot = validateEntry('nas', { host: '127.0.0.1', port: host.port, ...ACCOUNT, rootPassword: 'wrong-root-secret' })
  await assert.rejects(testHostEntry(config, badRoot), (error) => {
    assert.equal(error.status, 422)
    assert.equal(error.body.detail, 'su rejected the root password')
    assert.ok(!JSON.stringify(error.body).includes('wrong-root-secret'))
    return true
  })
  assert.deepEqual(host.log.filter(([kind]) => kind === 'su'), [['su', 'rejected']])
})

test('a changed host key reports both fingerprints and can be trusted explicitly', async (t) => {
  const first = await startFakeHost(ACCOUNT)
  const config = configForHosts(t, {})
  const entry = validateEntry('nas', { host: '127.0.0.1', port: first.port, ...ACCOUNT })
  assert.equal((await testHostEntry(config, entry)).output, ID)
  await first.close()

  const second = await startFakeHost(ACCOUNT, first.port)
  t.after(second.close)
  let refusal
  await assert.rejects(testHostEntry(config, entry), (error) => {
    refusal = error
    assert.equal(error.name, 'EditorError')
    assert.equal(error.status, 422)
    assert.equal(error.body.error, 'host-key-changed')
    assert.match(error.body.detail, /^the host key is not trusted/)
    assert.match(error.body.detail, /SSH hosts panel/)
    return true
  })
  const { previous, presented } = refusal.body.hostKey
  assert.match(previous, /^SHA256:[A-Za-z0-9+/]+$/)
  assert.match(presented, /^SHA256:[A-Za-z0-9+/]+$/)
  assert.notEqual(previous, presented)
  // The refusal ran no command on the updated host.
  assert.deepEqual(second.log, [])

  // A confirmation for an outdated recorded key is refused.
  assert.throws(() => trustSubmission(config, { entry, hostKey: { previous: null, presented } }), (error) => {
    assert.equal(error.status, 409)
    assert.equal(error.body.error, 'host-key-conflict')
    return true
  })
  // Confirming the exact fingerprints the test showed records the new key and makes the test pass.
  assert.deepEqual(trustSubmission(config, { entry, hostKey: { previous, presented } }), { fingerprint: presented })
  assert.equal((await testHostEntry(config, entry)).output, ID)
  assert.ok(second.log.some(([kind, command]) => kind === 'command' && command === 'id'))
})

test('a strict policy reports an unknown host key and explicit trust records it', async (t) => {
  const host = await startFakeHost(ACCOUNT)
  t.after(host.close)
  const config = configForHosts(t, {}, { hostKeyPolicy: 'strict' })
  const entry = validateEntry('nas', { host: '127.0.0.1', port: host.port, ...ACCOUNT })
  let refusal
  await assert.rejects(testHostEntry(config, entry), (error) => {
    refusal = error
    assert.equal(error.status, 422)
    assert.equal(error.body.error, 'host-key-unknown')
    assert.equal(error.body.hostKey.previous, null)
    assert.match(error.body.hostKey.presented, /^SHA256:/)
    return true
  })
  assert.deepEqual(host.log, [])
  const { presented } = refusal.body.hostKey
  assert.deepEqual(trustSubmission(config, { entry, hostKey: { previous: null, presented } }), { fingerprint: presented })
  assert.equal((await testHostEntry(config, entry)).output, ID)
})

test('an unexpected id transcript or an unavailable su is reported without any credential', async (t) => {
  const host = await startFakeHost({
    ...ACCOUNT,
    idOutput: 'unexpected root-secret login-secret message with control \u001b[31mred\u001b[0m',
  })
  t.after(host.close)
  const entry = validateEntry('nas', { host: '127.0.0.1', port: host.port, ...ACCOUNT })
  await assert.rejects(testHostEntry(configForHosts(t, {}), entry), (error) => {
    assert.equal(error.status, 422)
    assert.equal(error.body.error, 'test-failed')
    assert.match(error.body.detail, /^unexpected output from "id": /)
    assert.ok(!error.body.detail.includes('root-secret'))
    assert.ok(!error.body.detail.includes('login-secret'))
    assert.match(error.body.detail, /\*\*\*/)
    return true
  })

  const noSu = await startFakeHost({ ...ACCOUNT, suUnavailable: true })
  t.after(noSu.close)
  await assert.rejects(testHostEntry(configForHosts(t, {}), validateEntry('nas', {
    host: '127.0.0.1', port: noSu.port, ...ACCOUNT,
  })), (error) => {
    assert.equal(error.status, 422)
    assert.equal(error.body.detail, 'su is not available on the host')
    return true
  })
})

test('the host-test route validates and answers the browser with the id line', async (t) => {
  const host = await startFakeHost(ACCOUNT)
  t.after(host.close)
  const config = configForHosts(t, {})
  const web = connection()
  const disposers = registerHostRoutes(web, config)
  const route = web.routes.get(HOSTS_TEST_ROUTE)
  assert.deepEqual([...route.methods], ['POST'])
  assert.equal(route.requestBody, 'buffered')
  const trust = web.routes.get(HOSTS_TRUST_ROUTE)
  assert.deepEqual([...trust.methods], ['POST'])
  assert.equal(trust.requestBody, 'buffered')

  const invalid = await call(route, posted({ entry: { host: '', username: '', password: '' } }))
  assert.equal(invalid.status, 422)
  const invalidBody = await invalid.json()
  assert.equal(invalidBody.error, 'invalid')
  assert.deepEqual(invalidBody.problems.map(({ field }) => field), ['host', 'username', 'password'])

  const ok = await call(route, posted({ entry: { host: '127.0.0.1', port: host.port, ...ACCOUNT } }))
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await ok.json(), { output: ID })

  const badJson = await call(route, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })
  assert.equal(badJson.status, 415)
  for (const dispose of disposers) dispose()
  assert.equal(web.routes.size, 0)
})
