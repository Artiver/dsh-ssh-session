/**
 * A local SSH host for tests: the SSH client's own server with password authentication,
 * a `su - root` that asks for a password, the login shell of the account on a
 * `shell` request, a small root shell that supports the prompt marker the
 * session installs, a classic SCP peer on `scp -f` / `scp -t -d` exec requests,
 * and an SFTP subsystem backed by a temporary directory.
 *
 * Remote paths are mapped into a temporary "remote root": `/home/<username>` is
 * the virtual login home, and every absolute remote path is the same path below
 * that root. Tests prepare and inspect remote files through `writeRemote`,
 * `readRemote`, `localPath` and `existsRemote`, so no test touches the real
 * filesystem outside its temporary directory.
 * @module dsh-ssh-session/test/fake-host
 */
import { generateKeyPairSync } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync, readSync, chmodSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, posix } from 'node:path'
import { createRequire } from 'node:module'

const MARKER = '\x1b]3008;\x07'

/** npm names the plugin accepts, in the order it loads them. */
const SSH_MODULES = ['@electerm/ssh2', 'ssh2']

/**
 * @returns a directory from which the SSH client resolves: an explicit override, the plugin's own
 *   dependencies, the profile, or the harness checkout.
 */
export function ssh2Directory() {
  const candidates = [
    process.env.DSH_SSH_TEST_MODULES,
    join(import.meta.dirname, '..', 'node_modules'),
    join(process.env.DSH_PROFILE_DIR ?? join(homedir(), '.dsh', 'profiles', 'desktop'), 'node_modules'),
    join(import.meta.dirname, '..', '..', '..', 'packages', 'ssh', 'tool-ssh', 'node_modules'),
  ]
  for (const directory of candidates) {
    if (directory === undefined) continue
    for (const specifier of SSH_MODULES) {
      try {
        createRequire(join(directory, 'package.json')).resolve(specifier)
        return directory
      } catch {
        // Try the next specifier and directory.
      }
    }
  }
  throw new Error('@electerm/ssh2 is not installed; set DSH_SSH_TEST_MODULES to a node_modules directory that has it')
}

/** @returns the SSH client module, loaded from the directory that has one. */
function loadSsh2() {
  const require = createRequire(join(ssh2Directory(), 'package.json'))
  for (const specifier of SSH_MODULES) {
    try {
      return require(specifier)
    } catch (error) {
      if (error?.code !== 'MODULE_NOT_FOUND') throw error
    }
  }
  throw new Error('@electerm/ssh2 could not be loaded')
}

/**
 * A temporary directory as the remote host's filesystem. The login home is
 * `/home/<username>`; relative paths resolve against it, and absolute paths
 * are mirrored below the root.
 * @param root - local directory holding the remote tree.
 * @param home - virtual login home.
 */
function remoteWorld(root, home) {
  const resolve = (path) => path.startsWith('/') ? posix.resolve('/', path) : posix.resolve(home, path)
  const localFromVirtual = (virtual) => join(root, ...posix.resolve('/', virtual).split('/').filter(Boolean))
  const localPath = (path) => localFromVirtual(resolve(path))
  return {
    root,
    home,
    resolve,
    localFromVirtual,
    localPath,
    write(path, data, mode = 0o644) {
      const local = localPath(path)
      mkdirSync(dirname(local), { recursive: true })
      writeFileSync(local, data)
      try { chmodSync(local, mode & 0o777) } catch {
        // File systems without POSIX modes keep what they have.
      }
      return local
    },
    read(path) {
      return readFileSync(localPath(path))
    },
    exists(path) {
      return existsSync(localPath(path))
    },
  }
}

/** @param text - a path argument quoted by the plugin's quotePosix. @returns the argument's text. */
function unquoteShell(text) {
  let value = ''
  for (let index = 0; index < text.length;) {
    if (text[index] === "'") {
      const end = text.indexOf("'", index + 1)
      if (end < 0) throw new Error('unterminated single quote')
      value += text.slice(index + 1, end)
      index = end + 1
    } else if (text[index] === '\\') {
      value += text[index + 1] ?? ''
      index += 2
    } else {
      value += text[index]
      index += 1
    }
  }
  return value
}

