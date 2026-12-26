/**
 * Tests of the optional-dependency loader shared by the SSH client and the
 * SOCKS5 proxy: it accepts the export shapes a CommonJS package takes and
 * only falls through to another candidate when the module is not installed.
 * @module dsh-ssh-session/test/module-loader
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadOptional, notInstalled } from '../lib/module-loader.js'

/** A temporary directory holding a node_modules tree, removed with the test. */
function modulesDir(t) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-loader-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

/** Write one CommonJS package below a temporary node_modules directory. */
function packageAt(directory, name, source) {
  const folder = join(directory, 'node_modules', name)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ name, version: '1.0.0', main: 'index.js' }))
  writeFileSync(join(folder, 'index.js'), source)
  return folder
}

test('notInstalled recognizes only module-resolution failures', () => {
  for (const code of ['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND', 'ERR_REQUIRE_ESM']) assert.equal(notInstalled({ code }), true, code)
  for (const error of [{ code: 'EACCES' }, new Error('boom'), undefined]) assert.equal(notInstalled(error), false)
})

test('a constructor is found in a named export, a default export, or a default function', async (t) => {
  const directory = modulesDir(t)
  packageAt(directory, 'named-pkg', 'module.exports = { Thing: class Thing { constructor() { this.kind = "named" } } }')
  const named = await loadOptional({ directories: [directory], specifiers: ['named-pkg'], exportName: 'Thing', missing: 'missing' })
  assert.equal(new named.Thing().kind, 'named')
  assert.equal(typeof named.Thing, 'function')

  packageAt(directory, 'default-object-pkg', 'module.exports = { default: { Thing: class Thing { constructor() { this.kind = "default-object" } } } }')
  const defaultObject = await loadOptional({ directories: [directory], specifiers: ['default-object-pkg'], exportName: 'Thing', missing: 'missing' })
  assert.equal(new defaultObject.Thing().kind, 'default-object')

  packageAt(directory, 'default-function-pkg', 'module.exports = { default: class Thing { constructor() { this.kind = "default-function" } } }')
  const defaultFunction = await loadOptional({ directories: [directory], specifiers: ['default-function-pkg'], exportName: 'Thing', missing: 'missing' })
  assert.equal(new defaultFunction.Thing().kind, 'default-function')
})

test('directories and specifiers are tried in order, and a bare import is the fallback', async (t) => {
  const empty = modulesDir(t)
  const later = modulesDir(t)
  packageAt(later, 'candidate', 'module.exports = { Thing: class Thing { constructor() { this.kind = "later" } } }')
  // A missing earlier directory and a missing earlier specifier do not stop the search.
  const found = await loadOptional({
    directories: [undefined, '', empty, later],
    specifiers: ['absent-package', 'candidate'],
    exportName: 'Thing',
    missing: 'missing',
  })
  assert.equal(new found.Thing().kind, 'later')
  // Without a matching directory, a built-in module's named export is found through import().
  const builtin = await loadOptional({ directories: [empty], specifiers: ['node:path'], exportName: 'join', missing: 'missing' })
  assert.equal(builtin.join, (await import('node:path')).join)
})

test('a package that throws while loading is reported instead of skipped', async (t) => {
  const directory = modulesDir(t)
  packageAt(directory, 'broken-pkg', 'throw new Error("package is broken")')
  await assert.rejects(
    loadOptional({ directories: [directory], specifiers: ['broken-pkg', 'node:path'], exportName: 'Thing', missing: 'missing' }),
    /package is broken/,
  )
  await assert.rejects(
    loadOptional({ directories: [directory], specifiers: ['not-here-anywhere'], exportName: 'Thing', missing: 'add the dependency first' }),
    /add the dependency first/,
  )
})
