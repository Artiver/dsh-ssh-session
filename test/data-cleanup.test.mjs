/**
 * Unit tests of the data-directory cleanup: what the dialog reads, what the
 * confirmation deletes, and what the routes refuse.
 * @module dsh-ssh-session/test/data-cleanup
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DATA_DELETE_ROUTE, DATA_ROUTE, deleteDataDirectory, inspectDataDirectory, registerDataRoutes } from '../lib/data-cleanup.js'
import { EditorError } from '../lib/host-editor.js'

/** A temporary harness home; the plugin's directory is created by the test that needs it. */
function harness(t) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-data-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const directory = join(home, '.dsh', 'dsh-ssh-session')
  return { home, directory, data: { env: {}, home } }
}

/** The plugin's configuration as a resolved config holds it: absolute paths into the data directory. */
function configOf(directory, overrides = {}) {
  return {
    hostsFile: join(directory, 'ssh-hosts.json'),
    knownHostsFile: join(directory, 'known-hosts.json'),
    ...overrides,
  }
}

/** What a refusal comes to, or nothing when the operation succeeded. */
function refusalOf(operation) {
  try {
    operation()
    return undefined
  } catch (error) {
    assert.ok(error instanceof EditorError, `expected an EditorError, got ${error}`)
    return { status: error.status, body: error.body }
  }
}

/** A Web connection that keeps the routes registered on it, one per path as the real one does. */
function connection() {
  const routes = new Map()
  return {
    routes,
    fetch: {
      register: (route) => {
        if (routes.has(route.path)) throw new Error(`exact Fetch route "${route.path}" is already registered`)
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
  }
}

/** Call a registered route as the Web connection would. */
const call = (route, init = {}) => route.fetch(new Request(`http://127.0.0.1${route.path}`, init))

/** A POST body as the dialog sends it. */
const posted = (value) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) })

test('a directory that is not there yet has nothing to delete', (t) => {
  const { home, directory, data } = harness(t)
  const info = inspectDataDirectory(configOf(directory), data)
  assert.equal(info.directory, directory)
  assert.equal(info.exists, false)
  assert.equal(info.fileCount, 0)
  assert.deepEqual(info.entries, [])
  assert.deepEqual(deleteDataDirectory(configOf(directory), data), { deleted: false, directory, fileCount: 0, totalBytes: 0 })
  assert.equal(existsSync(home), true)
})

test('the inspection lists the files the directory holds and the configured files it does not', (t) => {
  const { directory, data } = harness(t)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'ssh-hosts.json'), JSON.stringify({ hosts: {} }))
  writeFileSync(join(directory, 'known-hosts.json'), '{}')
  const outsideFile = join(data.home, 'hosts-elsewhere.json')
  writeFileSync(outsideFile, '{"hosts":{}}')

  const info = inspectDataDirectory(configOf(directory, { hostsFile: outsideFile }), data)
  assert.equal(info.exists, true)
  assert.deepEqual(info.entries.map((entry) => entry.name), ['known-hosts.json', 'ssh-hosts.json'])
  assert.equal(info.fileCount, 2)
  assert.equal(info.totalBytes, readFileSync(join(directory, 'ssh-hosts.json')).length + 2)
  assert.deepEqual(info.outside, [outsideFile])
})

test('a link where the directory should be is refused, not followed', (t) => {
  const { home, directory, data } = harness(t)
  mkdirSync(join(home, '.dsh'), { recursive: true })
  const real = join(home, 'elsewhere')
  mkdirSync(real)
  writeFileSync(join(real, 'ssh-hosts.json'), '{}')
  try {
    symlinkSync(real, directory, 'dir')
  } catch (error) {
    // Windows only lets an elevated or developer-mode process create a link; the check below needs one.
    if (error?.code === 'EPERM' || error?.code === 'EACCES') {
      t.skip('creating a symbolic link is not permitted here')
      return
    }
    throw error
  }

  const refusal = refusalOf(() => inspectDataDirectory(configOf(directory), data))
  assert.equal(refusal.status, 409)
  assert.equal(refusal.body.error, 'not-a-directory')
  assert.equal(existsSync(join(real, 'ssh-hosts.json')), true)
})

test('a deletion removes the directory and leaves configured files outside it', (t) => {
  const { directory, data } = harness(t)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'ssh-hosts.json'), '{"hosts":{"nas":{}}}')
  writeFileSync(join(directory, 'known-hosts.json'), '{}')
  const outsideFile = join(data.home, 'hosts-elsewhere.json')
  writeFileSync(outsideFile, '{"hosts":{}}')

  const result = deleteDataDirectory(configOf(directory, { hostsFile: outsideFile }), data)
  assert.deepEqual(result.deleted, true)
  assert.equal(result.fileCount, 2)
  assert.equal(existsSync(directory), false)
  assert.equal(readFileSync(outsideFile, 'utf8'), '{"hosts":{}}')
})

test('the routes read the directory and delete only what the confirmation asks for', async (t) => {
  const { directory, data } = harness(t)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'ssh-hosts.json'), '{}')
  const configured = configOf(directory)
  const web = connection()
  let deleted = 0
  const routes = registerDataRoutes(web, configured, {
    ...data,
    onDeleted: () => { deleted += 1 },
  })
  assert.deepEqual([...web.routes.keys()].sort(), [DATA_ROUTE, DATA_DELETE_ROUTE].sort())

  const read = await call(web.routes.get(DATA_ROUTE))
  assert.equal(read.status, 200)
  const info = await read.json()
  assert.equal(info.exists, true)
  assert.equal(info.fileCount, 1)
  assert.equal(deleted, 0)

  // A request without the JSON confirmation deletes nothing, and the dialog's own mistake stays visible.
  const unconfirmed = await call(web.routes.get(DATA_DELETE_ROUTE), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) })
  assert.equal(unconfirmed.status, 400)
  assert.equal((await unconfirmed.json()).error, 'confirmation-required')
  assert.equal(existsSync(directory), true)

  const wrongType = await call(web.routes.get(DATA_DELETE_ROUTE), { method: 'POST', body: 'confirm=true' })
  assert.equal(wrongType.status, 415)
  assert.equal(existsSync(directory), true)

  const removed = await call(web.routes.get(DATA_DELETE_ROUTE), posted({ confirm: true }))
  assert.equal(removed.status, 200)
  const answer = await removed.json()
  assert.equal(answer.deleted, true)
  assert.equal(existsSync(directory), false)
  assert.equal(deleted, 1)

  // The directory is gone, so a second confirmation says so instead of failing.
  const again = await call(web.routes.get(DATA_DELETE_ROUTE), posted({ confirm: true }))
  assert.equal((await again.json()).deleted, false)
  assert.equal(deleted, 1)

  for (const dispose of routes) dispose()
  assert.equal(web.routes.size, 0)
})
