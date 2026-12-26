/**
 * Model-facing file transfer tools. Tool schemas are plain DSH tool definitions,
 * so this package still imports nothing from the DSH installation. The tools
 * resolve the host entry and workspace path at execution time and delegate the
 * wire protocol selected for the host (`fileTransfer`) to `lib/scp/transfer.js`
 * or `lib/sftp/transfer.js`.
 * @module dsh-ssh-session/transfer/tools
 */
import { isRecord, loadEntry } from '../hosts.js'
import { downloadSftp, uploadSftp } from '../sftp/transfer.js'
import { downloadScp, uploadScp } from '../scp/transfer.js'
import { parseRemotePath, resolveLocalDownload, resolveLocalUpload } from './path.js'

/** The tools this module registers. */
export const TRANSFER_TOOL_NAMES = ['file_upload', 'file_download']

/** Shared output schema: no file contents, only the result of the one transfer. */
const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    host: { type: 'string' },
    direction: { type: 'string', enum: ['upload', 'download'] },
    localPath: { type: 'string' },
    remotePath: { type: 'string' },
    bytes: { type: 'integer' },
    overwritten: { type: 'boolean' },
  },
  required: ['host', 'direction', 'localPath', 'remotePath', 'bytes', 'overwritten'],
}

/**
 * Validate the raw model arguments for either tool.
 * @param args - value received by the tool executor.
 * @returns the validated fields.
 * @throws Error naming the first invalid field.
 */
function parseArgs(args) {
  if (!isRecord(args)) throw new Error('invalid arguments: expected an object')
  for (const field of ['host', 'localPath', 'remotePath']) {
    if (typeof args[field] !== 'string' || args[field].trim() === '') {
      throw new Error(`invalid arguments: ${field} must be a non-empty string`)
    }
  }
  if (args.overwrite !== undefined && typeof args.overwrite !== 'boolean') {
    throw new Error('invalid arguments: overwrite must be a boolean')
  }
  return {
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
 * Build the two transfer tools.
 * @param options - config, workspace service, optional approval hook and transfer implementation overrides for tests.
 * @param options.config - resolved plugin configuration.
 * @param options.workingDirectory - the workingDirectory service.
 * @param options.approve - approval hook used when the plugin config is `approval: always`.
 * @param options.transfers - per-protocol `{ scp: { upload, download }, sftp: { upload, download } }` overrides.
 * @returns two DSH tool definitions.
 */
export function createTransferTools({ config, workingDirectory, approve, transfers = {} }) {
  const timeoutMs = config.transferTimeoutMs ?? 600_000
  const implementations = {
    scp: { upload: uploadScp, download: downloadScp },
    sftp: { upload: uploadSftp, download: downloadSftp },
    ...transfers,
  }

  /**
   * Execute either direction after validation and path checks.
   * @param direction - upload or download.
   * @param rawArgs - model arguments.
   * @param exec - DSH tool execution context.
   * @returns the canonical transfer result.
   */
  async function execute(direction, rawArgs, exec) {
    const toolName = direction === 'upload' ? 'file_upload' : 'file_download'
    const input = parseArgs(rawArgs)
    const agent = exec.agent
    if (agent === undefined) throw new Error(`${toolName} requires a calling agent`)
    if (typeof workingDirectory?.ensure !== 'function') {
      throw new Error('the session working directory is not available')
    }
    // A session whose workspace sits on another execution host cannot use files of the Host process.
    let remoteHost
    try {
      remoteHost = workingDirectory.host?.(agent.session)
    } catch {
      remoteHost = undefined
    }
    if (remoteHost !== undefined && remoteHost !== null) {
      throw new Error('file transfers require a local session workspace; the session currently targets another execution host')
    }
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
    const deadline = transferDeadline(signal, timeoutMs)
    try {
      const result = await (direction === 'upload' ? implementation.upload : implementation.download)({
        config,
        entry,
        local,
        remote,
        overwrite: input.overwrite,
        signal: deadline.signal,
      })
      return {
        host: input.host,
        direction,
        localPath: input.localPath,
        remotePath: input.remotePath,
        bytes: result.bytes,
        overwritten: result.overwritten === true,
      }
    } catch (error) {
      if (deadline.timedOut()) throw new Error(`File transfer timed out after ${timeoutMs} ms`)
      if (signal?.aborted) throw new Error('File transfer was cancelled')
      throw error
    } finally {
      deadline.cleanup()
    }
  }

  return [
    {
      name: 'file_upload',
      description: 'Upload one regular local file from this session\'s workspace to a configured SSH host using the file transfer protocol selected for that host in the host file (SCP or SFTP). localPath is relative to the session workspace and must stay inside it. remotePath must name a file: absolute (/...), home-relative (~/...), or relative to the login home. The transfer runs as the SSH login account, not the su root shell. An existing remote file is not replaced unless overwrite is true; an interrupted upload may leave a partially written remote file.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          host: { type: 'string', description: 'Configured host alias (the part after "ssh/" in terminal_open types).' },
          localPath: { type: 'string', description: 'Local source file inside the session workspace; relative paths resolve from the workspace root.' },
          remotePath: { type: 'string', description: 'Remote destination file path: absolute (/...), home-relative (~/...), or relative to the login home. Must not be a directory.' },
          overwrite: { type: 'boolean', description: 'Replace the remote file when it exists. Default false; an interrupted upload can leave a partial remote file.' },
        },
        required: ['host', 'localPath', 'remotePath'],
      },
      output: {
        schema: OUTPUT_SCHEMA,
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      execute: (args, exec) => execute('upload', args, exec),
    },
    {
      name: 'file_download',
      description: 'Download one regular remote file from a configured SSH host to this session\'s workspace using the file transfer protocol selected for that host in the host file (SCP or SFTP). localPath is relative to the session workspace and must stay inside it; its parent directory must already exist. remotePath must name a file: absolute (/...), home-relative (~/...), or relative to the login home. The transfer runs as the SSH login account, not the su root shell. An existing local file is not replaced unless overwrite is true.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          host: { type: 'string', description: 'Configured host alias (the part after "ssh/" in terminal_open types).' },
          remotePath: { type: 'string', description: 'Remote source file path: absolute (/...), home-relative (~/...), or relative to the login home. Must not be a directory.' },
          localPath: { type: 'string', description: 'Local destination file inside the session workspace; relative paths resolve from the workspace root and the parent directory must exist.' },
          overwrite: { type: 'boolean', description: 'Replace the local file when it exists. Default false.' },
        },
        required: ['host', 'remotePath', 'localPath'],
      },
      output: {
        schema: OUTPUT_SCHEMA,
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      execute: (args, exec) => execute('download', args, exec),
    },
  ]
}
