/**
 * Terminal registry backend for one configured host alias.
 *
 * By default the Host process holds the SSH connection itself, so a session
 * needs no local terminal and works in every sandbox mode. With `sidebar`
 * enabled, a session instead appears as an Agent terminal in the Session's
 * sidebar that runs the bridge process.
 * @module dsh-ssh-session/backend
 */
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { openChannelSession } from './channel-session.js'
import { loadEntry } from './hosts.js'
import { LABEL, SshSession, bridgeExit, changedWithin, now, notices, readEvents, startup, tailBytes } from './session.js'

/** Refusal for subagents in sidebar mode, whose terminals would not appear where the user is looking. */
export const SUBAGENT_REFUSAL = 'Subagents cannot open sidebar SSH sessions because the user cannot see their terminals.'

/** @param shell - the terminal's shell. @returns the shell family the launch command is written for. */
export function shellFamily(shell) {
  const name = `${shell?.path ?? ''} ${shell?.name ?? ''}`.toLowerCase()
  if (/powershell|pwsh/.test(name)) return 'powershell'
  if (/(?:^|[\\/])cmd(?:\.exe)?(?:\s|$)/.test(name)) return 'cmd'
  return 'posix'
}

/**
 * Explain a sidebar launch that cannot succeed, before any terminal is opened.
 *
 * A confined session starts its agent terminal through the Windows sandbox
 * runner. The Desktop build runs that runner with its Electron runtime, which
 * receives no terminal input inside a pseudo console, so the runner exits at
 * once. This is known for the Windows Desktop build; other platforms are untested.
 * @param policy - the session's resolved sandbox policy.
 * @param platform - operating system; the running one by default.
 * @param electron - whether the Host runs on Electron; detected by default.
 * @returns the explanation, or undefined when the launch is not known to fail.
 */
export function confinedTerminalProblem(policy, platform = process.platform, electron = process.versions.electron !== undefined) {
  if (platform !== 'win32' || !electron || policy.mode === 'danger-full-access') return undefined
  return `This session uses sandbox mode "${policy.mode}", and a confined agent terminal cannot start in the Windows Desktop build: `
    + 'DSH starts it through its Electron runtime, which receives no terminal input, so the local terminal exits at once. '
    + 'Switch the session to full access (danger-full-access), or disable the sidebar mode, to open an SSH session. No terminal was opened.'
}

/**
 * The command typed into the local shell of a sidebar terminal. On Windows a
 * generated batch file runs the bridge, because the shells there do not wait for
 * a GUI-subsystem executable such as an Electron-based Node; other shells run the bridge directly.
 * @param family - shell family.
 * @param windows - whether the Host runs on Windows.
 * @returns the command line without its Enter key.
 */
export function launchCommand(family, windows) {
  if (windows && family !== 'posix') return family === 'powershell' ? '& $env:DSH_SSH_LAUNCH' : '"%DSH_SSH_LAUNCH%"'
  if (family === 'powershell') return '& $env:DSH_SSH_NODE $env:DSH_SSH_BRIDGE'
  return '"$DSH_SSH_NODE" "$DSH_SSH_BRIDGE"'
}

/**
 * Write the batch file that starts the bridge through cmd.exe. It names the
 * executables only through environment variables: cmd.exe reads batch files in
 * the system code page, so a path with non-ASCII characters must not be encoded
 * in the file itself.
 * @param directory - private session directory.
 * @returns the batch file path.
 */
export function writeLauncher(directory) {
  const path = join(directory, 'launch.cmd')
  writeFileSync(path, '@"%DSH_SSH_NODE%" "%DSH_SSH_BRIDGE%"\r\n')
  return path
}

/** @param terminal - open terminal. @returns its newest screen text, or an empty string when it cannot be read. */
function screen(terminal) {
  try {
    return terminal.read({ offset: 0, count: 200, maxBytes: 16_384 }).text
  } catch {
    return ''
  }
}

/** @param terminal - open terminal. @param head - what went wrong. @returns an error that carries the bridge's own explanation. */
function failure(terminal, head) {
  const detail = notices(screen(terminal)).join('; ')
  return new Error(`${head}${detail === '' ? '' : `: ${detail}`}`)
}

/**
 * Wait until the bridge reports a ready root shell, or fails.
 * @param terminal - terminal running the bridge.
 * @param events - the bridge's events file.
 * @param config - connection and prompt timeouts.
 * @param signal - cancellation of unpublished setup.
 * @throws Error naming the bridge's explanation when it exits or stays unready.
 */
async function ready(terminal, events, config, signal) {
  const deadline = now() + config.connectTimeoutMs + config.suPromptTimeoutMs + 20_000
  let revision = terminal.revision
  for (;;) {
    signal.throwIfAborted()
    const state = readEvents(events)
    if (state.includes('r')) return
    const exit = bridgeExit(state)
    if (exit !== undefined) {
      const hint = !state.includes('t') && process.platform === 'win32'
        ? '. The bridge received no keyboard input: on Windows it needs the console Node runtime, so install Node.js or set nodeExecutable'
        : ''
      throw failure(terminal, `the SSH session ended before the root shell was ready (exit ${exit})${hint}`)
    }
    if (terminal.info.state !== 'running') throw failure(terminal, 'the terminal exited before the SSH session was ready')
    if (now() >= deadline) throw failure(terminal, 'the SSH session did not become ready in time')
    if (await changedWithin(terminal, revision, 500, signal)) revision = terminal.revision
  }
}

