/**
 * Unit tests of the host-file editor's Host half: reading the file for the form,
 * checking a submitted table, and writing it back safely.
 * @module dsh-ssh-session/test/host-editor
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HOSTS_ROUTE, HOSTS_TEMPLATE_ROUTE, HOSTS_TEXT_ROUTE, readForEditor, registerHostRoutes, saveEntries, saveText, tableProblems } from '../lib/web/host-editor.js'
import { HOSTS_TEST_ROUTE, HOSTS_TRUST_ROUTE } from '../lib/web/host-test.js'
import { MAX_BODY_BYTES } from '../lib/web/http.js'
import { call, connection, nextWriteTime, posted, refusalOf, writeLater } from './support.mjs'

const VALID = { host: '10.0.0.5', username: 'ubuntu', password: 'login-secret' }

/** A temporary directory with a host file path, removed with the test. */
function directoryWith(t) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-editor-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return { directory, file: join(directory, 'ssh-hosts.json') }
}

test('a missing host file reads as an empty table that saving creates', (t) => {
  const { file } = directoryWith(t)
  assert.deepEqual(readForEditor(file), { path: file, revision: null, exists: false, text: null, hosts: [], problems: [], error: null })
})

test('the editor reads the entries in file order with the problems between them', (t) => {
  const { file } = directoryWith(t)
  writeLater(file, JSON.stringify({ _comment: 'kept', hosts: {
    nas: { ...VALID, note: 'unknown keys stay' },
    router: { ...VALID, host: '10.0.0.1' },
  } }))
  const snapshot = readForEditor(file)
  assert.equal(snapshot.exists, true)
  assert.equal(snapshot.revision, revisionOf(file))
  assert.deepEqual(snapshot.hosts, [
    { alias: 'nas', entry: { ...VALID, note: 'unknown keys stay' } },
    { alias: 'router', entry: { ...VALID, host: '10.0.0.1' } },
  ])
  assert.deepEqual(snapshot.problems, [])
})

test('a file the form cannot show names why, and keeps its text for the raw editor', (t) => {
  const { file } = directoryWith(t)
  for (const [text, error] of [
    ['{"hosts": [', { code: 'not-json' }],
    ['[]', { code: 'no-hosts-record' }],
    [JSON.stringify({ hosts: [] }), { code: 'no-hosts-record' }],
    [JSON.stringify({ hosts: { nas: '10.0.0.5' } }), { code: 'entry-not-object', alias: 'nas' }],
  ]) {
    writeLater(file, text)
    assert.deepEqual(readForEditor(file), { path: file, revision: revisionOf(file), exists: true, text, hosts: null, problems: [], error })
  }
  // A file that exists but cannot be read names the system's code.
  const { directory } = directoryWith(t)
  mkdirSync(join(directory, 'folder.json'))
  assert.deepEqual(readForEditor(join(directory, 'folder.json')).error, { code: 'read-failed', detail: 'EISDIR' })
})

/** The revision of the file as it is now: a digest of its content, and nothing that a touch would change. */
function revisionOf(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 16)
}

test('a table is checked by alias and by entry', () => {
  const entry = (extra) => ({ ...VALID, ...extra })
  const table = [
    { alias: 'bad name', entry: entry({}) },
    { alias: 'ok', entry: entry({}) },
    { alias: 'ok', entry: entry({}) },
    { alias: 'missing', entry: { host: '', username: 'u', password: 'p', port: 70000, rootPassword: 1, suPromptPattern: '(' } },
    { alias: 'account', entry: entry({ rootUsername: '1; rm' }) },
    { alias: 'text', entry: 'not an object' },
  ]
  assert.deepEqual(tableProblems(table), [
    { index: 0, field: 'alias', rule: 'alias' },
    { index: 2, field: 'alias', rule: 'duplicate' },
    // Every field of an entry is reported, not only the first broken one.
    { index: 3, field: 'host', rule: 'required' },
    { index: 3, field: 'rootPassword', rule: 'required' },
    { index: 3, field: 'port', rule: 'port' },
    { index: 3, field: 'suPromptPattern', rule: 'regex' },
    { index: 4, field: 'rootUsername', rule: 'account' },
    { index: 5, field: 'entry', rule: 'object' },
  ])
  // A setting named with a value that is not text is reported as a field problem only.
  assert.deepEqual(tableProblems([{ alias: 'nas', entry: entry({ suPromptPattern: 5 }) }]), [{ index: 0, field: 'suPromptPattern', rule: 'required' }])
})