/** @param command - the remote exec command. @returns the SCP mode and unquoted path argument, or undefined. */
function parseScpCommand(command) {
  try {
    if (command.startsWith('scp -f ')) return { mode: 'source', arg: unquoteShell(command.slice(7)) }
    if (command.startsWith('scp -t -d ')) return { mode: 'sink', arg: unquoteShell(command.slice(10)) }
  } catch {
    return undefined
  }
  return undefined
}

/** @param error - a filesystem error. @returns the remote scp explanation for it. */
function scpRejection(error) {
  if (error?.code === 'ENOENT') return 'No such file or directory'
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return 'Permission denied'
  if (error?.code === 'ENOTDIR') return 'Not a directory'
  if (error?.code === 'EISDIR') return 'Is a directory'
  return String(error?.code ?? error?.message ?? 'Failure')
}

/**
 * The remote side of one classic SCP transfer over an exec channel.
 *
 * Source mode (`scp -f`): waits for the sink's initial go-ahead, sends one `C`
 * record, waits for its acknowledgement, streams the file bytes, then writes
 * the trailing success byte and waits for the final acknowledgement.
 * Sink mode (`scp -t -d`): checks the destination directory, sends its initial
 * success byte, accepts one `C` record, writes its bytes and acknowledges them.
 * @param stream - server-side exec channel.
 * @param command - remote command sent by the plugin.
 * @param world - remote filesystem.
 * @param settings - fake-host settings; `scp` holds failure or timing overrides.
 * @param log - event log.
 */
