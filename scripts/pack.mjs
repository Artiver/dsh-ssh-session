#!/usr/bin/env node
/**
 * Builds the installable archive of this plugin.
 *
 * The shipped files are copied to a temporary directory, the runtime dependencies
 * are installed next to them, the tests run there, and the result is written as a
 * zip archive whose top-level folder is the package name. Only the files named by
 * `package.json` (`files`, plus `package.json` itself) enter the archive: the
 * tests, this script and `.gitignore` are copied as well so that the tests can run,
 * but they are development material that the plugin never loads. A host table or a
 * trust store kept in the package directory is never copied.
 *
 * Usage: node scripts/pack.mjs [--out <archive.zip>] [--no-install] [--no-test]
 *   --out         where to write the archive; by default beside the package directory
 *   --no-install  copy the package directory's own node_modules instead of installing
 *   --no-test     skip the tests in the temporary copy
 *
 * When started through `npm run pack`, the script runs the npm that belongs to the
 * running Node, so no npm command needs to be reachable on PATH.
 * @module dsh-ssh-session/scripts/pack
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import * as zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
/** Copied to the temporary directory; `package.json` is required to load the bundle, and npm only adds it automatically when publishing. */
const COPIED = ['package.json', ...manifest.files, 'test', 'scripts', '.gitignore']
/** Copied for the test run but kept out of the archive: the plugin never loads them. */
const DEVELOPMENT_ONLY = new Set(['test', 'scripts', '.gitignore'])
/** Never shipped: local secrets. */
const SECRETS = new Set(['ssh-hosts.json', 'known-hosts.json'])
/** Not copied from the package directory: the secrets, and dependencies, which the copy receives afresh. */
const NOT_SHIPPED = new Set([...SECRETS, 'node_modules'])

/** @returns the command-line options. */
function options() {
  const parsed = { out: undefined, install: true, test: true }
  const arguments_ = process.argv.slice(2)
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index]
    if (argument === '--out') parsed.out = arguments_[index + 1] !== undefined ? resolve(arguments_[index + 1]) : undefined
    else if (argument === '--no-install') parsed.install = false
    else if (argument === '--no-test') parsed.test = false
    else {
      fail(`unknown option "${argument}"; usage: node scripts/pack.mjs [--out <archive.zip>] [--no-install] [--no-test]`)
    }
    if (argument === '--out') index += 1
  }
  if (parsed.out === undefined) parsed.out = resolve(root, '..', `${manifest.name}-${manifest.version}.zip`)
  return parsed
}

/** A failure that is reported as one line; the staging directory is still removed. */
class PackError extends Error {}

/** @param message - explanation. @returns never; throws for the caller to report. */
function fail(message) {
  throw new PackError(message)
}

/**
 * @param directory - directory to list.
 * @param base - directory the returned paths are relative to; the listed directory by default.
 * @param skipped - entry names to leave out; the secrets by default.
 * @returns every file below the directory, as paths relative to `base`.
 */
function filesBelow(directory, base = directory, skipped = SECRETS) {
  const found = []
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (skipped.has(entry.name)) continue
      const path = join(current, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) found.push(relative(base, path))
    }
  }
  walk(directory)
  return found
}

/** @returns the shipped files as paths relative to the package directory. */
function shippedFiles() {
  const files = new Set()
  for (const item of COPIED) {
    const path = join(root, item)
    if (!existsSync(path)) fail(`"${item}" is listed in package.json but does not exist`)
    if (statSync(path).isDirectory()) {
      for (const file of filesBelow(path, root, NOT_SHIPPED)) files.add(file)
    } else {
      files.add(item)
    }
  }
  return [...files].sort()
}

/** @param source - file to copy. @param targetRoot - root of the copy. @param relativePath - path of the file inside the package. */
function copy(source, targetRoot, relativePath) {
  const target = join(targetRoot, relativePath)
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(source, target)
}

/**
 * Run a command and fail when it does not succeed.
 * @param command - executable.
 * @param arguments_ - arguments.
 * @param cwd - working directory.
 * @param extra - further spawn options.
 */
function run(command, arguments_, cwd, extra = {}) {
  const result = spawnSync(command, arguments_, { cwd, stdio: 'inherit', ...extra })
  if (result.error !== undefined) fail(`cannot start ${command}: ${result.message}`)
  if (result.status !== 0) fail(`${command} ${arguments_.join(' ')} exited with code ${result.status}`)
}

/** @param target - the copy that receives the dependencies. @param settings - the command-line options. */
function provideDependencies(target, settings) {
  if (settings.install) {
    const npmCli = process.env.npm_execpath
    console.log('pack: installing runtime dependencies')
    if (npmCli !== undefined && npmCli !== '') {
      run(process.execPath, [npmCli, 'install', ...INSTALL_ARGUMENTS], target)
    } else {
      // Without npm's own entry point, a command named npm must be reachable; Windows keeps it in npm.cmd.
      run('npm', ['install', ...INSTALL_ARGUMENTS], target, { shell: process.platform === 'win32' })
    }
    return
  }
  const present = join(root, 'node_modules')
  if (!existsSync(present)) {
    fail('--no-install needs a node_modules directory in the package directory; run the script without it to install the dependencies')
  }
  for (const file of filesBelow(present, root)) copy(join(root, file), target, file)
}

const INSTALL_ARGUMENTS = ['--omit=dev', '--no-package-lock', '--no-audit', '--no-fund', '--ignore-scripts']

