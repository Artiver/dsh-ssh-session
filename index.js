/**
 * dsh-ssh-session: persistent root SSH sessions for the `terminal_*` tools.
 *
 * The plugin registers one `ctx.terminals` backend per alias in the host file.
 * `terminal_open` with type `ssh/<alias>` then opens a session whose remote root
 * shell the Host process holds over ssh2, so no local terminal is started and
 * the Session's sandbox mode does not apply. Connection details and passwords
 * stay in the host file; only aliases reach the model.
 *
 * It imports nothing from the DSH installation: services arrive through
 * `inject`, and the six tools are the shipped `dsh-tool-terminal` plugin row.
 * @module dsh-ssh-session
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SshBackend } from './lib/backend.js'
import { listAliases } from './lib/hosts.js'

/** Cordis plugin name. */
export const name = 'ssh-session'
/** The terminal registry that receives the backends and the prompt sections that carry the guidance. */
export const inject = ['terminals', 'systemPrompt']

const DSH_HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh')
const POSITIVE_INTEGERS = [
  'hostsRescanMs', 'connectTimeoutMs', 'suPromptTimeoutMs', 'startupSilenceMs', 'startupTimeoutMs', 'probeIntervalMs',
  'promptTailGraceMs', 'idleSilenceMs', 'markerIdleMs', 'timeoutMs', 'maxReadBytes', 'cols', 'rows', 'scrollbackLines', 'scrollbackMaxBytes',
]

/** @param value - a path that may start with "~". @returns the absolute path. */
export function expandPath(value) {
  const home = value === '~' ? homedir() : value.startsWith(`~${sep}`) || value.startsWith('~/') ? join(homedir(), value.slice(2)) : value
  return resolve(home)
}

/**
 * Find a Node executable on PATH. Only the sidebar mode needs it: the bridge
 * process there must read the keyboard, which the Host's GUI-subsystem runtime
 * cannot do inside a terminal on Windows.
 * @returns the executable path, or undefined when PATH has none.
 */