function serveScp(stream, command, world, settings, log) {
  const options = settings.scp ?? {}
  const parsed = parseScpCommand(command)
  if (parsed === undefined) {
    stream.stderr.write('unexpected scp command\n')
    stream.exit(127)
    stream.end()
    return
  }
  log.push(['scp', parsed.mode, parsed.arg])
  stream.on('error', () => {})
  let closed = false
  let timer
  const cleanup = () => {
    closed = true
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
  stream.once('close', cleanup)
  const finish = (code) => {
    if (closed) return
    cleanup()
    try {
      stream.exit(code)
      stream.end()
    } catch {
      // The channel is already gone.
    }
  }
  const fail = (message) => {
    if (closed) return
    try {
      stream.write(Buffer.from(`\x01${message}\n`))
      stream.stderr.write(`${message}\n`)
    } catch {
      // The channel is already gone.
    }
    finish(1)
  }
  if (parsed.mode === 'source') scpSource(stream, parsed, world, options, finish, fail, () => closed, (handler, ms) => {
    timer = setTimeout(() => {
      timer = undefined
      if (!closed) handler()
    }, ms)
  })
  else scpSink(stream, parsed, world, options, finish, fail, () => closed, (handler, ms) => {
    timer = setTimeout(() => {
      timer = undefined
      if (!closed) handler()
    }, ms)
  })
}

/** Serve one `scp -f <path>` request. */
function scpSource(stream, parsed, world, options, finish, fail, isClosed, later) {
  let phase = 'initial'
  let local
  let stats
  let data
  const sendRecord = () => {
    if (isClosed()) return
    const mode = (stats.mode & 0o7777).toString(8).padStart(4, '0')
    stream.write(`C${mode} ${stats.size} ${basename(local)}\n`)
    phase = 'record-ack'
  }
  const streamData = () => {
    if (isClosed()) return
    if (data === undefined) {
      try {
        data = readFileSync(local)
      } catch (error) {
        fail(`scp: ${parsed.arg}: ${scpRejection(error)}`)
        return
      }
    }
    const chunk = options.chunkSize ?? 16_384
    let offset = 0
    const step = () => {
      if (isClosed()) return
      if (offset < data.length) {
        const end = Math.min(data.length, offset + chunk)
        stream.write(data.subarray(offset, end))
        offset = end
        if (options.delayDataMs > 0) later(step, options.delayDataMs)
        else setImmediate(step)
        return
      }
      stream.write(Buffer.from([0]))
      phase = 'final-ack'
    }
    if (options.delayRecordMs > 0) later(step, options.delayRecordMs)
    else step()
  }
  // Like a real scp source, look at the source only once the sink's initial go-ahead arrived.
  const begin = () => {
    if (options.sourceError !== undefined) {
      fail(`scp: ${parsed.arg}: ${options.sourceError}`)
      return
    }
    const localPath = world.localFromVirtual(world.resolve(parsed.arg))
    local = localPath
    try {
      stats = statSync(local)
    } catch (error) {
      fail(`scp: ${parsed.arg}: ${scpRejection(error)}`)
      return
    }
    if (stats.isDirectory()) {
      // A directory source starts with a D record; the plugin refuses directory transfers.
      stream.write('D0755 0 .\n')
      return
    }
    if (!stats.isFile()) {
      fail(`scp: ${parsed.arg}: not a regular file`)
      return
    }
    if (options.delayRecordMs > 0) later(sendRecord, options.delayRecordMs)
    else sendRecord()
  }
  stream.on('data', (chunk) => {
    if (isClosed()) return
    for (const byte of chunk) {
      if (isClosed()) return
      if (phase === 'initial' && byte === 0) {
        // The source waits for the sink's initial go-ahead before its C record.
        phase = 'starting'
        begin()
      } else if (phase === 'record-ack' && byte === 0) {
        if (options.delayDataMs > 0) later(streamData, options.delayDataMs)
        else streamData()
      } else if (phase === 'final-ack' && byte === 0) {
        finish(0)
      }
    }
  })
}

/** Serve one `scp -t -d <parent>` request. */
function scpSink(stream, parsed, world, options, finish, fail, isClosed, later) {
  const virtual = world.resolve(parsed.arg)
  const local = world.localFromVirtual(virtual)
  try {
    if (!statSync(local).isDirectory()) {
      fail(`scp: ${parsed.arg}: Not a directory`)
      return
    }
  } catch (error) {
    fail(`scp: ${parsed.arg}: ${scpRejection(error)}`)
    return
  }
  if (options.failSink === true) {
    fail(`scp: ${parsed.arg}: Permission denied`)
    return
  }
  // The sink only announces readiness once its destination directory checks out.
  stream.write(Buffer.from([0]))
  let phase = 'record'
  let line = []
  let fd
  let target
  let remaining = 0
  let written = 0
  const closeFile = () => {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // The write error, if any, was already reported.
      }
      fd = undefined
    }
  }
  const rejectRecord = (message) => {
    closeFile()
    fail(message)
  }
  const acceptRecord = (text) => {
    const match = /^C([0-7]{4}) ([0-9]{1,18}) (.+)$/.exec(text)
    if (match === null || match[3].includes('/') || match[3] === '.' || match[3] === '..') {
      rejectRecord(`scp: ${parsed.arg}: protocol error: unexpected file record`)
      return false
    }
    const size = Number(match[2])
    if (!Number.isSafeInteger(size) || size < 0) {
      rejectRecord(`scp: ${parsed.arg}: protocol error: bad file size`)
      return false
    }
    target = join(local, match[3])
    try {
      if (options.failRecord === true) throw Object.assign(new Error('denied'), { code: 'EACCES' })
      fd = openSync(target, 'w', Number.parseInt(match[1], 8) & 0o777)
    } catch (error) {
      rejectRecord(`scp: ${target}: ${scpRejection(error)}`)
      return false
    }
    remaining = size
    written = 0
    phase = remaining === 0 ? 'trailer' : 'data'
    stream.write(Buffer.from([0]))
    return true
  }
  stream.on('data', (chunk) => {
    if (isClosed()) return
    let index = 0
    while (index < chunk.length && !isClosed()) {
      if (phase === 'record') {
        const newline = chunk.indexOf(10, index)
        if (newline < 0) {
          for (let at = index; at < chunk.length; at += 1) line.push(chunk[at])
          index = chunk.length
          continue
        }
        for (let at = index; at < newline; at += 1) line.push(chunk[at])
        index = newline + 1
        const text = Buffer.from(line).toString('utf8')
        line = []
        if (text.startsWith('\x01') || text.startsWith('\x02')) {
          closeFile()
          fail(`scp: ${text.slice(1)}`)
          return
        }
        if (!acceptRecord(text)) return
      } else if (phase === 'data') {
        const take = Math.min(remaining, chunk.length - index)
        try {
          const result = writeSync(fd, chunk, index, take, written)
          if (result !== take) throw Object.assign(new Error('short write'), { code: 'EIO' })
        } catch (error) {
          rejectRecord(`scp: ${target}: ${scpRejection(error)}`)
          return
        }
        index += take
        written += take
        remaining -= take
        if (remaining === 0) phase = 'trailer'
      } else if (phase === 'trailer') {
        // The source ends the data with a NUL status byte and waits for the sink's acknowledgement.
        if (chunk[index] !== 0) {
          rejectRecord(`scp: ${target}: protocol error: expected end of file`)
          return
        }
        index += 1
        closeFile()
        if (options.delayDataMs > 0) later(() => {
          if (isClosed()) return
          stream.write(Buffer.from([0]))
          finish(0)
        }, options.delayDataMs)
        else {
          stream.write(Buffer.from([0]))
          finish(0)
        }
        return
      }
    }
  })
}