/**
 * The text the model first sees in sidebar mode: the remote output after the
 * echoed launch command and the bridge's status lines.
 * @param terminal - terminal whose bridge is ready.
 * @param mark - screen mark taken before the launch command was typed.
 * @param maxBytes - byte bound.
 * @returns bounded startup text.
 */
function startupText(terminal, mark, maxBytes) {
  let lines
  try {
    lines = mark.lines().lines
  } catch {
    lines = []
  } finally {
    mark.dispose()
  }
  const launch = lines.findIndex((line) => line.includes('DSH_SSH_'))
  const shown = (launch < 0 ? lines : lines.slice(launch + 1)).filter((line) => !line.includes(LABEL))
  return tailBytes(shown.join('\n'), maxBytes)
}

/** @param terminal - unpublished terminal. @returns after it is closed, or left to the person who took it over. */
async function closeUnpublished(terminal) {
  try {
    await terminal.close()
  } catch (error) {
    if (!(error !== null && typeof error === 'object' && error.code === 'user-control')) throw error
  }
}

/** Opens each registry session on one configured host alias. */
export class SshBackend {
  /**
   * @param alias - configured host alias.
   * @param config - resolved plugin configuration.
   * @param services - SSH-independent collaborators: approval, session tracking, and for sidebar mode terminal allocation and sandbox policy resolution.
   */
  constructor(alias, config, services) {
    this.alias = alias
    this.config = config
    this.services = services
    this.type = `ssh/${alias}`
  }

  /**
   * Create an unpublished session, or reject without leaving anything behind.
   * @param spec - registry spawn request.
   * @returns the session once the remote root shell is ready.
   * @throws Error when the host entry is invalid, approval is refused, or the host cannot be reached.
   */
  async spawn(spec) {
    const signal = spec.signal ?? new AbortController().signal
    signal.throwIfAborted()
    const { alias, config, services } = this
    // Validate before anything is opened, so an unusable entry leaves nothing behind.
    const target = loadEntry(config.hostsFile, alias)
    const reason = config.sidebar
      ? `Open a root shell on host "${alias}" and show it in the side panel. Every command typed into that session then runs as root on the host without further approval.`
      : `Open a root shell on host "${alias}". Every command sent to that session then runs as root on the host without further approval.`
    await services.approve?.(spec.owner, reason, signal)
    if (!config.sidebar) {
      const session = await openChannelSession(config, target, signal)
      services.track?.(session)
      return session
    }
    if (spec.owner.session.header.origin === 'subagent') throw new Error(SUBAGENT_REFUSAL)
    return this.openSidebar(spec, signal)
  }

  /** Open a sidebar terminal that runs the bridge process. */
  async openSidebar(spec, signal) {
    const { alias, config, services } = this
    const policy = services.policy(spec.owner.session)
    const problem = confinedTerminalProblem(policy)
    if (problem !== undefined) throw new Error(problem)
    const directory = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-'))
    const events = join(directory, 'events')
    const env = {
      ELECTRON_RUN_AS_NODE: '1',
      DSH_SSH_NODE: config.nodeExecutable,
      DSH_SSH_BRIDGE: config.bridge,
      DSH_SSH_LAUNCH: process.platform === 'win32' ? writeLauncher(directory) : '',
      DSH_SSH_HOSTS_FILE: config.hostsFile,
      DSH_SSH_ALIAS: alias,
      DSH_SSH_EVENTS: events,
      DSH_SSH_TAG: randomBytes(4).toString('hex'),
      DSH_SSH_TRUST_FILE: config.knownHostsFile,
      DSH_SSH_TRUST_POLICY: config.hostKeyPolicy,
      DSH_SSH_MODULE_DIRS: config.moduleDirs.join(delimiter),
      DSH_SSH_CONNECT_TIMEOUT: String(config.connectTimeoutMs),
      DSH_SSH_SU_TIMEOUT: String(config.suPromptTimeoutMs),
      DSH_SSH_PROMPT_MARKER: config.promptMarker ? '1' : '0',
    }
    const title = (spec.name === undefined ? `ssh ${alias}` : `${spec.name} · ssh ${alias}`).slice(0, 120)
    const terminal = await services.open(spec.owner, {
      title,
      cols: config.cols,
      rows: config.rows,
      policy,
      preferredShells: config.preferredShells,
      env,
    }, signal)
    try {
      await startup(terminal, config, signal)
      const mark = terminal.mark()
      await terminal.write(`${launchCommand(shellFamily(terminal.info.shell), process.platform === 'win32')}\r`)
      await ready(terminal, events, config, signal)
      await changedWithin(terminal, terminal.revision, config.startupSilenceMs, signal)
      const motd = startupText(terminal, mark, config.maxReadBytes)
      return new SshSession(terminal, motd.text, {
        events,
        promptTailGraceMs: config.promptTailGraceMs,
        idleSilenceMs: config.idleSilenceMs,
        markerIdleMs: config.markerIdleMs,
        timeoutMs: config.timeoutMs,
        maxReadBytes: config.maxReadBytes,
      })
    } catch (error) {
      try {
        await closeUnpublished(terminal)
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'The SSH session failed to open and its terminal could not be closed')
      }
      rmSync(directory, { recursive: true, force: true })
      throw error
    }
  }
}
