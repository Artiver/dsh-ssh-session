/**
 * A local SSH host for tests: the SSH client's own server with password authentication,
 * a `su - root` that asks for a password, the login shell of the account on a
 * `shell` request, and a small root shell that supports the prompt marker the
 * session installs.
 * @module dsh-ssh-session/test/fake-host
 */
import { generateKeyPairSync } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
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
 * Start one fake host.
 * @param settings - accepted login and root passwords.
 * @param port - port to listen on; a random free port when omitted.
 * @returns the listening port, the event log and an idempotent `close` function.
 */
export async function startFakeHost(settings, port = 0) {
  const { Server } = loadSsh2()
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' } })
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
          if (info.command !== `su - ${settings.rootUsername ?? 'root'}`) {
            log.push(['exec', info.command, 'unexpected'])
            reject()
            return
          }
          log.push(['exec', info.command])
          fakeSu(ok(), settings, log)
        })
        session.on('shell', (ok) => {
          // Without su the client asks for the login shell of the account that was authenticated.
          log.push(['shell'])
          const stream = ok()
          const root = rootShell(stream, log, settings)
          stream.on('data', (chunk) => root.input(chunk.toString('utf8')))
          root.prompt('Linux fake 6.1 #1 SMP\r\n')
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
    close: () => closing ??= new Promise((resolve) => {
      server.close(resolve)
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
    root.prompt('Linux fake 6.1 #1 SMP\r\n')
  })
}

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