/**
 * Serve one SFTP subsystem session over a temporary remote tree.
 * @param sftp - server-side SFTP stream returned by the subsystem accept callback.
 * @param world - remote filesystem.
 * @param settings - fake-host settings; `sftp` holds failure or timing overrides.
 * @param log - event log.
 */
function serveSftp(sftp, world, settings, log) {
  const options = settings.sftp ?? {}
  const handles = new Map()
  let nextHandle = 1
  let closed = false
  const timers = new Set()
  const later = (operation, ms) => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      if (!closed) operation()
    }, ms)
    timer.unref?.()
    timers.add(timer)
  }
  const cleanup = () => {
    closed = true
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    for (const handle of handles.values()) {
      try {
        closeSync(handle.fd)
      } catch {
        // The channel is already gone.
      }
    }
    handles.clear()
  }
  sftp.on('error', () => {})
  sftp.once('end', cleanup)
  sftp.once('close', cleanup)
  const respond = (fn) => {
    if (closed) return
    try {
      fn()
    } catch (error) {
      log.push(['sftp-error', error?.code ?? error?.message ?? 'error'])
    }
  }
  const statusOf = (error) => error?.sftpCode ?? (error?.code === 'ENOENT' ? 2 : error?.code === 'EACCES' || error?.code === 'EPERM' ? 3 : 4)
  const reject = (reqid, error, message) => respond(() => {
    sftp.status(reqid, statusOf(error), message ?? '')
  })
  const localOf = (remotePath) => world.localFromVirtual(posix.resolve('/', remotePath))
  const failWith = (key) => {
    const failure = options[key]
    if (failure === undefined || failure === false) return undefined
    if (failure === true) return Object.assign(new Error('Failure'), { sftpCode: 4 })
    return Object.assign(new Error(String(failure.message ?? 'Failure')), { sftpCode: Number.isInteger(failure.code) ? failure.code : 4 })
  }
  sftp.on('REALPATH', (reqid, path) => respond(() => {
    log.push(['sftp', 'REALPATH', path])
    const failure = failWith('failRealpath')
    if (failure !== undefined) return reject(reqid, failure)
    const value = options.noHome === true ? '' : options.home ?? (path === '.' ? world.home : world.resolve(path))
    sftp.name(reqid, [{ filename: value, longname: value, attrs: {} }])
  }))
  sftp.on('STAT', (reqid, remotePath) => respond(() => {
    log.push(['sftp', 'STAT', remotePath])
    const failure = failWith('failStat')
    if (failure !== undefined) return reject(reqid, failure)
    let stats
    try {
      stats = statSync(localOf(remotePath))
    } catch (error) {
      return reject(reqid, error)
    }
    const size = typeof options.sizeOverride === 'number' ? options.sizeOverride : stats.size
    const mode = typeof options.modeOverride === 'number' ? options.modeOverride : stats.mode
    sftp.attrs(reqid, {
      size,
      uid: 1000,
      gid: 1000,
      mode,
      atime: Math.floor(stats.atimeMs / 1000),
      mtime: Math.floor(stats.mtimeMs / 1000),
    })
  }))
  sftp.on('OPEN', (reqid, remotePath, pflags, attrs) => respond(() => {
    log.push(['sftp', 'OPEN', remotePath, pflags])
    const failure = failWith('failOpen')
    if (failure !== undefined) return reject(reqid, failure)
    if (options.createBeforeOpen === true && (pflags & 0x20) !== 0) {
      // Simulate another writer creating the exclusive target between the stat probe and the open.
      const local = localOf(remotePath)
      if (!existsSync(local)) writeFileSync(local, 'raced')
    }
    const local = localOf(remotePath)
    let flag
    if ((pflags & 0x20) !== 0 && (pflags & 0x08) !== 0) flag = 'wx'
    else if ((pflags & 0x10) !== 0) flag = 'w'
    else if ((pflags & 0x02) !== 0) flag = 'r+'
    else flag = 'r'
    let fd
    try {
      const mode = attrs?.mode === undefined ? 0o666 : attrs.mode & 0o777
      fd = openSync(local, flag, mode)
    } catch (error) {
      if (error?.code === 'EEXIST') return reject(reqid, { sftpCode: 4 }, 'File exists')
      return reject(reqid, error)
    }
    const handle = Buffer.from(String(nextHandle++))
    handles.set(handle.toString('hex'), { fd, local, mode: attrs?.mode })
    sftp.handle(reqid, handle)
  }))
  sftp.on('READ', (reqid, handle, offset, length) => {
    log.push(['sftp', 'READ', offset, length])
    const key = Buffer.from(handle).toString('hex')
    const open = handles.get(key)
    if (open === undefined) return reject(reqid, { sftpCode: 4 }, 'Invalid handle')
    const failure = failWith('failRead')
    if (failure !== undefined) return reject(reqid, failure)
    const run = () => respond(() => {
      if (options.emptyRead === true) {
        sftp.data(reqid, Buffer.alloc(0))
        return
      }
      const data = Buffer.allocUnsafe(length)
      let bytesRead
      try {
        bytesRead = readSync(open.fd, data, 0, length, offset)
      } catch (error) {
        return reject(reqid, error)
      }
      if (bytesRead === 0) {
        sftp.status(reqid, 1, 'End of file')
        return
      }
      sftp.data(reqid, data.subarray(0, bytesRead))
    })
    if (options.delayReadMs > 0) later(run, options.delayReadMs)
    else run()
  })
  sftp.on('WRITE', (reqid, handle, offset, data) => {
    log.push(['sftp', 'WRITE', offset, data.length])
    const key = Buffer.from(handle).toString('hex')
    const open = handles.get(key)
    if (open === undefined) return reject(reqid, { sftpCode: 4 }, 'Invalid handle')
    const failure = failWith('failWrite')
    if (failure !== undefined) return reject(reqid, failure)
    const run = () => respond(() => {
      try {
        writeSync(open.fd, data, 0, data.length, offset)
      } catch (error) {
        return reject(reqid, error)
      }
      sftp.status(reqid, 0, '')
    })
    if (options.delayWriteMs > 0) later(run, options.delayWriteMs)
    else run()
  })
  sftp.on('CLOSE', (reqid, handle) => respond(() => {
    log.push(['sftp', 'CLOSE'])
    const key = Buffer.from(handle).toString('hex')
    const open = handles.get(key)
    handles.delete(key)
    if (open === undefined) return reject(reqid, { sftpCode: 4 }, 'Invalid handle')
    try {
      closeSync(open.fd)
    } catch {
      // Closing an already closed descriptor is not the client's problem.
    }
    const failure = failWith('failClose')
    if (failure !== undefined) return reject(reqid, failure)
    sftp.status(reqid, 0, '')
  }))
  sftp.on('SETSTAT', (reqid) => reject(reqid, { sftpCode: 8 }, 'Operation unsupported'))
  sftp.on('FSTAT', (reqid) => reject(reqid, { sftpCode: 8 }, 'Operation unsupported'))
  sftp.on('OPENDIR', (reqid) => reject(reqid, { sftpCode: 8 }, 'Operation unsupported'))
  sftp.on('READDIR', (reqid) => reject(reqid, { sftpCode: 8 }, 'Operation unsupported'))
  sftp.on('REMOVE', (reqid) => reject(reqid, { sftpCode: 8 }, 'Operation unsupported'))
  sftp.on('MKDIR', (reqid) => reject(reqid, { sftpCode: 8 }, 'Operation unsupported'))
  sftp.on('RMDIR', (reqid) => reject(reqid, { sftpCode: 8 }, 'Operation unsupported'))
  sftp.on('RENAME', (reqid) => reject(reqid, { sftpCode: 8 }, 'Operation unsupported'))
  sftp.on('READLINK', (reqid) => reject(reqid, { sftpCode: 8 }, 'Operation unsupported'))
  sftp.on('SYMLINK', (reqid) => reject(reqid, { sftpCode: 8 }, 'Operation unsupported'))
  sftp.on('LSTAT', (reqid) => reject(reqid, { sftpCode: 8 }, 'Operation unsupported'))
  sftp.on('FSETSTAT', (reqid) => reject(reqid, { sftpCode: 8 }, 'Operation unsupported'))
  sftp.on('EXTENDED', (reqid) => reject(reqid, { sftpCode: 8 }, 'Operation unsupported'))
}