test('the editor reports each proxy subfield and the proxy object as a whole', () => {
  const entry = (proxy) => ({ ...VALID, proxy })
  assert.deepEqual(tableProblems([{ alias: 'nas', entry: entry({ host: '', port: 0, username: '', password: 'proxy-secret' }) }]), [
    { index: 0, field: 'proxyHost', rule: 'required' },
    { index: 0, field: 'proxyPort', rule: 'port' },
    { index: 0, field: 'proxyUsername', rule: 'required' },
  ])
  assert.deepEqual(tableProblems([{ alias: 'nas', entry: entry('socks5://127.0.0.1:1080') }]), [{ index: 0, field: 'proxy', rule: 'proxyObject' }])
  assert.deepEqual(tableProblems([{ alias: 'nas', entry: entry({ type: 'http', host: 'proxy' }) }]), [{ index: 0, field: 'proxy', rule: 'proxyType' }])
  assert.deepEqual(tableProblems([{ alias: 'nas', entry: entry({ host: 'proxy', password: 'proxy-secret' }) }]), [{ index: 0, field: 'proxyUsername', rule: 'proxyUsername' }])
})

test('the editor checks the file transfer protocol and reports its rule under the field', () => {
  const entry = (extra) => ({ ...VALID, ...extra })
  assert.deepEqual(tableProblems([
    { alias: 'scp', entry: entry({ fileTransfer: 'scp' }) },
    { alias: 'sftp', entry: entry({ fileTransfer: 'sftp' }) },
    { alias: 'default', entry: entry({}) },
  ]), [])
  assert.deepEqual(tableProblems([
    { alias: 'nas', entry: entry({ fileTransfer: 'ftp' }) },
    { alias: 'box', entry: entry({ fileTransfer: 5 }) },
  ]), [
    { index: 0, field: 'fileTransfer', rule: 'transfer' },
    { index: 1, field: 'fileTransfer', rule: 'transfer' },
  ])
  // A proxy password without an account, and a non-text password, are separate rules.
  assert.deepEqual(tableProblems([{ alias: 'nas', entry: entry({ proxy: { host: 'proxy', password: 'secret' } }) }]), [
    { index: 0, field: 'proxyUsername', rule: 'proxyUsername' },
  ])
  assert.deepEqual(tableProblems([{ alias: 'nas', entry: entry({ proxy: { host: 'proxy', username: 'u', password: 5 } }) }]), [
    { index: 0, field: 'proxyPassword', rule: 'proxyPassword' },
  ])
})

test('the file transfer protocol is written only when it is not the scp default', (t) => {
  const { file } = directoryWith(t)
  saveEntries(file, { revision: null, entries: [
    { alias: 'nas', entry: { ...VALID, fileTransfer: 'sftp' } },
    { alias: 'box', entry: { ...VALID, fileTransfer: 'scp' } },
    { alias: 'router', entry: VALID },
  ] })
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).hosts, {
    nas: { ...VALID, fileTransfer: 'sftp' },
    box: { ...VALID, fileTransfer: 'scp' },
    router: VALID,
  })
  assert.deepEqual(readForEditor(file).problems, [])
  assert.deepEqual(readForEditor(file).hosts.map(({ entry }) => entry.fileTransfer ?? 'scp'), ['sftp', 'scp', 'scp'])
  const before = readFileSync(file, 'utf8')
  assert.deepEqual(refusalOf(() => saveEntries(file, {
    revision: readForEditor(file).revision,
    entries: [{ alias: 'nas', entry: { ...VALID, fileTransfer: 'ftp' } }],
  })), { status: 422, body: { error: 'invalid', problems: [{ index: 0, field: 'fileTransfer', rule: 'transfer' }] } })
  assert.equal(readFileSync(file, 'utf8'), before)
})