/**
 * The test files of a copy, named one by one. `node --test` takes its arguments as glob patterns,
 * so a bare `test/` matches the directory itself, which Node 24 then runs as if it were a file and
 * cannot load. Only the `*.test.mjs` files are tests: the tests import the fake host, and the
 * smoke test needs the DSH runtime.
 * @param target - the copy whose tests run.
 * @returns the test files, as paths relative to the copy.
 */
function testFiles(target) {
  const files = readdirSync(join(target, 'test')).filter((name) => name.endsWith('.test.mjs')).sort()
  if (files.length === 0) fail('no *.test.mjs file was found in the test directory; the tests would not run')
  return files.map((name) => `test/${name}`)
}

/* A zip writer for the archive: local headers, then the central directory, then its end record. */

/* A zip stores an unsigned 32-bit checksum; zlib.crc32 of some Node versions returns a signed one. */
const crcOf = zlib.crc32 !== undefined
  ? (buffer) => zlib.crc32(buffer) >>> 0
  : (buffer) => {
    let crc = 0xffffffff
    for (const byte of buffer) {
      crc ^= byte
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
    return (crc ^ 0xffffffff) >>> 0
  }

/** @param date - a file's modification time. @returns the MS-DOS time and date fields of a zip entry. */
function dosDateTime(date) {
  return {
    time: ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | (Math.floor(date.getSeconds() / 2) & 0x1f),
    date: (((date.getFullYear() - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f),
  }
}

/**
 * Write a zip archive.
 * @param entries - the files to store: their archive names and contents.
 * @param file - where to write the archive.
 */
function writeZip(entries, file) {
  const local = []
  const central = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const crc = crcOf(entry.data)
    const deflated = zlib.deflateRawSync(entry.data, { level: 9 })
    const stored = deflated.length >= entry.data.length
    const method = stored ? 0 : 8
    const payload = stored ? entry.data : deflated
    const { time, date } = dosDateTime(entry.modified)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(0x0800, 6)
    header.writeUInt16LE(method, 8)
    header.writeUInt16LE(time, 10)
    header.writeUInt16LE(date, 12)
    header.writeUInt32LE(crc, 14)
    header.writeUInt32LE(payload.length, 18)
    header.writeUInt32LE(entry.data.length, 22)
    header.writeUInt16LE(name.length, 26)
    local.push(header, name, payload)

    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50, 0)
    record.writeUInt16LE((3 << 8) | 20, 4)
    record.writeUInt16LE(20, 6)
    record.writeUInt16LE(0x0800, 8)
    record.writeUInt16LE(method, 10)
    record.writeUInt16LE(time, 12)
    record.writeUInt16LE(date, 14)
    record.writeUInt32LE(crc, 16)
    record.writeUInt32LE(payload.length, 20)
    record.writeUInt32LE(entry.data.length, 24)
    record.writeUInt16LE(name.length, 28)
    // Bitwise results are signed in JavaScript; a zip field is unsigned.
    record.writeUInt32LE((0o100644 << 16) >>> 0, 38)
    record.writeUInt32LE(offset, 42)
    central.push(record, name)
    offset += header.length + name.length + payload.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  writeFileSync(file, Buffer.concat([...local, directory, end]))
}

/** Copy, test and archive the shipped files; the staging directory is removed however this ends. */
function main() {
  const settings = options()
  const files = shippedFiles()
  const staging = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-pack-'))
  const target = join(staging, manifest.name)
  try {
    for (const file of files) copy(join(root, file), target, file)
    provideDependencies(target, settings)
    if (settings.test) {
      console.log('pack: running the tests in the temporary copy')
      run(process.execPath, ['--test', ...testFiles(target)], target)
    }
    const packed = filesBelow(target)
      .filter((file) => !DEVELOPMENT_ONLY.has(file.split(sep)[0]))
      .map((file) => ({ name: `${manifest.name}/${file.split(sep).join('/')}`, path: join(target, file) }))
    const entries = packed.map((file) => ({ name: file.name, data: readFileSync(file.path), modified: statSync(file.path).mtime }))
    for (const required of ['package.json', 'cordis.patch.yml', 'index.js']) {
      if (!entries.some((entry) => entry.name === `${manifest.name}/${required}`)) fail(`${required} is missing from the copy; nothing was written`)
    }
    if (entries.some((entry) => entry.name.endsWith('/ssh-hosts.json') || entry.name.endsWith('/known-hosts.json'))) {
      fail('a host table or trust store would be packed; nothing was written')
    }
    mkdirSync(dirname(settings.out), { recursive: true })
    try {
      writeZip(entries, settings.out)
    } catch (error) {
      fail(`cannot write ${settings.out} (${error?.code ?? error?.message ?? 'write error'}); close the program that uses it, or choose another path with --out`)
    }
    const size = statSync(settings.out).size
    const ssh2 = entries.some((entry) => entry.name === `${manifest.name}/node_modules/ssh2/package.json`)
    console.log(`pack: wrote ${settings.out}`)
    console.log(`pack: ${entries.length} files, ${(size / 1024).toFixed(0)} KB, ssh2 ${ssh2 ? 'included' : 'not included'}`)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

try {
  main()
} catch (error) {
  if (!(error instanceof PackError)) throw error
  console.error(`pack: ${error.message}`)
  process.exitCode = 1
}
