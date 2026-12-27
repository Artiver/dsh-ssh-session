/**
 * Tests of the model-facing file transfer tools: their schemas, argument and
 * path checks, protocol selection by host entry, overwrite rules, approval and
 * cancellation/deadline handling.
 * @module dsh-ssh-session/test/transfer-tools
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTransferTools, TRANSFER_TOOL_NAMES } from '../lib/transfer/tools.js'
import { configForHosts, workspace } from './session-support.mjs'

/** Build the tools with a recording transfer implementation and a workspace root. */
function setup(t, { fileTransfer = 'scp', timeoutMs = 5_000, workspace: useWorkspace = true, ...rest } = {}) {
  const room = useWorkspace ? workspace(t) : workspace(t)
  const config = configForHosts(t, {
    nas: { host: '10.0.0.5', port: 2222, username: 'ubuntu', password: 'login-secret', fileTransfer },
    rootbox: { host: '10.0.0.6', username: 'root', password: 'root-secret' },
  }, { transferTimeoutMs: timeoutMs })
  const calls = []
  const transfer = (protocol) => ({
    upload: async (options) => {
      calls.push({ protocol, direction: 'upload', options })
      return { bytes: 2, overwritten: false }
    },
    download: async (options) => {
      calls.push({ protocol, direction: 'download', options })
      return { bytes: 2, overwritten: options.overwrite === true }
    },
  })
  const transfers = { scp: transfer('scp'), sftp: transfer('sftp') }
  const workingDirectory = {
    ensure: async (agent, signal) => {
      calls.push({ ensure: true, agent, signal })
      return room.root
    },
    host: () => undefined,
  }
  const approveCalls = []
  const approve = async (...args) => {
    approveCalls.push(args)
    return true
  }
  const tools = createTransferTools({ config, workingDirectory, approve, transfers, ...rest })
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]))
  return { room, config, tools, byName, calls, approveCalls, ensure: workingDirectory.ensure, workingDirectory }
}

/** A tool execution context for one call. */
const execution = (agent = { id: 'agent-1', session: { id: 'session-1' } }, signal = new AbortController().signal) => ({ agent, signal })

test('the tools declare their schemas and render the canonical result without file contents', (t) => {
  const { tools, byName } = setup(t)
  assert.deepEqual(TRANSFER_TOOL_NAMES, ['file_upload', 'file_download'])
  assert.deepEqual(tools.map((tool) => tool.name), ['file_upload', 'file_download'])
  for (const tool of tools) {
    assert.equal(tool.parameters.type, 'object')
    assert.deepEqual([...tool.parameters.required].sort(), ['host', 'localPath', 'remotePath'])
    assert.deepEqual(Object.keys(tool.parameters.properties).sort(), ['host', 'localPath', 'overwrite', 'remotePath'].sort())
    assert.equal(tool.parameters.properties.overwrite.type, 'boolean')
    assert.equal(tool.output.schema.required.includes('overwritten'), true)
    assert.equal(tool.output.schema.properties.bytes.type, 'integer')
    const value = { host: 'nas', direction: 'upload', localPath: 'a.txt', remotePath: '/tmp/a.txt', bytes: 12, overwritten: false }
    assert.deepEqual(tool.output.render({}, value), [{ type: 'text', text: JSON.stringify(value) }])
    assert.equal(typeof tool.execute, 'function')
  }
  // Each description names the protocol and no parameter rule; those live on their parameters.
  assert.match(byName.file_upload.description, /SCP or SFTP/)
  assert.match(byName.file_download.description, /SCP or SFTP/)
  assert.doesNotMatch(byName.file_upload.description, /localPath|remotePath|overwrite/)
  assert.doesNotMatch(byName.file_download.description, /localPath|remotePath|overwrite/)
  assert.ok(byName.file_upload.parameters.properties.localPath.description.includes('session workspace'))
  assert.match(byName.file_download.parameters.properties.overwrite.description, /Default false/)
})

test('arguments are validated before the workspace or a transfer is touched', async (t) => {
  const { byName, calls } = setup(t)
  const exec = execution()
  for (const args of [null, [], 'text', { host: 'nas' }]) {
    await assert.rejects(byName.file_upload.execute(args, exec), /invalid arguments/)
  }
  for (const [field, value] of [['host', ''], ['host', 5], ['localPath', '  '], ['remotePath', null]]) {
    const args = { host: 'nas', localPath: 'a.txt', remotePath: '/tmp/a.txt', [field]: value }
    await assert.rejects(byName.file_upload.execute(args, exec), new RegExp(`invalid arguments: ${field} must be a non-empty string`))
  }
  await assert.rejects(byName.file_upload.execute({ host: 'nas', localPath: 'a.txt', remotePath: '/tmp/a.txt', overwrite: 'yes' }, exec), /overwrite must be a boolean/)
  assert.deepEqual(calls, [])
})

