/**
 * Single-file SCP transfers over SSH exec channels.
 *
 * No SFTP subsystem is used: the Host runs the remote `scp -f` / `scp -t -d`
 * command (`command.js`) and speaks the classic SCP protocol itself
 * (`protocol.js`). Local paths have already been confined to the session
 * workspace by `transfer/path.js`, and the local file is read and written
 * through `transfer/local.js`.
 * @module dsh-ssh-session/scp/transfer
 */
import { scpSinkCommand, scpSourceCommand } from './command.js'
import { ScpChannel, ScpProtocolError, ScpRemoteError } from './protocol.js'
import { abortError, raceAbort } from '../transfer/abort.js'
import { withTransferClient } from '../transfer/client.js'
import { openLocalSource, withDownloadTarget, writeAll } from '../transfer/local.js'
import { sanitizeRemoteText } from '../transfer/text.js'

/** The stderr tail kept for an error explanation. */
const STDERR_TAIL = 8_192

/**
 * Open one remote `scp` exec channel.
 * @param client - connected SSH client.
 * @param command - fixed remote command with quoted path arguments.
 * @param signal - cancellation.
 * @returns the channel, its protocol wrapper, stderr tail and close promise.
 */
async function openSession(client, command, signal) {
  if (signal?.aborted) throw abortError(signal)
  const stream = await new Promise((resolve, reject) => {
    let settled = false
    const removeAbort = () => { signal?.removeEventListener('abort', onAbort) }
    const onAbort = () => {
      if (settled) return
      settled = true
      removeAbort()
      reject(abortError(signal))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      client.exec(command, (error, channel) => {
        if (settled) {
          try { channel?.destroy() } catch { /* The request is already gone. */ }
          return
        }
        settled = true
        removeAbort()
        if (error) {
          reject(new Error(`cannot start the remote scp command (${sanitizeRemoteText(error?.message ?? error)})`))
          return
        }
        if (signal?.aborted) {
          try { channel.destroy() } catch { /* The request is already gone. */ }
          reject(abortError(signal))
          return
        }
        resolve(channel)
      })
    } catch (error) {
      if (settled) return
      settled = true
      removeAbort()
      reject(new Error(`cannot start the remote scp command (${sanitizeRemoteText(error?.message ?? error)})`))
    }
  })
  let stderr = ''
  stream.stderr?.on('data', (chunk) => {
    stderr = (stderr + chunk.toString('utf8')).slice(-STDERR_TAIL)
  })
  stream.stderr?.on('error', () => { /* Only a diagnostic channel; its loss is reported by the channel status. */ })
  const closed = new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    // ssh2 reports the remote status with "exit"; "close" is the fallback when a
    // server does not send an exit status.
    stream.once('exit', (code, exitSignal) => finish({ code, signal: exitSignal, error: false }))
    stream.once('close', (code, exitSignal) => finish({ code, signal: exitSignal, error: false }))
    stream.once('error', (error) => finish({ code: undefined, signal: undefined, error: true, message: sanitizeRemoteText(error?.message ?? error) }))
  })
  return { stream, channel: new ScpChannel(stream), closed, stderr: () => stderr }
}

/** @param exit - the channel close value. @param stderr - captured diagnostic text. @returns a safe error. */
function exitError(exit, stderr) {
  const code = Number.isInteger(exit.code) ? exit.code : undefined
  const detail = sanitizeRemoteText(stderr)
  return new Error(`remote scp failed${code === undefined ? '' : ` (exit ${code})`}${detail === '' ? '' : `: ${detail}`}`)
}

/** @param error - a protocol or stream error. @param session - the open session. @returns a safe error. */
function describeChannelError(error, session) {
  if (error instanceof ScpRemoteError) return new Error(error.message)
  const stderr = sanitizeRemoteText(session.stderr())
  if (error instanceof ScpProtocolError) {
    return new Error(stderr === '' ? error.message : `remote scp failed: ${stderr}`)
  }
  if (stderr !== '') return new Error(`remote scp failed: ${stderr}`)
  return error instanceof Error ? error : new Error(String(error))
}

/**
 * Run one protocol action on a channel, then require a clean remote exit.
 * @param client - connected SSH client.
 * @param command - fixed remote command.
 * @param signal - cancellation.
 * @param action - receives the ScpChannel.
 * @returns the action's result.
 */
async function withChannel(client, command, signal, action) {
  const session = await openSession(client, command, signal)
  let value
  try {
    value = await action(session.channel, signal, session)
  } catch (error) {
    try { session.stream.destroy() } catch { /* The channel is already gone. */ }
    if (signal?.aborted) throw abortError(signal)
    throw describeChannelError(error, session)
  }
  try {
    // The protocol is complete; release the readable side so the channel can finish.
    session.stream.resume?.()
    session.stream.end()
  } catch {
    // A channel that already ended is checked through the exit status below.
  }
  let exit
  try {
    exit = await raceAbort(session.closed, signal)
  } catch (error) {
    try { session.stream.destroy() } catch { /* Already gone. */ }
    if (signal?.aborted) throw abortError(signal)
    throw error
  }
  if (signal?.aborted) {
    try { session.stream.destroy() } catch { /* Already gone. */ }
    throw abortError(signal)
  }
  if (exit.error) throw new Error(`the remote scp channel failed (${exit.message ?? 'channel error'})`)
  if (Number.isInteger(exit.code) && exit.code !== 0) throw exitError(exit, session.stderr())
  return value
}

