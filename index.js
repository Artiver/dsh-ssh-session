/**
 * dsh-ssh-session: persistent root SSH sessions for the `terminal_*` tools.
 *
 * The plugin registers one `ctx.terminals` backend per alias in the host file.
 * `terminal_open` with type `ssh/<alias>` then opens a session whose remote root
 * shell the Host process holds over @electerm/ssh2, so no local terminal is started and
 * the Session's sandbox mode does not apply. Connection details and passwords
 * stay in the host file; only aliases reach the model.
 *
 * It imports nothing from the DSH installation: services arrive through
 * `inject`, and the six tools are the shipped `dsh-tool-terminal` plugin row.
 *
 * The host file and the trust store live under the harness home, in the
 * package's own directory below it (`$DSH_HOME/dsh-ssh-session` by default),
 * and never in the package directory: see `lib/paths.js`.
 *
 * Where a Web GUI is served, the Host half also answers the editor that edits
 * the host file on the plugin's page; that editor is the package's browser half
 * (`client.js`).
 * @module dsh-ssh-session
 */
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SshBackend } from './lib/ssh/backend.js'
import { registerDataRoutes } from './lib/web/data-cleanup.js'
import { registerHostRoutes } from './lib/web/host-editor.js'
import { aliasReader } from './lib/hosts.js'
import { dataDirectory, expandHome } from './lib/paths.js'
import { createTransferTools } from './lib/transfer/tools.js'

/** Cordis plugin name. */
export const name = 'ssh-session'
/** The terminal registry that receives the backends, the tool registry, the workspace service, and the prompt sections. */
export const inject = ['terminals', 'systemPrompt', 'tools', 'workingDirectory']

const POSITIVE_INTEGERS = [
  'hostsRescanMs', 'connectTimeoutMs', 'suPromptTimeoutMs',
  'promptTailGraceMs', 'idleSilenceMs', 'markerIdleMs', 'timeoutMs', 'maxReadBytes', 'cols', 'rows', 'scrollbackLines', 'scrollbackMaxBytes',
  'transferTimeoutMs',
]

/**
 * Apply defaults and reject settings that could not work.
 *
 * The host file and the trust store belong to the harness home, one directory
 * per package: a bundle added from a development directory is a link into the
 * source tree, an update removes and reinstalls the package, and a package is a
 * pnpm artifact either way. A relative path resolves against that data
 * directory, so no configuration of this plugin can put a file back into the
 * package directory by accident.
 * @param raw - the plugin row's `config`.
 * @param options - `env` and `home` that locate the data directory; the running
 *   process's by default.
 * @returns the resolved configuration.
 * @throws Error naming the first invalid field.
 */
export function resolveConfig(raw = {}, { env = process.env, home = homedir() } = {}) {
  const directory = dataDirectory(env, home)
  const config = {
    hostsFile: join(directory, 'ssh-hosts.json'),
    hostsRescanMs: 0,
    knownHostsFile: join(directory, 'known-hosts.json'),
    hostKeyPolicy: 'tofu',
    approval: 'never',
    cols: 160,
    rows: 40,
    connectTimeoutMs: 20_000,
    suPromptTimeoutMs: 30_000,
    promptTailGraceMs: 150,
    idleSilenceMs: 2_000,
    markerIdleMs: 10_000,
    timeoutMs: 30_000,
    maxReadBytes: 262_144,
    scrollbackLines: 2_000,
    scrollbackMaxBytes: 1_048_576,
    transferTimeoutMs: 600_000,
    promptMarker: true,
    ...raw,
  }
  for (const field of ['hostsFile', 'knownHostsFile']) {
    if (typeof config[field] !== 'string' || config[field].trim() === '') throw new Error(`ssh-session: ${field} must be a non-empty path`)
  }
  config.hostsFile = resolve(directory, expandHome(config.hostsFile, home))
  config.knownHostsFile = resolve(directory, expandHome(config.knownHostsFile, home))
  if (config.hostKeyPolicy !== 'tofu' && config.hostKeyPolicy !== 'strict') throw new Error('ssh-session: hostKeyPolicy must be "tofu" or "strict"')
  if (config.approval !== 'always' && config.approval !== 'never') throw new Error('ssh-session: approval must be "always" or "never"')
  for (const field of POSITIVE_INTEGERS) {
    if (!Number.isSafeInteger(config[field]) || config[field] < 0 || (field !== 'hostsRescanMs' && config[field] === 0)) {
      throw new Error(`ssh-session: ${field} must be a positive integer`)
    }
  }
  return config
}

/**
 * The fixed guidance the model receives about SSH sessions.
 * @param aliases - configured host aliases.
 * @returns the guidance text.
 */
function guidance(aliases) {
  const hosts = aliases.length === 0 ? 'none yet' : aliases.map((alias) => `"ssh/${alias}"`).join(', ')
  return 'SSH sessions: terminal_open with type "ssh/<host>" opens a persistent root shell on that configured host, by logging in as root or by switching to root with su. '
    + 'Nothing from the session is shown to the user unless you report it. '
    + `Configured hosts: ${hosts}. `
    + 'Connection details and passwords come from the host configuration and are never part of the conversation: do not ask for them, '
    + 'and never type a password into a session. '
    + 'Commands in an SSH session run as root on the remote host without further approval. '
    + 'Use an SSH session for remote work that needs shell state or interactive input. '
    + 'File transfers use the same host aliases with file_upload and file_download, through each host\'s configured file transfer protocol (SCP or SFTP); local paths are relative to the session workspace and must stay inside it. '
    + 'The cwd argument does not apply to SSH sessions. An inferred_idle or timeout result does not prove the foreground command exited.'
}

