/**
 * Path rules for file transfers, shared by the SCP and SFTP implementations.
 *
 * Local paths are confined to the session workspace: the Host process reads and
 * writes them outside the session's sandbox, so this module is the boundary.
 * A remote path is parsed into the POSIX form both protocols use: absolute,
 * home-relative (`~/`) or relative to the login home.
 * @module dsh-ssh-session/transfer/path
 */
import { promises as fs } from 'node:fs'
import { basename, dirname, isAbsolute, posix, relative, resolve, sep } from 'node:path'
import { codeOf } from './local.js'

/** Longer local inputs are refused before touching the filesystem. */
const MAX_LOCAL_PATH_LENGTH = 4096
/** A POSIX path without NUL and with a component limit of NAME_MAX. */
const MAX_REMOTE_PATH_BYTES = 4096
const MAX_REMOTE_NAME_BYTES = 255
/** The refusal of a local path that is the workspace itself or lies outside it. */
const OUTSIDE = 'localPath must stay inside the session workspace'

/**
 * Whether a resolved path is the root or sits below it.
 * @param root - canonical root directory.
 * @param target - resolved target path.
 * @returns whether target is inside root.
 */
function within(root, target) {
  if (target === root) return true
  const rel = relative(root, target)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * Canonicalize the session workspace.
 * @param root - session working directory.
 * @returns the canonical root.
 * @throws Error when the workspace is gone.
 */
async function canonicalRoot(root) {
  try {
    return await fs.realpath(root)
  } catch {
    throw new Error('the session workspace is not available')
  }
}

/** @param input - model-supplied path. @returns whether it can name a local file at all. */
function checkLocalInput(input) {
  if (typeof input !== 'string' || input.trim() === '') throw new Error('localPath must be a non-empty string')
  if (input.length > MAX_LOCAL_PATH_LENGTH) throw new Error('localPath is too long')
  if (input.includes('\0')) throw new Error('localPath must not contain NUL')
}

/**
 * Check the local path the model gave and resolve it against the workspace.
 * @param root - session working directory.
 * @param input - model-supplied local path.
 * @returns the canonical root and the resolved target, which is inside it.
 * @throws Error when the path is malformed, the workspace is gone, or the path
 *   is the workspace itself or lies outside it.
 */
async function localTarget(root, input) {
  checkLocalInput(input)
  const rootPath = await canonicalRoot(root)
  const target = resolve(rootPath, input)
  if (target === rootPath || !within(rootPath, target)) throw new Error(OUTSIDE)
  return { rootPath, target }
}

/**
 * Resolve an upload source inside the session workspace.
 * @param root - session working directory.
 * @param input - model-supplied local path.
 * @returns the canonical source file, its size and its permission bits.
 * @throws Error when the path is outside the workspace, absent or not a regular file.
 */
export async function resolveLocalUpload(root, input) {
  const { rootPath, target } = await localTarget(root, input)
  let real
  try {
    real = await fs.realpath(target)
  } catch (error) {
    if (codeOf(error) === 'ENOENT') throw new Error(`local file ${JSON.stringify(input)} does not exist`)
    throw new Error(`cannot access local file ${JSON.stringify(input)} (${codeOf(error)})`)
  }
  // A symlink inside the workspace that points outside is not a file of this session.
  if (real === rootPath || !within(rootPath, real)) throw new Error('localPath must resolve inside the session workspace')
  let stats
  try {
    stats = await fs.stat(real)
  } catch (error) {
    throw new Error(`cannot access local file ${JSON.stringify(input)} (${codeOf(error)})`)
  }
  if (!stats.isFile()) throw new Error('localPath must name a regular file')
  return { given: input, path: real, size: stats.size, mode: stats.mode & 0o7777 }
}

/**
 * Resolve a download destination inside the session workspace. Parent links are
 * canonicalized; a target that is itself a link is refused so a symlink cannot
 * redirect the write outside the workspace.
 * @param root - session working directory.
 * @param input - model-supplied local path.
 * @returns the canonical destination, its parent and whether a regular file is already there.
 * @throws Error when the path is outside the workspace, the parent is missing or the target is not writable as a file.
 */
export async function resolveLocalDownload(root, input) {
  const { rootPath, target } = await localTarget(root, input)
  const dirnamePath = dirname(target)
  let realParent
  try {
    realParent = await fs.realpath(dirnamePath)
  } catch (error) {
    if (codeOf(error) === 'ENOENT') throw new Error('the parent directory of localPath does not exist')
    throw new Error(`cannot access the parent directory of localPath (${codeOf(error)})`)
  }
  if (!within(rootPath, realParent)) throw new Error(OUTSIDE)
  let parentStats
  try {
    parentStats = await fs.stat(realParent)
  } catch (error) {
    throw new Error(`cannot access the parent directory of localPath (${codeOf(error)})`)
  }
  if (!parentStats.isDirectory()) throw new Error('the parent of localPath is not a directory')
  const base = basename(target)
  if (base === '' || base === '.' || base === '..') throw new Error('localPath must name a file')
  const destination = resolve(realParent, base)
  if (destination === rootPath || !within(rootPath, destination)) throw new Error(OUTSIDE)
  let exists = false
  try {
    const stats = await fs.lstat(destination)
    if (stats.isSymbolicLink()) throw new Error('localPath must not be a symbolic link')
    if (!stats.isFile()) throw new Error('localPath must name a regular file')
    exists = true
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  return { given: input, path: destination, parent: realParent, exists }
}

/**
 * Parse a remote path for a single-file transfer.
 * @param input - model-supplied remote path.
 * @returns the kind, normalized POSIX path, parent and base name.
 * @throws Error when the path is empty, line-breaking, a directory form or has an unsupported tilde form.
 */
export function parseRemotePath(input) {
  if (typeof input !== 'string' || input.length === 0) throw new Error('remotePath must be a non-empty string')
  if (Buffer.byteLength(input, 'utf8') > MAX_REMOTE_PATH_BYTES) throw new Error('remotePath is too long')
  if (/[\0\r\n]/.test(input)) throw new Error('remotePath must not contain NUL, CR or LF')
  if (input.endsWith('/')) throw new Error('remotePath must name a file, not a directory')
  if (input.endsWith('/.') || input.endsWith('/..')) throw new Error('remotePath must name a file, not a directory')
  let kind
  let rest
  if (input.startsWith('~/')) {
    kind = 'home'
    rest = input.slice(2)
  } else if (input.startsWith('~')) {
    throw new Error('remotePath may use "~/" for the login home; other uses of "~" are not supported')
  } else if (input.startsWith('/')) {
    kind = 'absolute'
    rest = input
  } else {
    kind = 'relative'
    rest = input
  }
  const normalized = posix.normalize(rest)
  if (normalized === '' || normalized === '.' || normalized === '..' || normalized.endsWith('/')) {
    throw new Error('remotePath must name a file, not a directory')
  }
  if (kind === 'absolute' && !normalized.startsWith('/')) {
    throw new Error('remotePath is not a valid absolute path')
  }
  if (kind === 'home' && normalized.startsWith('/')) {
    throw new Error('remotePath is not a valid home-relative path')
  }
  const name = posix.basename(normalized)
  const parent = posix.dirname(normalized)
  if (name === '' || name === '.' || name === '..') throw new Error('remotePath must name a file')
  if (Buffer.byteLength(name, 'utf8') > MAX_REMOTE_NAME_BYTES) {
    throw new Error(`the remote file name must be at most ${MAX_REMOTE_NAME_BYTES} bytes`)
  }
  return { original: input, kind, normalized, parent, name }
}
