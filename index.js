/**
 * dsh-ssh-session: persistent root SSH sessions for the `terminal_*` tools.
 *
 * The plugin registers one `ctx.terminals` backend per alias in the host file.
 * `terminal_open` with type `ssh/<alias>` then opens a session whose remote root
 * shell the Host process holds over @electerm/ssh2, so no local terminal is started and
 * the Session's sandbox mode does not apply. Connection details and passwords
 * stay in the host file; only aliases reach the model.
 *
 * It imports no DSH service package: services arrive through `inject`, and the
 * six tools are the shipped `dsh-tool-terminal` plugin row. The DSH packages it
 * imports are two pure-JavaScript libraries: the Schemastery schema builder,
 * used to declare the live plugin configuration field, and `dsh-home-paths`,
 * which resolves the harness home the way every DSH package does.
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
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expandHomePath } from '@deepseek-ai/dsh-home-paths'
import Schema from '@deepseek-ai/schemastery'
import { SshBackend } from './lib/ssh/backend.js'
import { registerDataRoutes } from './lib/web/data-cleanup.js'
import { registerHostRoutes } from './lib/web/host-editor.js'
import { aliasReader } from './lib/hosts.js'
import { dataDirectory } from './lib/paths.js'
import { createTransferTool } from './lib/transfer/tools.js'

/** Cordis plugin name. */
export const name = 'ssh-session'
/** The terminal registry that receives the backends, the tool registry, the workspace service, and the prompt sections. */
export const inject = ['terminals', 'systemPrompt', 'tools', 'workingDirectory']

/**
 * Fields the Settings tab edits live. Each is volatile in the Config schema, so
 * Cordis hands apply() a reference whose value changes without remounting the
 * plugin; resolveConfig unwraps the references and apply() re-exposes them as
 * getters on the resolved configuration.
 */
const LIVE_DEFAULTS = {
  autoTrustHostKey: false,
  // One send's output and the MOTD of a new session are each bounded by this. A command that
  // prints more is cut to its newest bytes; the model pages the rest with terminal_read, whose
  // scrollback is bounded separately, so nothing is lost. The shipped terminal tool's own result
  // cap is 256 KiB, so a value at or above that leaves the model with no bound at all.
  maxReadBytes: 196_608,
  connectTimeoutMs: 20_000,
  suPromptTimeoutMs: 30_000,
  transferTimeoutMs: 600_000,
  cols: 160,
  rows: 40,
}
const LIVE_FIELDS = Object.keys(LIVE_DEFAULTS)
/** @param field - the live number field. @returns its positive-integer schema. */
const liveInteger = (field) => Schema.natural().min(1).max(Number.MAX_SAFE_INTEGER).default(LIVE_DEFAULTS[field]).volatile()
/**
 * Plugin config schema. These fields are volatile: the plugin's Settings card
 * edits them live, and connections, transfers and new sessions read their
 * current values without restarting the plugin.
 */
export const Config = Schema.object({
  autoTrustHostKey: Schema.boolean().default(LIVE_DEFAULTS.autoTrustHostKey).volatile(),
  maxReadBytes: liveInteger('maxReadBytes'),
  connectTimeoutMs: liveInteger('connectTimeoutMs'),
  suPromptTimeoutMs: liveInteger('suPromptTimeoutMs'),
  transferTimeoutMs: liveInteger('transferTimeoutMs'),
  cols: liveInteger('cols'),
  rows: liveInteger('rows'),
})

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
 * @param options - `env` that locates the data directory; the running process's
 *   by default.
 * @returns the resolved configuration.
 * @throws Error naming the first invalid field.
 */
export function resolveConfig(raw = {}, { env = process.env } = {}) {
  const directory = dataDirectory(env)
  // Cordis hands a volatile Config field to apply() as a stable reference; direct
  // callers and tests pass the plain value. Normalize only for validation/defaults.
  const input = { ...raw }
  for (const field of LIVE_FIELDS) {
    if (typeof raw[field]?.get === 'function') input[field] = raw[field].get()
  }
  const config = {
    hostsFile: join(directory, 'ssh-hosts.json'),
    hostsRescanMs: 0,
    knownHostsFile: join(directory, 'known-hosts.json'),
    hostKeyPolicy: 'tofu',
    approval: 'never',
    promptTailGraceMs: 150,
    idleSilenceMs: 2_000,
    markerIdleMs: 10_000,
    timeoutMs: 30_000,
    scrollbackLines: 2_000,
    scrollbackMaxBytes: 1_048_576,
    promptMarker: true,
    ...LIVE_DEFAULTS,
    ...input,
  }
  for (const field of ['hostsFile', 'knownHostsFile']) {
    if (typeof config[field] !== 'string' || config[field].trim() === '') throw new Error(`ssh-session: ${field} must be a non-empty path`)
  }
  config.hostsFile = resolve(directory, expandHomePath(config.hostsFile))
  config.knownHostsFile = resolve(directory, expandHomePath(config.knownHostsFile))
  if (config.hostKeyPolicy !== 'tofu' && config.hostKeyPolicy !== 'strict') throw new Error('ssh-session: hostKeyPolicy must be "tofu" or "strict"')
  if (typeof config.autoTrustHostKey !== 'boolean') throw new Error('ssh-session: autoTrustHostKey must be a boolean')
  if (config.approval !== 'always' && config.approval !== 'never') throw new Error('ssh-session: approval must be "always" or "never"')
  for (const field of POSITIVE_INTEGERS) {
    if (!Number.isSafeInteger(config[field]) || config[field] < 0 || (field !== 'hostsRescanMs' && config[field] === 0)) {
      throw new Error(`ssh-session: ${field} must be a positive integer`)
    }
  }
  return config
}