test('a call without an agent or a local workspace fails cleanly', async (t) => {
  const { byName } = setup(t)
  await assert.rejects(byName.file_upload.execute({ host: 'nas', localPath: 'a.txt', remotePath: '/tmp/a.txt' }, { agent: undefined }), /file_upload requires a calling agent/)
  await assert.rejects(byName.file_download.execute({ host: 'nas', localPath: 'a.txt', remotePath: '/tmp/a.txt' }, { agent: undefined }), /file_download requires a calling agent/)
  const noWorkspace = createTransferTools({ config: {}, workingDirectory: undefined })[0]
  await assert.rejects(noWorkspace.execute({ host: 'nas', localPath: 'a.txt', remotePath: '/tmp/a.txt' }, execution()), /the session working directory is not available/)
  // A workspace on another execution host cannot exchange the Host's local files.
  const remote = createTransferTools({ config: {}, workingDirectory: { host: () => 'other-host', ensure: async () => '/tmp' } })[0]
  await assert.rejects(remote.execute({ host: 'nas', localPath: 'a.txt', remotePath: '/tmp/a.txt' }, execution()), /require a local session workspace/)
  // A host lookup that throws is treated as unavailable; a null or undefined host is local.
  for (const host of [() => { throw new Error('no session') }, () => null, () => undefined]) {
    const { byName, room } = setup(t)
    room.write('a.txt', 'ab')
    const tool = createTransferTools({
      config: configForHosts(t, { nas: { host: '10.0.0.5', username: 'u', password: 'p' } }),
      workingDirectory: { ensure: async () => room.root, host },
      transfers: { scp: { upload: async () => ({ bytes: 2 }) }, sftp: { upload: async () => ({ bytes: 2 }) } },
    })[0]
    const result = await tool.execute({ host: 'nas', localPath: 'a.txt', remotePath: '/tmp/a.txt' }, execution())
    assert.equal(result.bytes, 2)
    assert.ok(byName !== undefined)
  }
})

test('the workspace service is ensured with the agent and signal, and host entries are validated before approval', async (t) => {
  const { byName, calls, approveCalls, room } = setup(t)
  room.write('a.txt', 'ab')
  const comp = new AbortController()
  const exec = execution({ id: 'agent-9', session: { id: 'session-9' } }, comp.signal)
  await byName.file_upload.execute({ host: 'nas', localPath: 'a.txt', remotePath: '/tmp/a.txt' }, exec)
  assert.deepEqual(calls[0], { ensure: true, agent: exec.agent, signal: comp.signal })

  // An unknown alias or invalid entry is refused before any approval or transfer.
  calls.length = 0
  await assert.rejects(byName.file_upload.execute({ host: 'missing', localPath: 'a.txt', remotePath: '/tmp/a.txt' }, exec), /host "missing" is not configured/)
  assert.deepEqual(calls.filter((entry) => entry.ensure === true).length, 1)
  assert.equal(approveCalls.length, 1)
  assert.equal(calls.filter((entry) => entry.protocol !== undefined).length, 0)
})

test('remote and local path rules are applied before approval and a write', async (t) => {
  const { byName, room, calls, approveCalls } = setup(t)
  const exec = execution()
  // Remote path errors are reported before the local file is even checked.
  await assert.rejects(byName.file_upload.execute({ host: 'nas', localPath: 'missing.txt', remotePath: '/tmp/dir/' }, exec), /remotePath must name a file, not a directory/)
  await assert.rejects(byName.file_upload.execute({ host: 'nas', localPath: 'missing.txt', remotePath: '~root/x' }, exec), /may use "~\/" for the login home/)
  await assert.rejects(byName.file_upload.execute({ host: 'nas', localPath: 'missing.txt', remotePath: '/tmp/a.txt' }, exec), /local file "missing\.txt" does not exist/)
  await assert.rejects(byName.file_upload.execute({ host: 'nas', localPath: '../outside.txt', remotePath: '/tmp/a.txt' }, exec), /localPath must stay inside the session workspace/)

  // A download never replaces an existing local file unless asked.
  room.write('exists.txt', 'old')
  await assert.rejects(byName.file_download.execute({ host: 'nas', localPath: 'exists.txt', remotePath: '/tmp/a.txt' }, exec), /local path "exists\.txt" already exists; set overwrite to true to replace it/)
  await assert.rejects(byName.file_download.execute({ host: 'nas', localPath: 'no-parent/a.txt', remotePath: '/tmp/a.txt' }, exec), /the parent directory of localPath does not exist/)
  assert.equal(approveCalls.length, 0)
  assert.equal(calls.filter((entry) => entry.protocol !== undefined).length, 0)
})

