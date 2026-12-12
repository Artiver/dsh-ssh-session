/**
 * Unit tests of the host table: defaults, validation and secret-free messages.
 * @module dsh-ssh-session/test/hosts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HostsError, aliasReader, listAliases, loadEntry, validateEntry } from '../lib/hosts.js'

const VALID = { host: '10.0.0.5', port: 2222, username: 'ubuntu', password: 'login-secret', rootUsername: 'root', rootPassword: 'root-secret' }

/** Modification times move forward by a growing offset, so no two writes in these tests share one. */
let offset = 0

/** Write text to a file with a modification time later than that of any earlier write. */
function writeLater(file, text) {
  writeFileSync(file, text)
  const time = new Date(Date.now() + (offset += 60_000))
  utimesSync(file, time, time)
}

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
    useSu: false,
  })
  // A value that is present but is not text is a mistake, not a request to skip su.
  assert.throws(() => validateEntry('nas', { ...VALID, rootPassword: 1234 }), /hosts\[nas\]\.rootPassword must be a non-empty string/)
  assert.throws(() => validateEntry('nas', { ...VALID, rootUsername: null }), /hosts\[nas\]\.rootUsername must be a non-empty string/)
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

test('loadEntry resolves the jump host and refuses missing or nested jumps', (t) => {
  const file = tableWith(t, {
    router: VALID,
    nas: { ...VALID, host: '10.0.0.20', via: 'router' },
    loop: { ...VALID, via: 'nas' },
    dangling: { ...VALID, via: 'nowhere' },
  })
  const { entry, jump } = loadEntry(file, 'nas')
  assert.equal(entry.via, 'router')
  assert.equal(jump.host, '10.0.0.5')
  assert.throws(() => loadEntry(file, 'loop'), /cannot itself use "via"/)
  assert.throws(() => loadEntry(file, 'dangling'), /jumps through "nowhere", which is not configured/)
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
  const time = new Date(Date.now() + (offset += 60_000))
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
  assert.equal(loadEntry(file, 'nas').entry.host, '10.0.0.5')
})
