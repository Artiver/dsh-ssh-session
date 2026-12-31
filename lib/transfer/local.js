/**
 * The local file side of a transfer, shared by the SCP and SFTP implementations:
 * the wording of a local filesystem failure, the source an upload reads, the
 * destination a download writes, and the permission bits of a downloaded file.
 * @module dsh-ssh-session/transfer/local
 */
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { abortError } from './abort.js'

/** Size of one local read. */
const CHUNK = 64 * 1024

/**
 * The short code a local filesystem failure is reported by. Node reports
 * `rm` on a directory without `recursive` as `ERR_FS_EISDIR`: the refusal
 * a rename over that directory reports as `EISDIR` on other systems, so it
 * is reported that way as well.
 * @param error - a local filesystem error. @returns the short code in it.
 */
export function codeOf(error) {
  if (error?.code === 'ERR_FS_EISDIR') return 'EISDIR'
  return typeof error?.code === 'string' ? error.code : 'error'
}

/** @param error - a local filesystem error. @returns a safe local-write error. */
export function localWriteError(error) {
  return new Error(`cannot write the local file (${codeOf(error)})`)
}

/** @param error - a local filesystem error. @returns a safe local-read error. */
function localReadError(error) {
  return new Error(`cannot read the local file (${codeOf(error)})`)
}

/**
 * Write a buffer to a FileHandle, respecting short writes.
 * @param handle - open local file.
 * @param buffer - bytes to write.
 */
export async function writeAll(handle, buffer) {
  let offset = 0
  while (offset < buffer.length) {
    let result
    try {
      result = await handle.write(buffer, offset, buffer.length - offset)
    } catch (error) {
      throw localWriteError(error)
    }
    if (result.bytesWritten === 0) throw new Error('cannot write the local file (no bytes written)')
    offset += result.bytesWritten
  }
}

/**
 * Replace a local file with a finished temporary file.
 * @param temporary - completed temporary file in the same directory.
 * @param target - final path inside the workspace.
 * @throws Error when the file cannot be replaced.
 */
export async function replaceLocalFile(temporary, target) {
  try {
    await fs.rename(temporary, target)
  } catch (error) {
    // Windows cannot always replace an existing file with rename; remove the old target first.
    if (process.platform === 'win32' && ['EEXIST', 'EPERM', 'ENOTEMPTY', 'EACCES'].includes(error?.code)) {
      try {
        await fs.rm(target, { force: true })
        await fs.rename(temporary, target)
        return
      } catch (second) {
        throw new Error(`cannot replace the local file (${codeOf(second)})`)
      }
    }
    throw new Error(`cannot replace the local file (${codeOf(error)})`)
  }
}

/**
 * Apply the remote permission bits to a local downloaded file, best effort.
 * @param file - local file.
 * @param mode - the mode from the transfer metadata.
 */
async function applyLocalMode(file, mode) {
  try {
    await fs.chmod(file, (mode & 0o777) & ~process.umask())
  } catch {
    // Permission bits are advisory on filesystems that do not support them, such as Windows.
  }
}

/**
 * Open the local source of an upload and check that it is still the regular
 * file the path rules resolved. The caller closes it however the upload ends.
 * @param local - resolved local source.
 * @returns the permission bits and size to announce to the remote side, and
 *   `pump` and `close`.
 * @throws Error when the file cannot be read, or is no longer that regular file.
 */
export async function openLocalSource(local) {
  let handle
  try {
    handle = await fs.open(local.path, 'r')
  } catch (error) {
    throw localReadError(error)
  }
  const close = () => handle.close().catch(() => {})
  try {
    let stats
    try {
      stats = await handle.stat()
    } catch (error) {
      throw localReadError(error)
    }
    if (!stats.isFile()) throw new Error('localPath must name a regular file')
    if (stats.size !== local.size) throw new Error('the local file changed before the upload started')
    const buffer = Buffer.allocUnsafe(Math.min(CHUNK, Math.max(1, stats.size)))
    return {
      mode: stats.mode & 0o7777,
      size: stats.size,
      /**
       * Read the file in chunks and hand each one to `send` with its offset.
       * A file that ends, or changes, while it is read is refused.
       * @param send - receives the chunk and the offset it was read at.
       * @returns the number of bytes sent.
       */
      pump: async (send) => {
        let sent = 0
        while (sent < stats.size) {
          let result
          try {
            result = await handle.read(buffer, 0, Math.min(buffer.length, stats.size - sent), sent)
          } catch (error) {
            throw localReadError(error)
          }
          if (result.bytesRead === 0) throw new Error('the local file changed during the upload')
          await send(buffer.subarray(0, result.bytesRead), sent)
          sent += result.bytesRead
        }
        if (sent !== stats.size) throw new Error('the local file changed during the upload')
        return sent
      },
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}

/**
 * Receive a download into its local destination and report the transfer.
 *
 * A destination that is not there yet is written at its own path. One that
 * `overwrite` replaces is written to a temporary file beside it, which takes
 * the target's place only once `receive` has finished, so an interrupted
 * download leaves the existing file as it was. A download that fails, or is
 * cancelled, leaves no new file behind.
 * @param local - resolved local destination.
 * @param options - `overwrite`; the `tag` that names the protocol in a temporary
 *   file's name; and `signal`, the transfer's cancellation.
 * @param receive - the download. It calls the `open` it is given once the remote
 *   side is known to be readable, writes to the handle, closes it, and returns
 *   the byte count and the remote permission bits to apply, if there are any.
 * @returns the byte count and whether an existing file was replaced.
 * @throws Error when the destination cannot be written or replaced, or when the download fails.
 */
export async function withDownloadTarget(local, { overwrite = false, tag, signal }, receive) {
  let temporary
  let createdTarget = false
  /** @returns the handle to write the download to. */
  const open = async () => {
    if (overwrite) {
      temporary = join(local.parent, `.dsh-${tag}-${randomBytes(8).toString('hex')}.part`)
      try {
        return await fs.open(temporary, 'wx', 0o600)
      } catch (error) {
        temporary = undefined
        throw localWriteError(error)
      }
    }
    let handle
    try {
      handle = await fs.open(local.path, 'wx', 0o600)
    } catch (error) {
      if (error?.code === 'EEXIST') {
        throw new Error(`local file ${JSON.stringify(local.given)} already exists; set overwrite to true to replace it`)
      }
      throw localWriteError(error)
    }
    createdTarget = true
    return handle
  }
  try {
    const { bytes, mode } = await receive(open)
    if (mode !== undefined) await applyLocalMode(temporary ?? local.path, mode)
    if (temporary !== undefined) {
      await replaceLocalFile(temporary, local.path)
      temporary = undefined
    }
    return { bytes, overwritten: Boolean(overwrite && local.exists) }
  } catch (error) {
    if (temporary !== undefined) await fs.rm(temporary, { force: true }).catch(() => {})
    if (createdTarget) await fs.rm(local.path, { force: true }).catch(() => {})
    if (signal?.aborted) throw abortError(signal)
    throw error
  }
}