test('a valid proxy setting is written and read back without a problem', (t) => {
  const { file } = directoryWith(t)
  const proxy = { type: 'socks5', host: '127.0.0.1', port: 7890, username: 'proxy-user', password: 'proxy-secret' }
  saveEntries(file, { revision: null, entries: [{ alias: 'nas', entry: { ...VALID, proxy } }] })
  const snapshot = readForEditor(file)
  assert.deepEqual(snapshot.problems, [])
  assert.deepEqual(snapshot.hosts, [{ alias: 'nas', entry: { ...VALID, proxy } }])
})

test('saving writes the table, keeps what the form does not edit, and leaves no temporary file', (t) => {
  const { directory, file } = directoryWith(t)
  writeLater(file, JSON.stringify({ _comment: 'kept', hosts: { nas: { ...VALID, note: 'kept too' } }, extra: 1 }))
  const loaded = readForEditor(file)
  saveEntries(file, {
    revision: loaded.revision,
    entries: [
      { alias: 'router', entry: { host: '10.0.0.1', port: 2222, username: 'admin', password: 'router-secret' } },
      { alias: 'nas', entry: { note: 'kept too', host: '10.0.0.5', username: 'ubuntu', password: 'new-secret', rootPassword: 'root-secret' } },
    ],
  })
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
    _comment: 'kept',
    hosts: {
      router: { host: '10.0.0.1', port: 2222, username: 'admin', password: 'router-secret' },
      nas: { note: 'kept too', host: '10.0.0.5', username: 'ubuntu', password: 'new-secret', rootPassword: 'root-secret' },
    },
    extra: 1,
  })
  assert.equal(readFileSync(file, 'utf8').endsWith('}\n'), true)
  assert.deepEqual([...readdirSync(directory)].sort(), ['ssh-hosts.json'])
  // A file that does not exist yet is created with two-space indentation.
  const created = join(directory, 'created.json')
  saveEntries(created, { revision: null, entries: [{ alias: 'nas', entry: VALID }] })
  assert.equal(readFileSync(created, 'utf8'), `${JSON.stringify({ hosts: { nas: VALID } }, null, 2)}\n`)
  assert.deepEqual([...readdirSync(directory)].sort(), ['created.json', 'ssh-hosts.json'])
})

test('a table with a problem is refused with its problems and nothing is written', (t) => {
  const { file } = directoryWith(t)
  const before = JSON.stringify({ hosts: { nas: VALID } })
  writeLater(file, before)
  const refused = refusalOf(() => saveEntries(file, {
    revision: readForEditor(file).revision,
    entries: [{ alias: 'nas', entry: VALID }, { alias: 'nas', entry: { ...VALID, host: '' } }],
  }))
  assert.deepEqual(refused, {
    status: 422,
    body: { error: 'invalid', problems: [{ index: 1, field: 'alias', rule: 'duplicate' }, { index: 1, field: 'host', rule: 'required' }] },
  })
  assert.equal(readFileSync(file, 'utf8'), before)
})

test('a table written against an older file is refused, so an edit made by hand is not overwritten', (t) => {
  const { file } = directoryWith(t)
  writeLater(file, JSON.stringify({ hosts: { nas: VALID } }))
  const { revision } = readForEditor(file)
  writeLater(file, JSON.stringify({ hosts: { nas: VALID, router: VALID } }))
  assert.deepEqual(refusalOf(() => saveEntries(file, { revision, entries: [] })), { status: 409, body: { error: 'changed' } })
  assert.deepEqual(refusalOf(() => saveText(file, { revision, text: '{"hosts":{}}' })), { status: 409, body: { error: 'changed' } })
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).hosts, { nas: VALID, router: VALID })
  // A file created while the form showed none is caught the same way.
  const { file: other } = directoryWith(t)
  assert.deepEqual(refusalOf(() => saveEntries(other, { revision: 'stale', entries: [] })), { status: 409, body: { error: 'changed' } })
  assert.equal(readForEditor(other).exists, false)
})