/**
 * Start one fake host.
 * @param settings - accepted login and root passwords, optional `scp`/`sftp` overrides, `root` for the virtual tree.
 * @param port - port to listen on; a random free port when omitted.
 * @returns the listening port, the event log, the virtual remote tree helpers and an idempotent `close` function.
 */
export async function startFakeHost(settings = {}, port = 0) {
  const { Server } = loadSsh2()
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' } })
  const ownsRoot = settings.root === undefined
  const root = settings.root ?? mkdtempSync(join(tmpdir(), 'dsh-ssh-session-remote-'))
  const home = posix.join('/', 'home', settings.username ?? 'root')
  const world = remoteWorld(root, home)
  mkdirSync(world.localPath(home), { recursive: true })
  const log = []
  const clients = new Set()
  const server = new Server({ hostKeys: [privateKey] }, (client) => {
    // Closing must not wait for a session that a test left open.
    clients.add(client)
    client.once('close', () => { clients.delete(client) })
    client.on('authentication', (context) => {
      const accepted = context.method === 'password' && context.username === settings.username && context.password === settings.password
      log.push(['authentication', context.method, accepted ? 'accepted' : 'rejected'])
      if (accepted) context.accept()
      else context.reject(['password'])
    })
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept()
        session.on('pty', (ok) => ok && ok())
        session.on('window-change', (ok) => ok && ok())
        session.on('exec', (ok, reject, info) => {
          const command = info.command
          const scp = command.startsWith('scp -f ') || command.startsWith('scp -t -d ')
          if (scp) {
            log.push(['exec', command])
            serveScp(ok(), command, world, settings, log)
            return
          }
          if (command !== `su - ${settings.rootUsername ?? 'root'}`) {
            log.push(['exec', command, 'unexpected'])
            reject()
            return
          }
          log.push(['exec', command])
          if (settings.suUnavailable === true) {
            const stream = ok()
            stream.write('bash: su: command not found\r\n')
            stream.exit(127)
            stream.end()
            return
          }
          fakeSu(ok(), settings, log)
        })
        session.on('shell', (ok, reject) => {
          // Without su the client asks for the login shell of the account that was authenticated.
          log.push(['shell'])
          if (settings.rejectShell === true) {
            reject()
            return
          }
          const stream = ok()
          const root = rootShell(stream, log, settings)
          stream.on('data', (chunk) => root.input(chunk.toString('utf8')))
          root.prompt(banner(settings))
        })
        session.on('sftp', (accept) => {
          log.push(['sftp'])
          const sftp = accept()
          serveSftp(sftp, world, settings, log)
        })
      })
    })
    client.on('error', () => {})
  })
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  let closing
  return {
    port: server.address().port,
    log,
    root,
    home,
    localPath: (path) => world.localPath(path),
    writeRemote: (path, data, mode) => world.write(path, data, mode),
    readRemote: (path) => world.read(path),
    existsRemote: (path) => world.exists(path),
    close: () => closing ??= new Promise((resolve) => {
      server.close(() => {
        if (ownsRoot) rmSync(root, { recursive: true, force: true })
        resolve()
      })
      for (const client of clients) {
        try { client.end() } catch { // The connection is already gone.
        }
      }
    }),
  }
}

