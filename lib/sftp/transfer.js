/**
 * Single-file SFTP uploads and downloads over the SSH SFTP subsystem.
 *
 * Local paths have already been confined to the session workspace by
 * `transfer/path.js`, and the local file is read and written through
 * `transfer/local.js`. Remote paths use the same parsed form as SCP, with
 * home-relative and relative paths resolved through the SFTP server's own
 * realpath of the login directory.
 * @module dsh-ssh-session/sftp/transfer
 */
import { posix } from 'node:path'
import { abortError, raceAbort } from '../transfer/abort.js'
import { withTransferClient } from '../transfer/client.js'
import { openLocalSource, withDownloadTarget, writeAll } from '../transfer/local.js'
import { sanitizeRemoteText } from '../transfer/text.js'

/** Size of one SFTP read. */
const CHUNK = 64 * 1024
/** SFTP status codes used to classify remote failures. */
const SFTP_EOF = 1
const SFTP_NO_SUCH_FILE = 2
const SFTP_PERMISSION_DENIED = 3
const SFTP_FAILURE = 4
const SFTP_BAD_MESSAGE = 5
const SFTP_NO_CONNECTION = 6
const SFTP_CONNECTION_LOST = 7
const SFTP_OP_UNSUPPORTED = 8
const STATUS_TEXT = new Map([
  [SFTP_EOF, 'End of file'],
  [SFTP_NO_SUCH_FILE, 'No such file or directory'],
  [SFTP_PERMISSION_DENIED, 'Permission denied'],
  [SFTP_FAILURE, 'Failure'],
  [SFTP_BAD_MESSAGE, 'Bad message'],
  [SFTP_NO_CONNECTION, 'No connection'],
  [SFTP_CONNECTION_LOST, 'Connection lost'],
  [SFTP_OP_UNSUPPORTED, 'Operation unsupported'],
])

/** @param error - a remote SFTP status error. @returns a safe, printable explanation. */
function remoteMessage(error) {
  const message = sanitizeRemoteText(error?.message ?? '')
  if (message !== '') return message
  if (Number.isInteger(error?.code) && STATUS_TEXT.has(error.code)) return STATUS_TEXT.get(error.code)
  return 'SFTP error'
}

/**
 * Wrap a remote SFTP status as a transfer error.
 * @param error - the SFTP error.
 * @param action - what the client was doing.
 * @returns the error to throw.
 */
function remoteFailure(error, action) {
  return new Error(`remote sftp ${action} failed: ${remoteMessage(error)}`)
}

/**
 * Whether a remote SFTP error says that the path does not exist.
 * @param error - the SFTP error.
 * @returns whether it is a missing-path error.
 */
function isMissingRemote(error) {
  return error?.code === SFTP_NO_SUCH_FILE || /no such file|not found|does not exist|没有那个文件|不存在/i.test(remoteMessage(error))
}

/**
 * Run one callback-style SFTP operation with cancellation.
 * @param sftp - connected SFTP client.
 * @param method - method name on the SFTP client.
 * @param signal - transfer cancellation.
 * @param args - method arguments without the callback.
 * @returns the callback's value.
 */
function sftpCall(sftp, method, signal, ...args) {
  const operation = new Promise((resolve, reject) => {
    try {
      sftp[method](...args, (error, value) => {
        if (error) reject(error)
        else resolve(value)
      })
    } catch (error) {
      reject(error)
    }
  })
  return raceAbort(operation, signal)
}

/**
 * Open the SFTP subsystem on a connected SSH client.
 * @param client - connected SSH client.
 * @param signal - transfer cancellation.
 * @returns the SFTP client.
 */
async function openSftp(client, signal) {
  if (signal?.aborted) throw abortError(signal)
  const operation = new Promise((resolve, reject) => {
    try {
      client.sftp((error, sftp) => {
        if (error) reject(new Error(`cannot start the remote SFTP subsystem (${sanitizeRemoteText(error?.message ?? error)})`))
        else resolve(sftp)
      })
    } catch (error) {
      reject(new Error(`cannot start the remote SFTP subsystem (${sanitizeRemoteText(error?.message ?? error)})`))
    }
  })
  const sftp = await raceAbort(operation, signal)
  // Errors also reach the pending request callbacks; this listener keeps a late one from escaping.
  sftp.on('error', () => {})
  return sftp
}