/**
 * Whether a remote scp message means that the named file does not exist.
 * Other failures (permission, unsupported directory) are deliberately not matched.
 * @param message - sanitized remote message.
 * @returns whether the message is a missing-file explanation.
 */
export function looksLikeMissingRemoteFile(message) {
  return /no such file or directory|no such file|does not exist|没有那个文件|不存在/i.test(message)
}

/**
 * Ask the remote `scp -f` whether a regular file exists. Only the protocol
 * header is read, so no file data crosses the connection.
 * @param client - connected SSH client.
 * @param remote - parsed remote path.
 * @param signal - cancellation.
 * @returns whether the target exists as a regular file; false only for a missing-file error.
 */
async function probeRemoteFile(client, remote, signal) {
  const session = await openSession(client, scpSourceCommand(remote), signal)
  try {
    // The source side of scp waits for the sink's initial go-ahead before its first record.
    await session.channel.ack(signal)
    await session.channel.readRecord(signal)
    return true
  } catch (error) {
    if (signal?.aborted) throw abortError(signal)
    if (error instanceof ScpRemoteError) {
      if (looksLikeMissingRemoteFile(error.message)) return false
      throw new Error(`cannot check the remote file: ${error.message}`)
    }
    if (error instanceof ScpProtocolError) {
      const stderr = sanitizeRemoteText(session.stderr())
      if (looksLikeMissingRemoteFile(stderr)) return false
      throw new Error(`cannot check the remote file: ${stderr === '' ? error.message : stderr}`)
    }
    if (error instanceof Error && error.message.startsWith('cannot start the remote scp command')) throw error
    if (session.stderr() !== '') throw new Error(`cannot check the remote file: ${sanitizeRemoteText(session.stderr())}`)
    throw error
  } finally {
    try { session.stream.destroy() } catch { /* The probe channel is intentionally closed. */ }
  }
}

/**
 * Upload one regular local file to a remote path over SCP.
 * @param options - resolved host entry, local metadata, parsed remote path, overwrite, cancellation and host-key confirmation.
 * @returns the transferred byte count and whether an existing target was replaced.
 */
export async function uploadScp({ config, entry, local, remote, overwrite = false, signal, confirmHostKey }) {
  return await withTransferClient(config, entry, signal, async (client) => {
    let existed
    if (overwrite) {
      // Overwrite is allowed without read permission on the old target; a probe that fails for another
      // reason must not prevent the upload, it only leaves the reported "overwritten" flag uncertain.
      try {
        existed = await probeRemoteFile(client, remote, signal)
      } catch (error) {
        if (signal?.aborted) throw error
        existed = undefined
      }
    } else {
      existed = await probeRemoteFile(client, remote, signal)
      if (existed) {
        throw new Error(`remote path ${JSON.stringify(remote.original)} already exists; set overwrite to true to replace it`)
      }
    }
    const bytes = await withChannel(client, scpSinkCommand(remote), signal, async (channel, active) => {
      // The sink announces readiness only after its destination directory checks out.
      await channel.readStatus(active)
      const source = await openLocalSource(local)
      try {
        await channel.sendFileRecord({ mode: source.mode, size: source.size, filename: remote.name }, active)
        await channel.readStatus(active)
        const sent = await source.pump((piece) => channel.write(piece, active))
        // The source side ends the data with NUL and waits for the sink's final acknowledgement.
        await channel.ack(active)
        await channel.readStatus(active)
        return sent
      } finally {
        await source.close()
      }
    })
    return { bytes, overwritten: existed === true }
  }, { confirmHostKey })
}

/**
 * Download one remote regular file to a path inside the session workspace.
 * @param options - resolved host entry, parsed remote source, local destination, overwrite, cancellation and host-key confirmation.
 * @returns the transferred byte count and whether an existing target was replaced.
 */
export async function downloadScp({ config, entry, local, remote, overwrite = false, signal, confirmHostKey }) {
  return await withDownloadTarget(local, { overwrite, tag: 'scp', signal }, async (open) => {
    let mode
    const bytes = await withTransferClient(config, entry, signal, (client) =>
      withChannel(client, scpSourceCommand(remote), signal, async (channel, active) => {
        // The source side of scp waits for the sink's initial go-ahead before its first record.
        await channel.ack(active)
        const record = await channel.readRecord(active)
        mode = record.mode & 0o777
        const handle = await open()
        let written = 0
        try {
          await channel.ack(active)
          await channel.readData(record.size, async (piece) => {
            await writeAll(handle, piece)
            written += piece.length
          }, active)
          // The source sends its trailing status byte after the data; acknowledge it.
          await channel.readStatus(active)
          await channel.ack(active)
          if (written !== record.size) throw new Error('the download ended before the declared size was received')
        } finally {
          await handle.close().catch(() => {})
        }
        return written
      }), { confirmHostKey })
    return { bytes, mode }
  })
}