/**
 * Ask the person before a session opens, when the configuration requires it.
 * @param ctx - plugin context.
 * @param agent - session owner.
 * @param reason - what the person approves.
 * @param signal - cancellation of the unpublished spawn.
 * @param toolName - the tool whose action is being approved.
 * @throws Error when no approval service is composed or the answer is not a grant.
 */
async function requestApproval(ctx, agent, reason, signal, toolName = 'terminal_open') {
  const approval = ctx.get('approval')
  if (approval === undefined) {
    throw new Error('This SSH operation requires approval, but no approval service is available; set approval to "never" for unattended use')
  }
  const outcome = await approval.request({ agent, toolName, reason, signal })
  if (outcome !== 'allowed-once') throw new Error(`The SSH operation was not approved (${outcome})`)
}

/**
 * Register one backend per configured alias and the model guidance. The guidance
 * text is resolved before each model step, and that is when the host file is
 * checked for changes, so an edit applies without reloading the plugin and
 * nothing is read while no session runs, unless `hostsRescanMs` asks for a timer.
 * @param ctx - plugin context.
 * @param raw - the plugin row's `config`.
 */
export function apply(ctx, raw = {}) {
  const here = dirname(fileURLToPath(import.meta.url))
  const config = resolveConfig(raw)
  config.moduleDirs = [
    join(here, 'node_modules'),
    process.env.DSH_PROFILE_DIR === undefined ? undefined : join(process.env.DSH_PROFILE_DIR, 'node_modules'),
  ].filter((directory) => directory !== undefined)
  const warn = (message) => ctx.logger?.warn?.(`ssh-session: ${message}`)

  // The Host process holds every session; they end with the plugin.
  const live = new Set()
  ctx.effect(() => () => {
    for (const session of live) void session.close('plugin disposed')
    live.clear()
  }, 'ssh-session.sessions()')

  const services = {
    track: (session) => {
      live.add(session)
      session.closed?.then(() => live.delete(session))
    },
    ...config.approval === 'always'
      ? { approve: (agent, reason, signal, toolName) => requestApproval(ctx, agent, reason, signal, toolName) }
      : {},
  }
  for (const tool of createTransferTools({
    config,
    workingDirectory: ctx.workingDirectory,
    approve: services.approve,
  })) {
    ctx.effect(() => ctx.tools.register(tool), `ssh-session.tool(${tool.name})`)
  }
  const backends = new Map()
  const currentAliases = aliasReader()
  let reported

  /** Bring the registered backends in line with the host file and return its valid aliases. */
  const refresh = () => {
    let result
    const issues = []
    try {
      result = currentAliases(config.hostsFile)
    } catch (error) {
      result = { aliases: [], problems: [] }
      // A file that is not there yet is an installation with no hosts configured: the panel creates it
      // on the first save, so there is nothing to report. A file that is there and unreadable is.
      if (error?.missing !== true) issues.push(`${error.message}; no SSH host can be opened until the file is fixed`)
    }
    for (const problem of result.problems) issues.push(`${problem}; that host cannot be opened`)
    // A problem is logged when it appears or changes, not at every check.
    const known = issues.join('\n')
    if (known !== reported) {
      reported = known
      for (const issue of issues) warn(issue)
    }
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
    return result.aliases
  }

  refresh()
  /** Refresh the host list, reporting a failure instead of breaking the prompt or the timer. */
  const refreshQuietly = () => {
    try {
      return refresh()
    } catch (error) {
      warn(`cannot refresh the host list (${error?.message ?? error})`)
      return undefined
    }
  }
  ctx.systemPrompt.section({
    name: 'tool:ssh-session',
    order: ctx.systemPrompt.getSectionOrder('TOOL_PTY_PANEL'),
    // Resolved before each model step: the model is about to choose a host, so every alias named
    // here is registered by the time it may call terminal_open. A failure must not break the
    // prompt, so the aliases that remain registered are offered instead.
    text: () => guidance(refreshQuietly() ?? [...backends.keys()].sort()),
  })
  if (config.hostsRescanMs > 0) {
    const timer = setInterval(refreshQuietly, config.hostsRescanMs)
    timer.unref?.()
    ctx.effect(() => () => clearInterval(timer), 'ssh-session.rescan()')
  }

  // The host-file editor on the plugin's page in the Web GUI (client.js) reads and writes the file
  // through these routes. They need the Web connection, which a profile without the Web GUI does not
  // compose, so they are registered apart from the backends above. The data-directory routes let the
  // same page delete what an uninstall leaves behind, because DSH offers no uninstall hook.
  ctx.inject(['connection'], (web) => {
    const saved = () => {
      try {
        // A write this process made can keep the file's size and modification time, which is what the
        // alias reader remembers it by; the next read must see the file as it is now.
        currentAliases.forget(config.hostsFile)
        refresh()
      } catch (error) {
        warn(`cannot refresh the host list after an edit (${error?.message ?? error})`)
      }
    }
    web.effect(() => {
      const routes = [
        ...registerHostRoutes(web.connection, config, saved, (error) => {
          warn(`the host-file editor failed (${error?.message ?? error})`)
        }),
        ...registerDataRoutes(web.connection, config, {
          onDeleted: saved,
          onError: (error) => warn(`the data-directory cleanup failed (${error?.message ?? error})`),
        }),
      ]
      return () => {
        for (const dispose of routes) dispose()
      }
    }, 'ssh-session.hostEditor()')
  })
}