/**
 * Turn a parsed remote path into the absolute path sent to the SFTP server.
 * @param sftp - connected SFTP client.
 * @param remote - parsed remote path.
 * @param signal - transfer cancellation.
 * @returns the absolute remote path.
 */
async function remoteSftpPath(sftp, remote, signal) {
  if (remote.kind === 'absolute') return remote.normalized
  let home
  try {
    home = await sftpCall(sftp, 'realpath', signal, '.')
  } catch (error) {
    throw remoteFailure(error, 'realpath')
  }
  if (typeof home !== 'string' || home === '') throw new Error('the remote SFTP server returned no home directory')
  return posix.join(home, remote.normalized)
}

/**
 * Ask the remote SFTP server for a path's attributes.
 * @param sftp - connected SFTP client.
 * @param path - absolute remote path.
 * @param signal - transfer cancellation.
 * @returns the attributes, or undefined when the path does not exist.
 */
async function statRemote(sftp, path, signal) {
  try {
    return await sftpCall(sftp, 'stat', signal, path)
  } catch (error) {
    if (isMissingRemote(error)) return undefined
    throw remoteFailure(error, 'stat')
  }
}

/** @param stats - SFTP attributes. @returns whether they describe a regular file. */
function isFile(stats) {
  if (typeof stats?.isFile === 'function') return stats.isFile()
  return (Number(stats?.mode) & 0o170000) === 0o100000
}

/**
 * Write one buffer at a remote offset.
 * @param sftp - connected SFTP client.
 * @param handle - open remote file handle.
 * @param buffer - data to write.
 * @param length - bytes of the buffer to write.
 * @param position - remote offset.
 * @param signal - transfer cancellation.
 */
async function writeRemote(sftp, handle, buffer, length, position, signal) {
  const operation = new Promise((resolve, reject) => {
    try {
      sftp.write(handle, buffer, 0, length, position, (error) => {
        if (error) reject(error)
        else resolve()
      })
    } catch (error) {
      reject(error)
    }
  })
  await raceAbort(operation, signal)
}

/**
 * Read bytes at a remote offset.
 * @param sftp - connected SFTP client.
 * @param handle - open remote file handle.
 * @param buffer - destination buffer.
 * @param length - maximum bytes to read.
 * @param position - remote offset.
 * @param signal - transfer cancellation.
 * @returns the bytes read and the buffer holding them.
 */
async function readRemote(sftp, handle, buffer, length, position, signal) {
  const operation = new Promise((resolve, reject) => {
    try {
      sftp.read(handle, buffer, 0, length, position, (error, bytesRead, data) => {
        if (error) reject(error)
        else resolve({ bytesRead: bytesRead ?? 0, data })
      })
    } catch (error) {
      reject(error)
    }
  })
  return await raceAbort(operation, signal)
}

/**
 * Close one remote handle, reporting a failure unless the transfer was aborted.
 * @param sftp - connected SFTP client.
 * @param handle - remote file handle.
 * @param signal - transfer cancellation.
 */
async function closeRemote(sftp, handle, signal) {
  try {
    await sftpCall(sftp, 'close', signal, handle)
  } catch (error) {
    if (signal?.aborted) throw abortError(signal)
    throw remoteFailure(error, 'close')
  }
}

/**
 * Upload one regular local file to a remote path over SFTP.
 * @param options - resolved host entry, local metadata, parsed remote path, overwrite, cancellation and host-key confirmation.
 * @returns the transferred byte count and whether an existing target was replaced.
 */