/** `su - root`: one password attempt, then the fake root shell. */
function fakeSu(stream, settings, log) {
  stream.write('Password: ')
  let line = ''
  let root
  stream.on('data', (chunk) => {
    if (root !== undefined) {
      root.input(chunk.toString('utf8'))
      return
    }
    line += chunk.toString('utf8')
    if (!/[\r\n]/.test(line)) return
    const accepted = line.trim() === settings.rootPassword
    line = ''
    log.push(['su', accepted ? 'accepted' : 'rejected'])
    if (!accepted) {
      stream.write('\r\nsu: Authentication failure\r\n')
      stream.exit(1)
      stream.end()
      return
    }
    root = rootShell(stream, log, settings)
    root.prompt(banner(settings))
  })
}

/** The login banner the fake root shell prints before its first prompt; `settings.banner` replaces the default. */
const banner = (settings) => settings.banner ?? 'Linux fake 6.1 #1 SMP\r\n'

/**
 * A line-oriented root shell with echo and prompt-marker support.
 * Like bash, it treats a brace group that is not closed by a semicolon or a newline before "}"
 * as an incomplete line and waits at a continuation prompt.
 */
function rootShell(stream, log, settings) {
  const state = { echo: true, marker: false, line: '', closed: false, busy: false, continuing: false }
  const prompt = (before) => {
    if (before !== undefined) stream.write(before)
    stream.write(`${state.marker ? MARKER : ''}root@fake:~# `)
  }
  const run = (command) => {
    log.push(['command', command])
    if (command.startsWith('export PROMPT_COMMAND=')) {
      if (/;\s*}\s*$/.test(command) && settings.rejectMarkerSetup !== true) return void (state.marker = true)
      state.continuing = true
      return
    }
    if (command.startsWith('echo ')) return void stream.write(`${command.slice(5)}\r\n`)
    if (command.startsWith('whoami')) return void stream.write('root\r\n')
    if (command === 'id') return void stream.write(`${settings.idOutput ?? 'uid=0(root) gid=0(root) groups=0(root)'}\r\n`)
    if (command.startsWith('sleep ')) {
      // A quiet long-running command: nothing is printed and no prompt returns until it ends.
      const seconds = Number(command.slice(6))
      const timer = setTimeout(() => {
        state.busy = false
        if (!state.closed) prompt()
      }, Number.isFinite(seconds) ? seconds * 1_000 : 1_000)
      timer.unref?.()
      state.busy = true
      return
    }
    if (command === 'exit') {
      state.closed = true
      stream.write('logout\r\n')
      stream.exit(0)
      stream.end()
      return
    }
    if (command === '') return
    stream.write(`bash: ${command}: command not found\r\n`)
  }
  return {
    prompt,
    input(text) {
      for (const char of text) {
        if (state.closed) return
        if (char === '\x03' || char === '\x1a') {
          log.push(['key', char === '\x03' ? 'interrupt' : 'suspend'])
          if (state.continuing && char === '\x03') {
            // Ctrl-C discards the incomplete line and returns to the prompt.
            state.continuing = false
            state.line = ''
            stream.write('^C\r\n')
            prompt()
          }
          continue
        }
        if (char === '\n' || char === '\r') {
          if (state.echo) stream.write('\r\n')
          const command = state.line.trim()
          state.line = ''
          if (state.continuing) {
            stream.write('> ')
            continue
          }
          run(command)
          if (state.continuing) stream.write('> ')
          else if (!state.closed && !state.busy) prompt()
          continue
        }
        state.line += char
        if (state.echo) stream.write(char)
      }
    },
  }
}