test('a submission that is not what the form sends is refused before the file is touched', (t) => {
  const { file } = directoryWith(t)
  for (const submission of [null, {}, { entries: 'nas' }, { entries: [{ alias: 5, entry: VALID }] }, { entries: [{ alias: 'nas', entry: 'text' }] }]) {
    assert.deepEqual(refusalOf(() => saveEntries(file, submission)), { status: 400, body: { error: 'invalid-request' } })
  }
  assert.deepEqual(refusalOf(() => saveEntries(file, { entries: Array.from({ length: 1001 }, () => ({ alias: 'nas', entry: VALID })) })), {
    status: 413, body: { error: 'too-many-entries' },
  })
  for (const submission of [null, { text: 5 }]) {
    assert.deepEqual(refusalOf(() => saveText(file, submission)), { status: 400, body: { error: 'invalid-request' } })
  }
  assert.equal(readForEditor(file).exists, false)
})

test('the raw editor writes the text as typed once it is a host file', (t) => {
  const { file } = directoryWith(t)
  saveText(file, { revision: null, text: '{ "hosts": { "nas": "anything" } }' })
  assert.equal(readFileSync(file, 'utf8'), '{ "hosts": { "nas": "anything" } }')
  assert.deepEqual(refusalOf(() => saveText(file, { revision: readForEditor(file).revision, text: '{"hosts": [' })), { status: 422, body: { error: 'not-json' } })
  assert.deepEqual(refusalOf(() => saveText(file, { revision: readForEditor(file).revision, text: '{"host": {}}' })), { status: 422, body: { error: 'no-hosts-record' } })
  assert.equal(readFileSync(file, 'utf8'), '{ "hosts": { "nas": "anything" } }')
})

test('a file that cannot be replaced is reported without leaving a temporary file behind', (t) => {
  const { directory, file } = directoryWith(t)
  const before = JSON.stringify({ hosts: { nas: VALID } })
  writeLater(file, before)
  const { revision } = readForEditor(file)
  // Windows refuses to replace a read-only file; elsewhere a folder that cannot be written to refuses the new file.
  const locked = process.platform === 'win32' ? file : directory
  chmodSync(locked, 0o500)
  try {
    const refusal = refusalOf(() => saveEntries(file, { revision, entries: [] }))
    assert.deepEqual([refusal.status, refusal.body.error], [500, 'write-failed'])
  } finally {
    chmodSync(locked, 0o700)
  }
  assert.equal(readFileSync(file, 'utf8'), before)
  assert.deepEqual([...readdirSync(directory)].sort(), ['ssh-hosts.json'])
})

test('a folder in the place of the host file is reported as a file that cannot be read', (t) => {
  const { directory } = directoryWith(t)
  const blocked = join(directory, 'blocked.json')
  mkdirSync(blocked)
  const snapshot = readForEditor(blocked)
  assert.deepEqual(snapshot.error, { code: 'read-failed', detail: 'EISDIR' })
  assert.deepEqual(refusalOf(() => saveEntries(blocked, { revision: snapshot.revision, entries: [{ alias: 'nas', entry: VALID }] })), {
    status: 500, body: { error: 'read-failed', detail: 'EISDIR' },
  })
  assert.deepEqual([...readdirSync(blocked)].sort(), [])
  // The first save creates the folder the host file lives in, instead of failing on a missing one.
  const created = join(directory, 'parent', 'hosts.json')
  saveText(created, { revision: null, text: '{"hosts":{}}' })
  assert.equal(readFileSync(created, 'utf8'), '{"hosts":{}}')
})

test('a temporary file left by an interrupted write is removed with the routes', (t) => {
  const { directory, file } = directoryWith(t)
  const leftover = join(directory, 'ssh-hosts.json.0123456789ab.tmp')
  writeFileSync(leftover, 'passwords')
  const kept = join(directory, 'ssh-hosts.json.notes.tmp')
  writeFileSync(kept, 'something else')
  const web = connection()
  registerHostRoutes(web, { hostsFile: file })
  assert.deepEqual([...readdirSync(directory)].sort(), ['ssh-hosts.json.notes.tmp'])
})