export async function uploadSftp({ config, entry, local, remote, overwrite = false, signal, confirmHostKey }) {
  return await withTransferClient(config, entry, signal, async (client) => {
    const sftp = await openSftp(client, signal)
    const remotePath = await remoteSftpPath(sftp, remote, signal)
    const existing = await statRemote(sftp, remotePath, signal)
    if (existing !== undefined && !isFile(existing)) {
      throw new Error(`remote path ${JSON.stringify(remote.original)} is not a regular file`)
    }
    if (existing !== undefined && !overwrite) {
      throw new Error(`remote path ${JSON.stringify(remote.original)} already exists; set overwrite to true to replace it`)
    }
    const source = await openLocalSource(local)
    let remoteHandle
    try {
      try {
        remoteHandle = await sftpCall(sftp, 'open', signal, remotePath, overwrite ? 'w' : 'wx', { mode: source.mode })
      } catch (error) {
        if (!overwrite) {
          const now = await statRemote(sftp, remotePath, signal).catch(() => undefined)
          if (now !== undefined) {
            throw new Error(`remote path ${JSON.stringify(remote.original)} already exists; set overwrite to true to replace it`)
          }
        }
        throw remoteFailure(error, 'open')
      }
      const bytes = await source.pump(async (piece, position) => {
        try {
          await writeRemote(sftp, remoteHandle, piece, piece.length, position, signal)
        } catch (error) {
          if (signal?.aborted) throw abortError(signal)
          throw remoteFailure(error, 'write')
        }
      })
      const closing = remoteHandle
      remoteHandle = undefined
      await closeRemote(sftp, closing, signal)
      return { bytes, overwritten: existing !== undefined }
    } finally {
      if (remoteHandle !== undefined) await closeRemote(sftp, remoteHandle, signal).catch(() => {})
      await source.close()
    }
  }, { confirmHostKey })
}

/**
 * Download one remote regular file to a path inside the session workspace over SFTP.
 * @param options - resolved host entry, parsed remote source, local destination, overwrite, cancellation and host-key confirmation.
 * @returns the transferred byte count and whether an existing target was replaced.
 */
export async function downloadSftp({ config, entry, local, remote, overwrite = false, signal, confirmHostKey }) {
  return await withDownloadTarget(local, { overwrite, tag: 'sftp', signal }, async (open) =>
    withTransferClient(config, entry, signal, async (client) => {
      const sftp = await openSftp(client, signal)
      const remotePath = await remoteSftpPath(sftp, remote, signal)
      const stats = await statRemote(sftp, remotePath, signal)
      if (stats === undefined) throw new Error(`remote path ${JSON.stringify(remote.original)} does not exist (No such file or directory)`)
      if (!isFile(stats)) throw new Error(`remote path ${JSON.stringify(remote.original)} is not a regular file`)
      const size = Number(stats.size)
      if (!Number.isSafeInteger(size) || size < 0) throw new Error('the remote file has an invalid size')
      const handle = await open()
      let remoteHandle
      let written = 0
      try {
        try {
          remoteHandle = await sftpCall(sftp, 'open', signal, remotePath, 'r')
        } catch (error) {
          if (signal?.aborted) throw abortError(signal)
          throw remoteFailure(error, 'open')
        }
        const buffer = Buffer.allocUnsafe(CHUNK)
        while (written < size) {
          const want = Math.min(buffer.length, size - written)
          let chunk
          try {
            chunk = await readRemote(sftp, remoteHandle, buffer, want, written, signal)
          } catch (error) {
            if (signal?.aborted) throw abortError(signal)
            throw remoteFailure(error, 'read')
          }
          if (chunk.bytesRead === 0) throw new Error('the download ended before the declared size was received')
          if (chunk.bytesRead > want) throw new Error('remote sftp read returned too much data')
          const piece = chunk.data !== undefined && chunk.data.length === chunk.bytesRead
            ? chunk.data
            : buffer.subarray(0, chunk.bytesRead)
          await writeAll(handle, piece)
          written += chunk.bytesRead
        }
        const closing = remoteHandle
        remoteHandle = undefined
        await closeRemote(sftp, closing, signal)
      } finally {
        if (remoteHandle !== undefined) await closeRemote(sftp, remoteHandle, signal).catch(() => {})
        await handle.close().catch(() => {})
      }
      return { bytes: written, mode: typeof stats.mode === 'number' ? stats.mode & 0o777 : undefined }
    }), { confirmHostKey })
}
