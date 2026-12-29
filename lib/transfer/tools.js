/**
 * The model-facing file transfer tool. Its schema is a plain DSH tool definition,
 * so this package still imports nothing from the DSH installation. The tool
 * resolves the host entry and workspace path at execution time and delegates, in
 * the direction asked for, to the wire protocol selected for the host
 * (`fileTransfer`): `lib/scp/transfer.js` or `lib/sftp/transfer.js`.
 * @module dsh-ssh-session/transfer/tools
 */
import { isRecord, loadEntry } from '../hosts.js'
import { downloadSftp, uploadSftp } from '../sftp/transfer.js'
import { downloadScp, uploadScp } from '../scp/transfer.js'
import { parseRemotePath, resolveLocalDownload, resolveLocalUpload } from './path.js'

/** Shared output schema: no file contents, only how many bytes the one transfer moved. */
const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    bytes: { type: 'integer' },
  },
  required: ['bytes'],
}

/**
 * Validate the raw model arguments.
 * @param args - value received by the tool executor.
 * @returns the validated fields.
 * @throws Error naming the first invalid field.
 */
function parseArgs(args) {
  if (!isRecord(args)) throw new Error('invalid arguments: expected an object')
  if (args.direction !== 'upload' && args.direction !== 'download') {
    throw new Error('invalid arguments: direction must be "upload" or "download"')
  }
  for (const field of ['host', 'localPath', 'remotePath']) {
    if (typeof args[field] !== 'string' || args[field].trim() === '') {
      throw new Error(`invalid arguments: ${field} must be a non-empty string`)
    }
  }
  if (args.overwrite !== undefined && typeof args.overwrite !== 'boolean') {
    throw new Error('invalid arguments: overwrite must be a boolean')
  }
  return {
    direction: args.direction,
    host: args.host,
    localPath: args.localPath,
    remotePath: args.remotePath,
    overwrite: args.overwrite === true,
  }
}

/**
 * Give one transfer a deadline that also follows the caller's cancellation.
 * @param signal - caller cancellation, when present.
 * @param timeoutMs - positive total budget.
 * @returns the derived signal and its cleanup.
 */
function transferDeadline(signal, timeoutMs) {
  const controller = new AbortController()
  let timedOut = false
  const onAbort = () => {
    controller.abort(signal.reason)
  }
  if (signal?.aborted) controller.abort(signal.reason)
  else signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error(`File transfer timed out after ${timeoutMs} ms`))
  }, timeoutMs)
  timer.unref?.()
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    },
  }
}

/**
 * Build the file transfer tool.
 * @param options - config, workspace service, optional approval hook and transfer implementation overrides for tests.
 * @param options.config - resolved plugin configuration.
 * @param options.workingDirectory - the workingDirectory service.
 * @param options.approve - approval hook used when the plugin config is `approval: always`.
 * @param options.confirmHostKey - hook that asks the person to confirm a changed host key before a retry.
 * @param options.transfers - per-protocol `{ scp: { upload, download }, sftp: { upload, download } }` overrides.
 * @returns the DSH tool definition.
 */
export function createTransferTool({ config, workingDirectory, approve, confirmHostKey, transfers = {} }) {
  // Read the live setting on every call, so a change applies to the next transfer.
  const timeoutMsOf = () => config.transferTimeoutMs
  const implementations = {
    scp: { upload: uploadScp, download: downloadScp },
    sftp: { upload: uploadSftp, download: downloadSftp },
    ...transfers,
  }

  /**
   * Execute either direction after validation and path checks.
   * @param rawArgs - model arguments; `direction` names the way the file goes.
   * @param exec - DSH tool execution context.
   * @returns the canonical transfer result.
   */
  async function execute(rawArgs, exec) {
    const toolName = 'file_transfer'
    const input = parseArgs(rawArgs)
    const { direction } = input
    const agent = exec.agent
    if (agent === undefined) throw new Error(`${toolName} requires a calling agent`)
    if (typeof workingDirectory?.ensure !== 'function') {
      throw new Error('the session working directory is not available')
    }
    // A session on another execution host never reaches this body: the tool declares no `host`, so
    // the registry refuses a call that targets a host as HOST_UNSUPPORTED before any policy runs.
    const signal = exec.signal
    const root = await workingDirectory.ensure(agent, signal)
    // Validate the host entry before asking for approval or touching the fresh path checks.
    const entry = loadEntry(config.hostsFile, input.host)
    const protocol = entry.fileTransfer === 'sftp' ? 'sftp' : 'scp'
    const implementation = implementations[protocol]
    const remote = parseRemotePath(input.remotePath)
    const local = direction === 'upload'
      ? await resolveLocalUpload(root, input.localPath)
      : await resolveLocalDownload(root, input.localPath)
    if (direction === 'download' && local.exists && !input.overwrite) {
      throw new Error(`local path ${JSON.stringify(input.localPath)} already exists; set overwrite to true to replace it`)
    }
    const reason = direction === 'upload'
      ? `Upload local file ${JSON.stringify(input.localPath)} to host "${input.host}" at ${JSON.stringify(remote.original)} using ${protocol.toUpperCase()}${input.overwrite ? ' (may replace an existing remote file)' : ''}.`
      : `Download ${JSON.stringify(remote.original)} from host "${input.host}" to local file ${JSON.stringify(input.localPath)} using ${protocol.toUpperCase()}${input.overwrite ? ' (may replace an existing local file)' : ''}.`
    await approve?.(agent, reason, signal, toolName)
    const timeoutMs = timeoutMsOf()
    const deadline = transferDeadline(signal, timeoutMs)
    const confirm = confirmHostKey === undefined
      ? undefined
      : (error, connectSignal) => confirmHostKey(agent, input.host, error, connectSignal, toolName)
    try {
      const result = await (direction === 'upload' ? implementation.upload : implementation.download)({
        config,
        entry,
        local,
        remote,
        overwrite: input.overwrite,
        signal: deadline.signal,
        confirmHostKey: confirm,
      })
      return { bytes: result.bytes }
    } catch (error) {
      if (deadline.timedOut()) throw new Error(`File transfer timed out after ${timeoutMs} ms`)
      if (signal?.aborted) throw new Error('File transfer was cancelled')
      throw error
    } finally {
      deadline.cleanup()
    }
  }

  // The description states what the tool does and what sets it apart from a terminal
  // session. A path or overwrite rule is said once, on the parameter it belongs to; a rule
  // the model learns from a refused call, such as a path naming a directory, is not stated.
  return {
    name: 'file_transfer',
    description: 'Upload one file from the session workspace to a configured SSH host, or download one from it, over the protocol configured for that host (SCP or SFTP). Transfers run as the SSH login account, even where a terminal session switches to root. An interrupted upload may leave the remote file partially written.',
    // Declarative: the deadline itself is enforced above, so it holds without the timeout policy too.
    get timeoutMs() { return timeoutMsOf() },
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        direction: { type: 'string', enum: ['upload', 'download'], description: 'upload copies localPath to remotePath; download copies remotePath to localPath.' },
        host: { type: 'string', description: 'Host alias, as listed for the ssh/ types of terminal_open.' },
        localPath: { type: 'string', description: 'Local file inside the session workspace; relative paths resolve from the workspace root.' },
        remotePath: { type: 'string', description: 'Remote file path: absolute (/...), home-relative (~/...), or relative to the login home.' },
        overwrite: { type: 'boolean', description: 'Replace the destination file when it exists. Default false.' },
      },
      required: ['direction', 'host', 'localPath', 'remotePath'],
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute,
  }
}