test('the revision tells apart two versions of the file written in the same clock tick', (t) => {
  const { file } = directoryWith(t)
  writeLater(file, JSON.stringify({ hosts: { nas: { ...VALID, host: '10.0.0.5' } } }))
  const { revision } = readForEditor(file)
  // A hand edit of the same length, with the modification time the file already had.
  const stats = statSync(file)
  writeFileSync(file, JSON.stringify({ hosts: { nas: { ...VALID, host: '10.0.0.6' } } }))
  utimesSync(file, stats.atime, stats.mtime)
  assert.notEqual(readForEditor(file).revision, revision)
  assert.deepEqual(refusalOf(() => saveEntries(file, { revision, entries: [] })), { status: 409, body: { error: 'changed' } })
  // A file that was only touched, as a sync tool does, is not another version.
  const touched = nextWriteTime()
  utimesSync(file, touched, touched)
  assert.equal(readForEditor(file).revision, revisionOf(file))
  // Saving against the revision the form read is accepted once the file is only touched.
  assert.equal(refusalOf(() => saveEntries(file, { revision: readForEditor(file).revision, entries: [] })), undefined)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { hosts: {} })
  // A revision of another kind than the one the form read is that of another file.
  assert.deepEqual(refusalOf(() => saveEntries(file, { revision: 7, entries: [] })).status, 409)
})

test('a byte order mark in front of the JSON is not part of it', (t) => {
  const { file } = directoryWith(t)
  const text = JSON.stringify({ hosts: { nas: VALID } })
  writeLater(file, `\uFEFF${text}`)
  assert.deepEqual(readForEditor(file).hosts, [{ alias: 'nas', entry: VALID }])
  assert.equal(readForEditor(file).text, `\uFEFF${text}`)
  // Saving the table writes the file without the mark; the raw editor writes what was typed.
  saveEntries(file, { revision: readForEditor(file).revision, entries: [{ alias: 'nas', entry: VALID }] })
  assert.equal(readFileSync(file, 'utf8'), `${JSON.stringify({ hosts: { nas: VALID } }, null, 2)}\n`)
  saveText(file, { revision: readForEditor(file).revision, text: `\uFEFF${text}` })
  assert.equal(readFileSync(file, 'utf8'), `\uFEFF${text}`)
})

test('keys of an entry that are named like members of every object are written back', (t) => {
  const { file } = directoryWith(t)
  writeLater(file, '{"hosts":{"nas":{"host":"h","username":"u","password":"p","constructor":"x","toString":"y","__proto__":{"a":1}}}}')
  const { hosts, revision } = readForEditor(file)
  saveEntries(file, { revision, entries: hosts })
  const written = JSON.parse(readFileSync(file, 'utf8')).hosts.nas
  assert.deepEqual(Object.keys(written), ['host', 'username', 'password', 'constructor', 'toString', '__proto__'])
  assert.equal(Object.hasOwn(written, '__proto__'), true)
  assert.deepEqual(written['__proto__'], { a: 1 })
  assert.equal(({}).polluted, undefined)
})

test('a new host file is readable by its owner only, and a replaced one keeps its permissions', { skip: process.platform === 'win32' }, (t) => {
  const { file } = directoryWith(t)
  saveEntries(file, { revision: null, entries: [{ alias: 'nas', entry: VALID }] })
  assert.equal(statSync(file).mode & 0o777, 0o600)
  chmodSync(file, 0o640)
  saveEntries(file, { revision: readForEditor(file).revision, entries: [{ alias: 'nas', entry: VALID }] })
  assert.equal(statSync(file).mode & 0o777, 0o640)
})

test('the first save creates the host file\'s directory, for its owner only', { skip: process.platform === 'win32' }, (t) => {
  const { directory } = directoryWith(t)
  // The default host file sits in the plugin's directory below the harness home, which the first save creates.
  const file = join(directory, 'home', 'dsh-ssh-session', 'ssh-hosts.json')
  saveEntries(file, { revision: null, entries: [{ alias: 'nas', entry: VALID }] })
  assert.equal(readForEditor(file).exists, true)
  assert.equal(statSync(join(directory, 'home', 'dsh-ssh-session')).mode & 0o777, 0o700)
})

