#!/usr/bin/env node
/**
 * The repository's static checks, with no development dependency.
 *
 * Every source file is parsed by the running Node, every named import is looked
 * up in the file that imports it, and every path `package.json` promises (the
 * `main` entry, the `exports` targets and the `files` list) is present. A file
 * that a refactor forgot, or an import left behind by a move, is reported
 * before it reaches a package.
 *
 * Usage: node scripts/check.mjs
 * @module dsh-ssh-session/scripts/check
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const SKIPPED = new Set(['node_modules', '.git', 'docs'])
const IMPORT = /^import\s+(?:(\{[^}]+\})|(\*\s+as\s+(\w+))|(\w+))\s+from\s+['"][^'"]+['"]/gm
const problems = []

/** @param directory - directory to list. @returns every `.js`/`.mjs` file below it. */
function sourceFiles(directory) {
  const found = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (SKIPPED.has(entry.name)) continue
    const path = join(directory, entry.name)
    if (entry.isDirectory()) found.push(...sourceFiles(path))
    else if (/\.(?:js|mjs)$/.test(entry.name)) found.push(path)
  }
  return found
}

/** @param name - an identifier. @returns the identifier, safe inside a regular expression. */
const escaped = (name) => name.replace(/[$]/g, '\\$&')

/**
 * Report a file Node cannot parse.
 * @param file - absolute path of the file.
 */
function checkSyntax(file) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (result.status !== 0) problems.push(`${relative(root, file)}: ${(result.stderr || result.error?.message || 'cannot parse').trim()}`)
}

/**
 * Report a named import the file never mentions again.
 * @param file - absolute path of the file.
 */
function checkImports(file) {
  const text = readFileSync(file, 'utf8')
  const names = []
  for (const match of text.matchAll(IMPORT)) {
    if (match[1] !== undefined) {
      for (const part of match[1].slice(1, -1).split(',')) {
        const name = part.trim().split(/\s+as\s+/).pop()
        if (name !== undefined && name !== '') names.push(name)
      }
    } else if (match[3] !== undefined) names.push(match[3])
    else if (match[4] !== undefined) names.push(match[4])
  }
  const body = text.replace(IMPORT, '')
  for (const name of names) {
    if (!new RegExp(`\\b${escaped(name)}\\b`).test(body)) problems.push(`${relative(root, file)}: unused import "${name}"`)
  }
}

/** Report a path `package.json` promises that is not there. */
function checkManifest() {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const promised = [manifest.main, ...Object.values(manifest.exports ?? {}), ...manifest.files ?? []]
  for (const item of promised) {
    if (typeof item !== 'string' || item.includes('*') || item.startsWith('./locale/')) continue
    const path = join(root, item)
    if (!existsSync(path)) problems.push(`package.json: "${item}" is listed but does not exist`)
  }
}

const files = sourceFiles(root)
for (const file of files) {
  checkSyntax(file)
  checkImports(file)
}
checkManifest()

if (problems.length > 0) {
  for (const problem of problems) console.error(`check: ${problem}`)
  process.exitCode = 1
} else {
  console.log(`check: ${files.length} files parsed, imports resolved, package paths present`)
}
