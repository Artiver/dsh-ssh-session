/**
 * Unit tests of the host table: defaults, validation and secret-free messages.
 * @module dsh-ssh-session/test/hosts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HostsError, aliasReader, inspectEntry, listAliases, loadEntry, parseHostFileText, readHostTable, validateEntry } from '../lib/hosts.js'
import { nextWriteTime, writeLater } from './support.mjs'

const VALID = { host: '10.0.0.5', port: 2222, username: 'ubuntu', password: 'login-secret', rootUsername: 'root', rootPassword: 'root-secret' }

function tableWith(t, hosts) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-hosts-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'hosts.json')
  writeFileSync(file, JSON.stringify({ hosts }))
  return file
}

test('a complete entry validates with its defaults and keeps passwords untrimmed', () => {
  const entry = validateEntry('nas', { ...VALID, port: undefined, rootUsername: undefined, password: ' spaced ' })
  assert.deepEqual(entry, {
    host: '10.0.0.5',
    port: 22,
    username: 'ubuntu',
    password: ' spaced ',
    rootUsername: 'root',
    rootPassword: 'root-secret',
    fileTransfer: 'scp',
    useSu: true,
  })
})

test('su runs only when both rootUsername and rootPassword have a value', () => {
  const useSu = (raw) => validateEntry('nas', { ...VALID, ...raw }).useSu
  assert.equal(useSu({}), true)
  // rootUsername keeps its default, so leaving it out does not turn su off.
  assert.equal(useSu({ rootUsername: undefined }), true)
  assert.equal(useSu({ rootPassword: undefined }), false)
  assert.equal(useSu({ rootPassword: '  ' }), false)
  assert.equal(useSu({ rootUsername: '' }), false)
  // Without su the session keeps the login account's shell, so both root settings stay empty.
  assert.deepEqual(validateEntry('nas', { host: '10.0.0.5', username: 'root', password: 'login-secret' }), {
    host: '10.0.0.5',
    port: 22,
    username: 'root',
    password: 'login-secret',
    rootUsername: 'root',
    rootPassword: '',
    fileTransfer: 'scp',
    useSu: false,
  })
  // A value that is present but is not text is a mistake, not a request to skip su.
  assert.throws(() => validateEntry('nas', { ...VALID, rootPassword: 1234 }), /hosts\[nas\]\.rootPassword must be a non-empty string/)
  assert.throws(() => validateEntry('nas', { ...VALID, rootUsername: null }), /hosts\[nas\]\.rootUsername must be a non-empty string/)
})

test('fileTransfer defaults to scp and accepts only scp or sftp', () => {
  assert.equal(validateEntry('nas', VALID).fileTransfer, 'scp')
  assert.equal(validateEntry('nas', { ...VALID, fileTransfer: 'scp' }).fileTransfer, 'scp')
  assert.equal(validateEntry('nas', { ...VALID, fileTransfer: 'sftp' }).fileTransfer, 'sftp')
  for (const value of ['ftp', 'SFTP', '', 5, null]) {
    assert.throws(() => validateEntry('nas', { ...VALID, fileTransfer: value }), (error) => {
      assert.ok(error instanceof HostsError)
      assert.equal(error.message, 'hosts[nas].fileTransfer must be "scp" or "sftp"')
      assert.equal(error.field, 'fileTransfer')
      assert.equal(error.rule, 'transfer')
      return true
    })
  }
})

test('inspectEntry lists every broken field of one entry in a stable order', () => {
  const { entry, problems } = inspectEntry('nas', {
    host: '',
    port: 70_000,
    username: ' ',
    password: 7,
    rootUsername: '1; rm',
    suPromptPattern: '(',
    fileTransfer: 'ftp',
    proxy: { type: 'http', host: 'proxy', port: 0, username: '', password: 'secret', extra: 1 },
  })
  assert.equal(entry.host, 'host')
  assert.equal(entry.fileTransfer, 'ftp')
  assert.equal(entry.useSu, false)
  assert.deepEqual(problems, [
    { field: 'host', rule: 'required' },
    { field: 'username', rule: 'required' },
    { field: 'password', rule: 'required' },
    { field: 'fileTransfer', rule: 'transfer' },
    { field: 'proxy', rule: 'proxyType' },
    { field: 'proxyPort', rule: 'port' },
    { field: 'proxyUsername', rule: 'required' },
    { field: 'port', rule: 'port' },
    { field: 'rootUsername', rule: 'account' },
    { field: 'suPromptPattern', rule: 'regex' },
  ])
  assert.ok(!JSON.stringify(problems).includes('secret'))
  // A non-object entry yields one problem and no entry.
  assert.deepEqual(inspectEntry('nas', 'host'), { entry: undefined, problems: [{ field: 'entry', rule: 'object' }] })
  assert.deepEqual(inspectEntry('bad alias!', {}), { entry: undefined, problems: [{ field: 'alias', rule: 'alias' }] })
  // A broken suPromptPattern does not stop the other problems from being reported.
  assert.deepEqual(inspectEntry('nas', { ...VALID, suPromptPattern: '(' }).problems, [{ field: 'suPromptPattern', rule: 'regex' }])
})

test('host file text parsing accepts a byte order mark and rejects non-JSON', () => {
  assert.deepEqual(parseHostFileText('\uFEFF{"hosts":{"nas":{}}}'), { hosts: { nas: {} } })
  assert.deepEqual(parseHostFileText('{"hosts":{}}'), { hosts: {} })
  assert.equal(parseHostFileText('{"hosts": ['), undefined)
  assert.equal(parseHostFileText(''), undefined)
})

test('readHostTable explains an unreadable, malformed or wrongly shaped file without naming its path', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-hosts-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const missing = join(directory, 'missing.json')
  assert.throws(() => readHostTable(missing), (error) => {
    assert.ok(error instanceof HostsError)
    assert.equal(error.missing, true)
    assert.match(error.message, /^cannot read the SSH host file \(ENOENT\)$/)
    assert.ok(!error.message.includes(directory))
    return true
  })
  const malformed = join(directory, 'malformed.json')
  writeFileSync(malformed, '[')
  assert.throws(() => readHostTable(malformed), /the SSH host file is not valid JSON/)
  for (const text of ['[]', '{}', '{"hosts": []}', '{"hosts": null}']) {
    const file = join(directory, 'wrong.json')
    writeFileSync(file, text)
    assert.throws(() => readHostTable(file), /must contain an object with a "hosts" record/)
  }
  const unreadable = join(directory, 'folder.json')
  mkdirSync(unreadable)
  assert.throws(() => readHostTable(unreadable), (error) => error.missing === false && /EISDIR/.test(error.message))
})

test('a SOCKS5 proxy is optional, defaults its port and type, and keeps its credentials off the message', () => {
  assert.equal(validateEntry('nas', VALID).proxy, undefined)
  assert.deepEqual(validateEntry('nas', { ...VALID, proxy: { host: '127.0.0.1', port: 7890, username: 'proxy-user', password: 'proxy-secret' } }).proxy, {
    type: 'socks5', host: '127.0.0.1', port: 7890, username: 'proxy-user', password: 'proxy-secret',
  })
  assert.deepEqual(validateEntry('nas', { ...VALID, proxy: { host: 'proxy' } }).proxy, { type: 'socks5', host: 'proxy', port: 1080 })
  // An account without a password is no-auth only when the password is left out; with the account, an empty password is kept.
  assert.deepEqual(validateEntry('nas', { ...VALID, proxy: { host: 'proxy', username: 'proxy-user' } }).proxy, {
    type: 'socks5', host: 'proxy', port: 1080, username: 'proxy-user', password: '',
  })

  const cases = [
    [{ proxy: null }, 'hosts[nas].proxy must be an object', 'proxy', 'proxyObject'],
    [{ proxy: 'socks5://127.0.0.1:1080' }, 'hosts[nas].proxy must be an object', 'proxy', 'proxyObject'],
    [{ proxy: { type: 'http', host: 'proxy' } }, 'hosts[nas].proxy.type must be "socks5"', 'proxy', 'proxyType'],
    [{ proxy: { host: '' } }, 'hosts[nas].proxy.host must be a non-empty string', 'proxyHost', 'required'],
    [{ proxy: { host: 'proxy', port: 0 } }, 'hosts[nas].proxy.port must be an integer from 1 to 65535', 'proxyPort', 'port'],
    [{ proxy: { host: 'proxy', username: '' } }, 'hosts[nas].proxy.username must be a non-empty string', 'proxyUsername', 'required'],
    [{ proxy: { host: 'proxy', password: 'proxy-secret' } }, 'hosts[nas].proxy.username is required when proxy.password is set', 'proxyUsername', 'proxyUsername'],
    [{ proxy: { host: 'proxy', username: 'proxy-user', password: 5 } }, 'hosts[nas].proxy.password must be a string', 'proxyPassword', 'proxyPassword'],
  ]
  for (const [raw, message, field, rule] of cases) {
    assert.throws(() => validateEntry('nas', { ...VALID, ...raw }), (error) => {
      assert.ok(error instanceof HostsError)
      assert.equal(error.message, message)
      assert.equal(error.field, field)
      assert.equal(error.rule, rule)
      assert.ok(!error.message.includes('proxy-secret'))
      return true
    })
  }
})

test('an invalid entry is reported by alias and field without any value', () => {
  const cases = [
    [{ ...VALID, host: '' }, 'hosts[nas].host must be a non-empty string'],
    [{ ...VALID, port: 70_000 }, 'hosts[nas].port must be an integer from 1 to 65535'],
    [{ ...VALID, rootUsername: 'root; rm -rf /' }, 'hosts[nas].rootUsername must be an account name'],
    [{ ...VALID, suPromptPattern: '(' }, 'hosts[nas].suPromptPattern must be a regular expression'],
    [null, 'hosts[nas] must be an object'],
  ]
  for (const [raw, message] of cases) {
    assert.throws(() => validateEntry('nas', raw), (error) => error instanceof HostsError && error.message === message)
  }
  assert.throws(() => validateEntry('bad alias!', VALID), /host entry name/)
})

test('loadEntry resolves one configured alias and refuses an unknown one', (t) => {
  const file = tableWith(t, { nas: { ...VALID, host: '10.0.0.20' } })
  assert.equal(loadEntry(file, 'nas').host, '10.0.0.20')
  assert.throws(() => loadEntry(file, 'unknown'), /host "unknown" is not configured/)
})

test('listAliases keeps valid hosts and reports each invalid one', (t) => {
  const file = tableWith(t, { zeta: VALID, alpha: VALID, broken: { ...VALID, password: '' }, 'bad name': VALID })
  assert.deepEqual(listAliases(file), {
    aliases: ['alpha', 'zeta'],
    problems: ['a host entry name may use letters, digits, ".", "_" and "-" only', 'hosts[broken].password must be a non-empty string'],
  })
})

test('an unreadable or malformed host file fails without naming its path or contents', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-hosts-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const missing = join(directory, 'missing.json')
  assert.throws(() => listAliases(missing), (error) => error instanceof HostsError && !error.message.includes(directory))
  const malformed = join(directory, 'malformed.json')
  writeFileSync(malformed, '{"hosts": [')
  assert.throws(() => listAliases(malformed), /not valid JSON/)
  const wrong = join(directory, 'wrong.json')
  writeFileSync(wrong, JSON.stringify({ hosts: [] }))
  assert.throws(() => loadEntry(wrong, 'nas'), /must contain an object with a "hosts" record/)
})

test('the alias reader reads a file again only after it changed', (t) => {
  const file = tableWith(t, { nas: VALID })
  let reads = 0
  const read = aliasReader((path) => {
    reads += 1
    return listAliases(path)
  })
  const first = read(file)
  assert.deepEqual(first.aliases, ['nas'])
  // A caller cannot change what was remembered, and an unchanged file is not read again.
  first.aliases.push('injected')
  assert.deepEqual(read(file), { aliases: ['nas'], problems: [] })
  assert.equal(reads, 1)
  // A renamed entry keeps the size of the file, so only the modification time tells.
  writeLater(file, JSON.stringify({ hosts: { box: VALID } }))
  assert.deepEqual(read(file).aliases, ['box'])
  assert.equal(reads, 2)
})

test('the alias reader does not remember a file it could not read, so a repair is noticed at once', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-hosts-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'hosts.json')
  const read = aliasReader()
  // A file that is not there yet is an installation with no hosts, which the reader marks as such.
  assert.throws(() => read(file), (error) => error.missing === true && /cannot read the SSH host file/.test(error.message))
  writeLater(file, JSON.stringify({ hosts: { nas: VALID } }))
  assert.deepEqual(read(file).aliases, ['nas'])
  writeLater(file, '{"hosts": [')
  assert.throws(() => read(file), /not valid JSON/)
  writeLater(file, JSON.stringify({ hosts: { nas: VALID, router: VALID } }))
  assert.deepEqual(read(file).aliases, ['nas', 'router'])
})

test('the alias reader is told to forget a file a write kept the size and the time of', (t) => {
  const file = tableWith(t, { nas: VALID })
  let reads = 0
  const read = aliasReader((path) => {
    reads += 1
    return listAliases(path)
  })
  assert.deepEqual(read(file).aliases, ['nas'])
  // A write with the same length, given the modification time the file already had: the reader cannot tell.
  const time = nextWriteTime()
  utimesSync(file, time, time)
  assert.deepEqual(read(file).aliases, ['nas'])
  writeFileSync(file, JSON.stringify({ hosts: { box: VALID } }))
  utimesSync(file, time, time)
  assert.deepEqual(read(file).aliases, ['nas'])
  read.forget(file)
  assert.deepEqual(read(file).aliases, ['box'])
  assert.equal(reads, 3)
})

test('a byte order mark in front of the JSON is not part of it', (t) => {
  const file = tableWith(t, { nas: VALID })
  writeLater(file, `\uFEFF${JSON.stringify({ hosts: { nas: VALID } })}`)
  assert.deepEqual(listAliases(file).aliases, ['nas'])
  assert.equal(loadEntry(file, 'nas').host, '10.0.0.5')
})