/**
 * The fixed guidance the model receives about SSH sessions: only what it cannot
 * learn elsewhere. The terminal tools' own `tool:pty` section says when to use a
 * terminal and how to read an `inferred_idle` or `timeout` result, and the
 * transfer tool describes its own paths and protocol, so none of that is
 * repeated here. The host list comes last: it is the only part that changes
 * while the plugin runs, and a change leaves everything before it in the prompt
 * cacheable.
 * @param aliases - configured host aliases.
 * @returns the guidance text.
 */
function guidance(aliases) {
  const hosts = aliases.length === 0 ? 'none yet' : aliases.map((alias) => `"ssh/${alias}"`).join(', ')
  // The shell's privileges follow the host entry, which the model cannot see: su switches to the
  // root account only on a host with a root password, so both cases are named rather than one promised.
  return 'SSH sessions: terminal_open with type "ssh/<host>" opens a persistent shell on that configured host, '
    + 'as root or, when the host is configured without a root password, as its login account, '
    + 'and every command sent to it runs there without further approval. '
    + 'Connection details and passwords come from the host configuration and are never part of the conversation: do not ask for them, '
    + 'and never type a password into a session. '
    + 'Nothing from the session is shown to the user unless you report it. '
    + 'The cwd argument does not apply to SSH sessions. '
    + 'A user message that mentions "/ssh-<host>" means the configured host "ssh/<host>"; operate on that host. '
    + `Configured hosts: ${hosts}.`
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
 * Ask the person to confirm a changed or unknown host key during a running
 * session or transfer. The built-in approval prompt is used so the request is
 * user-only, cancellable, localized, and recorded in the session's audit log.
 * @param ctx - plugin context.
 * @param agent - the agent whose tool call hit the host key change.
 * @param alias - configured host alias shown to the person.
 * @param error - the host-key refusal with the old and new fingerprints.
 * @param signal - cancellation of the connection attempt.
 * @param toolName - tool that is connecting.
 * @returns whether the person trusted the new key.
 */
async function requestHostKeyTrust(ctx, agent, alias, error, signal, toolName) {
  const approval = ctx.get('approval')
  if (approval === undefined) return false
  const previous = typeof error.previous === 'string' ? error.previous : null
  const presented = typeof error.presented === 'string' ? error.presented : ''
  const target = typeof error.key === 'string' && error.key !== '' ? ` (${error.key})` : ''
  const reason = previous === null
    ? `Trust the SSH host key of "${alias}"${target}? It is not in the trusted list yet. Current fingerprint: ${presented}. Trust it only if this is the host you are connecting to.`
    : `The SSH host key of "${alias}"${target} changed. Recorded fingerprint: ${previous}. Current fingerprint: ${presented}. Trust the new key only if you updated or reinstalled this host.`
  const zhReason = previous === null
    ? `是否信任 SSH 主机 "${alias}"${target} 的主机密钥？它还没有被信任。当前指纹：${presented}。只有确认这是你要连接的主机时才信任。`
    : `SSH 主机 "${alias}"${target} 的主机密钥已经变化。原指纹：${previous}。当前指纹：${presented}。只有在你更新或重装过这台主机时才信任新指纹。`
  const outcome = await approval.request({
    agent,
    toolName,
    reason,
    displayReason: { en: reason, zh: zhReason },
    signal,
  })
  return outcome === 'allowed-once'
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
  // Volatile fields arrive as stable references updated in place by the Loader;
  // expose each current value on every read so connections and transfers follow
  // the setting without remounting the plugin.
  for (const field of LIVE_FIELDS) {
    const reference = raw?.[field]
    if (typeof reference?.get !== 'function') continue
    Object.defineProperty(config, field, {
      configurable: true,
      enumerable: true,
      get: field === 'autoTrustHostKey' ? () => reference.get() === true : () => reference.get(),
    })
  }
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
    confirmHostKey: (agent, alias, error, signal, toolName) => requestHostKeyTrust(ctx, agent, alias, error, signal, toolName),
    ...config.approval === 'always'
      ? { approve: (agent, reason, signal, toolName) => requestApproval(ctx, agent, reason, signal, toolName) }
      : {},
  }
  ctx.effect(() => ctx.tools.register(createTransferTool({
    config,
    workingDirectory: ctx.workingDirectory,
    approve: services.approve,
    confirmHostKey: services.confirmHostKey,
  })), 'ssh-session.tool(file_transfer)')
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