test('the host entry selects SCP or SFTP for each direction and returns the canonical result', async (t) => {
  const scp = setup(t, { fileTransfer: undefined })
  scp.room.write('src.txt', 'hi')
  const up = await scp.byName.file_upload.execute({ host: 'nas', localPath: 'src.txt', remotePath: '~/dest.txt' }, execution())
  assert.deepEqual(up, { host: 'nas', direction: 'upload', localPath: 'src.txt', remotePath: '~/dest.txt', bytes: 2, overwritten: false })
  assert.equal(scp.calls.at(-1).protocol, 'scp')
  assert.equal(scp.calls.at(-1).direction, 'upload')
  assert.equal(scp.calls.at(-1).options.remote.normalized, 'dest.txt')
  assert.equal(scp.calls.at(-1).options.local.given, 'src.txt')
  assert.equal(scp.calls.at(-1).options.overwrite, false)
  assert.equal(scp.calls.at(-1).options.entry.fileTransfer, 'scp')

  const sftp = setup(t, { fileTransfer: 'sftp' })
  sftp.room.write('src.txt', 'hi')
  const down = await sftp.byName.file_download.execute({ host: 'nas', localPath: 'dest.txt', remotePath: '/home/u/src.txt', overwrite: true }, execution())
  assert.deepEqual(down, { host: 'nas', direction: 'download', localPath: 'dest.txt', remotePath: '/home/u/src.txt', bytes: 2, overwritten: true })
  assert.equal(sftp.calls.at(-1).protocol, 'sftp')
  assert.equal(sftp.calls.at(-1).direction, 'download')
  assert.equal(sftp.calls.at(-1).options.overwrite, true)
  const upload = await sftp.byName.file_upload.execute({ host: 'nas', localPath: 'src.txt', remotePath: '/tmp/x', overwrite: true }, execution())
  assert.equal(upload.overwritten, false) // the stub upload reports false, and only true is forwarded
  assert.equal(sftp.calls.at(-1).protocol, 'sftp')
  assert.equal(sftp.calls.at(-1).options.overwrite, true)

  // A host without fileTransfer defaults to SCP; a download target that does not exist needs no overwrite.
  const rootbox = setup(t)
  rootbox.room.write('exists.txt', 'old')
  const download = await rootbox.byName.file_download.execute({ host: 'rootbox', localPath: 'new.txt', remotePath: 'sub/file.txt' }, execution())
  assert.equal(rootbox.calls.at(-1).protocol, 'scp')
  assert.deepEqual(rootbox.calls.at(-1).options.remote, { original: 'sub/file.txt', kind: 'relative', normalized: 'sub/file.txt', parent: 'sub', name: 'file.txt' })
  assert.equal(download.host, 'rootbox')
})

test('approval names the operation, protocol and overwrite, and a refusal stops the transfer', async (t) => {
  const { byName, room, calls, approveCalls } = setup(t, { fileTransfer: 'sftp' })
  room.write('src.txt', 'hi')
  room.write('exists.txt', 'old')
  const signal = new AbortController().signal
  const exec = execution({ id: 'agent-7' }, signal)
  await byName.file_upload.execute({ host: 'nas', localPath: 'src.txt', remotePath: '/tmp/dest.txt' }, exec)
  assert.equal(approveCalls.length, 1)
  const [agent, reason, approvedSignal, toolName] = approveCalls[0]
  assert.equal(agent.id, 'agent-7')
  assert.equal(approvedSignal, signal)
  assert.equal(toolName, 'file_upload')
  assert.match(reason, /^Upload local file "src\.txt" to host "nas" at "\/tmp\/dest\.txt" using SFTP\.$/)

  await byName.file_upload.execute({ host: 'nas', localPath: 'src.txt', remotePath: '/tmp/dest.txt', overwrite: true }, exec)
  assert.equal(approveCalls[1][3], 'file_upload')
  assert.match(approveCalls[1][1], /using SFTP \(may replace an existing remote file\)\.$/)
  await byName.file_download.execute({ host: 'nas', localPath: 'exists.txt', remotePath: '/tmp/dest.txt', overwrite: true }, exec)
  assert.equal(approveCalls[2][3], 'file_download')
  assert.match(approveCalls[2][1], /^Download "\/tmp\/dest\.txt" from host "nas" to local file "exists\.txt" using SFTP \(may replace an existing local file\)\.$/)

  // A refusal from approval prevents the transfer from starting.
  const refused = createTransferTools({
    config: configForHosts(t, { nas: { host: '10.0.0.5', username: 'u', password: 'p' } }),
    workingDirectory: { ensure: async () => room.root, host: () => undefined },
    approve: async () => { throw new Error('The SSH operation was not approved (denied)') },
    transfers: { scp: { upload: async () => { throw new Error('must not run') }, download: async () => { throw new Error('must not run') } } },
  })[0]
  const before = calls.length
  await assert.rejects(refused.execute({ host: 'nas', localPath: 'src.txt', remotePath: '/tmp/dest.txt' }, exec), /not approved \(denied\)/)
  assert.equal(calls.length, before)
})