test('the routes read and write the file for the browser and answer a refusal with its status', async (t) => {
  const { file } = directoryWith(t)
  const web = connection()
  let saved = 0
  const disposers = registerHostRoutes(web, { hostsFile: file }, () => {
    saved += 1
    throw new Error('a host that could not be registered')
  })
  // The connection keeps one route per path: reading and writing the file share it.
  assert.deepEqual([...web.routes.keys()].sort(), [HOSTS_ROUTE, HOSTS_TEMPLATE_ROUTE, HOSTS_TEST_ROUTE, HOSTS_TEXT_ROUTE, HOSTS_TRUST_ROUTE].sort())
  // A route that does not name how its body arrives is read as a stream, which a GET cannot be.
  for (const route of web.routes.values()) assert.equal(route.requestBody, 'buffered', route.path)
  const hosts = web.routes.get(HOSTS_ROUTE)
  assert.deepEqual([...hosts.methods].sort(), ['GET', 'POST'])
  const template = web.routes.get(HOSTS_TEMPLATE_ROUTE)
  assert.deepEqual([...template.methods], ['GET'])
  const testRoute = web.routes.get(HOSTS_TEST_ROUTE)
  assert.deepEqual([...testRoute.methods], ['POST'])
  const trustRoute = web.routes.get(HOSTS_TRUST_ROUTE)
  assert.deepEqual([...trustRoute.methods], ['POST'])

  const read = await call(hosts)
  assert.equal(read.status, 200)
  assert.equal(read.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await read.json(), { path: file, revision: null, exists: false, text: null, hosts: [], problems: [], error: null })

  // The template is the example file that ships beside the plugin, and needs no host file to answer.
  const example = await call(template)
  assert.equal(example.status, 200)
  assert.equal(example.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await example.json(), {
    filename: 'ssh-hosts.example.json',
    text: readFileSync(new URL('../ssh-hosts.example.json', import.meta.url), 'utf8'),
  })

  const refused = await call(hosts, posted({ revision: null, entries: [{ alias: 'nas', entry: { ...VALID, host: '' } }] }))
  assert.equal(refused.status, 422)
  assert.deepEqual(await refused.json(), { error: 'invalid', problems: [{ index: 0, field: 'host', rule: 'required' }] })
  assert.equal(saved, 0)

  // A write is complete once the file is written, whatever the caller then fails to do with it.
  const written = await call(hosts, posted({ revision: null, entries: [{ alias: 'nas', entry: VALID }] }))
  assert.equal(written.status, 200)
  assert.equal((await written.json()).hosts[0].alias, 'nas')
  assert.equal(saved, 1)

  const stale = await call(web.routes.get(HOSTS_TEXT_ROUTE), posted({ revision: null, text: '{"hosts":{}}' }))
  assert.equal(stale.status, 409)
  assert.deepEqual(await stale.json(), { error: 'changed' })

  // The size of a request is measured, not announced.
  const large = await call(hosts, posted({ revision: null, entries: [], padding: 'x'.repeat(MAX_BODY_BYTES) }))
  assert.equal(large.status, 413)
  assert.deepEqual(await large.json(), { error: 'too-large' })
  const plain = await call(hosts, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })
  assert.equal(plain.status, 415)
  const notJson = await call(hosts, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'not json' })
  assert.equal(notJson.status, 400)
  assert.deepEqual(await notJson.json(), { error: 'invalid-json' })
  assert.deepEqual(await (await call(hosts, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '[]' })).json(), { error: 'invalid-json' })

  // A key the form does not edit, nested too deeply to be written back, is refused before the file is touched.
  const deep = `{"revision":${JSON.stringify(readForEditor(file).revision)},"entries":[{"alias":"nas","entry":{"host":"h","username":"u","password":"p","deep":${'{"v":'.repeat(5000)}1${'}'.repeat(5000)}}}]}`
  const unwritable = await call(hosts, { method: 'POST', headers: { 'content-type': 'application/json' }, body: deep })
  assert.equal(unwritable.status, 413)
  assert.deepEqual(await unwritable.json(), { error: 'not-writable' })
  assert.equal(saved, 1)

  for (const dispose of disposers) dispose()
  assert.equal(web.routes.size, 0)
})