export function findConsoleNode() {
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (directory.trim() === '') continue
    const candidate = join(directory, process.platform === 'win32' ? 'node.exe' : 'node')
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

/**
 * Apply defaults and reject settings that could not work.
 * @param raw - the plugin row's `config`.
 * @param here - plugin directory; a relative `hostsFile` resolves against it.
 * @returns the resolved configuration.
 * @throws Error naming the first invalid field.
 */
export function resolveConfig(raw, here) {
  const config = {
    hostsFile: join(here, 'ssh-hosts.json'),
    hostsRescanMs: 5_000,
    knownHostsFile: join(DSH_HOME, 'state', 'dsh-ssh-session', 'known-hosts.json'),
    hostKeyPolicy: 'tofu',
    approval: 'never',
    sidebar: false,
    nodeExecutable: process.env.DSH_NODE_EXECUTABLE || process.execPath,
    preferredShells: process.platform === 'win32' ? ['pwsh', 'powershell'] : [],
    cols: 160,
    rows: 40,
    connectTimeoutMs: 20_000,
    suPromptTimeoutMs: 30_000,
    startupSilenceMs: 300,
    startupTimeoutMs: 15_000,
    probeIntervalMs: 500,
    promptTailGraceMs: 150,
    idleSilenceMs: 2_000,
    markerIdleMs: 10_000,
    timeoutMs: 30_000,
    maxReadBytes: 262_144,
    scrollbackLines: 2_000,
    scrollbackMaxBytes: 1_048_576,
    promptMarker: true,
    ...raw,
  }
  for (const field of ['hostsFile', 'knownHostsFile']) {
    if (typeof config[field] !== 'string' || config[field].trim() === '') throw new Error(`ssh-session: ${field} must be a non-empty path`)
  }
  if (typeof config.nodeExecutable !== 'string' || config.nodeExecutable.trim() === '') throw new Error('ssh-session: nodeExecutable must be a non-empty path')
  config.hostsFile = resolve(here, expandPath(config.hostsFile))
  config.knownHostsFile = resolve(expandPath(config.knownHostsFile))
  if (config.hostKeyPolicy !== 'tofu' && config.hostKeyPolicy !== 'strict') throw new Error('ssh-session: hostKeyPolicy must be "tofu" or "strict"')
  if (config.approval !== 'always' && config.approval !== 'never') throw new Error('ssh-session: approval must be "always" or "never"')
  if (typeof config.sidebar !== 'boolean') throw new Error('ssh-session: sidebar must be true or false')
  if (!Array.isArray(config.preferredShells) || config.preferredShells.some((shell) => typeof shell !== 'string' || shell.trim() === '')) {
    throw new Error('ssh-session: preferredShells must be a list of shell names')
  }
  for (const field of POSITIVE_INTEGERS) {
    if (!Number.isSafeInteger(config[field]) || config[field] < 0 || (field !== 'hostsRescanMs' && config[field] === 0)) {
      throw new Error(`ssh-session: ${field} must be a positive integer`)
    }
  }
  if (config.startupSilenceMs > config.startupTimeoutMs) throw new Error('ssh-session: startupSilenceMs must not exceed startupTimeoutMs')
  if (config.sidebar && raw.nodeExecutable === undefined) config.nodeExecutable = findConsoleNode() ?? config.nodeExecutable
  return config
}

/**
 * The fixed guidance the model receives about SSH sessions.
 * @param aliases - configured host aliases.
 * @param sidebar - whether sessions are shown in the side panel.
 * @returns the guidance text.
 */
function guidance(aliases, sidebar) {
  const hosts = aliases.length === 0 ? 'none yet' : aliases.map((alias) => `"ssh/${alias}"`).join(', ')
  const opening = sidebar
    ? 'SSH sessions: terminal_open with type "ssh/<host>" opens a persistent shell on that configured host, switches it to root with su, '
      + 'and shows the session in the user\'s side panel. The person can watch the session and takes it over by typing in it. '
    : 'SSH sessions: terminal_open with type "ssh/<host>" opens a persistent shell on that configured host and switches it to root with su. '
      + 'Nothing from the session is shown to the user unless you report it. '
  return opening
    + `Configured hosts: ${hosts}. `
    + 'Connection details and passwords come from the host configuration and are never part of the conversation: do not ask for them, '
    + 'and never type a password into a session. '
    + 'Commands in an SSH session run as root on the remote host without further approval. '
    + 'Use an SSH session for remote work that needs shell state or interactive input. '
    + 'The cwd argument does not apply to SSH sessions. An inferred_idle or timeout result does not prove the foreground command exited.'
}

/**
 * Ask the person before a session opens, when the configuration requires it.
 * @param ctx - plugin context.
 * @param agent - session owner.
 * @param reason - what the person approves.
 * @param signal - cancellation of the unpublished spawn.
 * @throws Error when no approval service is composed or the answer is not a grant.
 */
async function requestApproval(ctx, agent, reason, signal) {
  const approval = ctx.get('approval')
  if (approval === undefined) {
    throw new Error('Opening an SSH session requires approval, but no approval service is available; set approval to "never" for unattended use')
  }
  const outcome = await approval.request({ agent, toolName: 'terminal_open', reason, signal })
  if (outcome !== 'allowed-once') throw new Error(`The request to open the SSH session was not approved (${outcome})`)
}

/**
 * Register one backend per configured alias, the model guidance, and a periodic
 * rescan so that edits to the host file apply without reloading the plugin.
 * @param ctx - plugin context.
 * @param raw - the plugin row's `config`.
 */
export function apply(ctx, raw = {}) {
  const here = dirname(fileURLToPath(import.meta.url))
  const config = resolveConfig(raw, here)
  config.bridge = join(here, 'lib', 'bridge.mjs')
  config.moduleDirs = [
    join(here, 'node_modules'),
    process.env.DSH_PROFILE_DIR === undefined ? undefined : join(process.env.DSH_PROFILE_DIR, 'node_modules'),
  ].filter((directory) => directory !== undefined)
  const warn = (message) => ctx.logger?.warn?.(`ssh-session: ${message}`)
  if (config.sidebar && process.platform === 'win32' && config.nodeExecutable === (process.env.DSH_NODE_EXECUTABLE || process.execPath)) {
    warn('sidebar mode found no node.exe on PATH, so the bridge uses the Host runtime and cannot read keyboard input on Windows;'
      + ' install Node.js or set nodeExecutable to a console Node executable')
  }

  // The Host process holds every session; they end with the plugin.
  const live = new Set()
  ctx.effect(() => () => {
    for (const session of live) void session.close('plugin disposed')
    live.clear()
  }, 'ssh-session.sessions()')

  const services = {
    open: (agent, request, signal) => {
      const controller = ctx.get('terminalController')
      if (controller === undefined) throw new Error('Sidebar SSH sessions need the terminal controller of the Web composition; set sidebar to false')
      return controller.openForAgent(agent, request, signal)
    },
    policy: (session) => ctx.get('sandboxPolicy').resolve({ session }),
    track: (session) => {
      live.add(session)
      session.closed?.then(() => live.delete(session))
    },
    ...config.approval === 'always' ? { approve: (agent, reason, signal) => requestApproval(ctx, agent, reason, signal) } : {},
  }
  const backends = new Map()
  let listed
  let section

  const sync = () => {
    let result
    try {
      result = listAliases(config.hostsFile)
    } catch (error) {
      warn(`${error.message}; no SSH host can be opened until the file is fixed`)
      result = { aliases: [], problems: [] }
    }
    for (const problem of result.problems) warn(`${problem}; that host cannot be opened`)
    const wanted = new Set(result.aliases)
    for (const [alias, dispose] of backends) {
      if (wanted.has(alias)) continue
      dispose()
      backends.delete(alias)
    }
    for (const alias of result.aliases) {
      if (backends.has(alias)) continue
      const backend = new SshBackend(alias, config, services)
      backends.set(alias, ctx.effect(() => ctx.terminals.registerBackend(backend), 'ssh-session.backend()'))
    }
    const current = result.aliases.join('\n')
    if (listed === current) return
    listed = current
    section?.()
    section = ctx.systemPrompt.section({ name: 'tool:ssh-session', order: ctx.systemPrompt.getSectionOrder('TOOL_PTY_PANEL'), text: guidance(result.aliases, config.sidebar) })
  }
  sync()
  if (config.hostsRescanMs > 0) {
    const timer = setInterval(() => {
      try {
        sync()
      } catch (error) {
        warn(`cannot refresh the host list (${error?.message ?? error})`)
      }
    }, config.hostsRescanMs)
    timer.unref?.()
    ctx.effect(() => () => clearInterval(timer), 'ssh-session.rescan()')
  }
}