test('a transfer deadline aborts the implementation and reports a timeout', async (t) => {
  const seen = []
  const config = configForHosts(t, { nas: { host: '10.0.0.5', username: 'u', password: 'p' } }, { transferTimeoutMs: 30 })
  const room = workspace(t)
  room.write('src.txt', 'hi')
  const tool = createTransferTools({
    config,
    workingDirectory: { ensure: async () => room.root, host: () => undefined },
    transfers: {
      scp: {
        upload: (options) => {
          seen.push(options)
          return new Promise((resolve, reject) => {
            options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
          })
        },
        download: async () => ({ bytes: 0 }),
      },
    },
  })[0]
  const startedAt = Date.now()
  await assert.rejects(tool.execute({ host: 'nas', localPath: 'src.txt', remotePath: '/tmp/x' }, execution()), /File transfer timed out after 30 ms/)
  assert.ok(Date.now() - startedAt >= 20)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].signal.aborted, true)
  assert.match(seen[0].signal.reason.message, /File transfer timed out after 30 ms/)
})

test('caller cancellation aborts the transfer and reports it as cancelled', async (t) => {
  const seen = []
  const config = configForHosts(t, { nas: { host: '10.0.0.5', username: 'u', password: 'p' } }, { transferTimeoutMs: 5_000 })
  const room = workspace(t)
  room.write('src.txt', 'hi')
  const stop = new AbortController()
  const tool = createTransferTools({
    config,
    workingDirectory: { ensure: async (agent, signal) => { assert.equal(signal, stop.signal); return room.root }, host: () => undefined },
    approve: async (agent, reason, signal) => { assert.equal(signal, stop.signal) },
    transfers: {
      scp: {
        upload: (options) => {
          seen.push(options)
          return new Promise((resolve, reject) => {
            options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
          })
        },
        download: async () => ({ bytes: 0 }),
      },
    },
  })[0]
  const pending = tool.execute({ host: 'nas', localPath: 'src.txt', remotePath: '/tmp/x' }, execution({ id: 'agent-1' }, stop.signal))
  await new Promise((resolve) => setTimeout(resolve, 10))
  stop.abort(new Error('user cancelled'))
  await assert.rejects(pending, /File transfer was cancelled/)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].signal.aborted, true)
  assert.equal(seen[0].signal.reason.message, 'user cancelled')

  // An error from the implementation that is neither a deadline nor a cancellation is passed through.
  const failing = createTransferTools({
    config,
    workingDirectory: { ensure: async () => room.root, host: () => undefined },
    transfers: { scp: { upload: async () => { throw new Error('remote path already exists') }, download: async () => ({ bytes: 0 }) } },
  })[0]
  await assert.rejects(failing.execute({ host: 'nas', localPath: 'src.txt', remotePath: '/tmp/x' }, execution()), /remote path already exists/)
})

test('a transfer hands the protocol a host-key confirmation hook bound to its agent and host alias', async (t) => {
  const room = workspace(t)
  room.write('src.txt', 'hi')
  const confirmations = []
  let received
  const config = configForHosts(t, { nas: { host: '10.0.0.5', username: 'u', password: 'p' } })
  const tool = createTransferTools({
    config,
    workingDirectory: { ensure: async () => room.root, host: () => undefined },
    confirmHostKey: async (...args) => {
      confirmations.push(args)
      return true
    },
    transfers: {
      scp: {
        upload: async (options) => {
          received = options
          return { bytes: 2, overwritten: false }
        },
        download: async () => ({ bytes: 0 }),
      },
    },
  })[0]
  const exec = execution()
  await tool.execute({ host: 'nas', localPath: 'src.txt', remotePath: '/tmp/dest.txt' }, exec)
  const refusal = { code: 'host-key-changed', previous: 'SHA256:old', presented: 'SHA256:new' }
  assert.equal((await received.confirmHostKey(refusal, exec.signal)), true)
  assert.deepEqual(confirmations, [[exec.agent, 'nas', refusal, exec.signal, 'file_upload']])
})
