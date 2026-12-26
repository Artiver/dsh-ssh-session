/**
 * SSH client helpers: module loading, host-key trust, connection, and
 * secret-free connection errors.
 *
 * The client is `@electerm/ssh2`, a pure-JavaScript fork of `ssh2`: upstream
 * carries an optional native crypto binding behind an `install` script, which
 * makes pnpm ask for build approval and run node-gyp (and fail) on every
 * installation. The fork implements the same API without any install script.
 * @module dsh-ssh-session/ssh/client
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { loadOptional } from '../module-loader.js'
import { ProxyError, loadSocks, openProxyTunnel } from './proxy.js'

/** Prompt marker installed in the remote shell; not a standard OSC, so terminals ignore it. */
export const MARKER = '\u001b]3008;'
/**
 * Typed once after the root shell starts; bash and zsh then print the marker before every prompt.
 * In bash the closing brace of a function body must follow a semicolon or a newline; without it the
 * line is incomplete and an interactive shell waits at its continuation prompt.
 */
export const MARKER_SETUP = ' export PROMPT_COMMAND=\'printf "\\033]3008;\\007"\'"${PROMPT_COMMAND:+;$PROMPT_COMMAND}"; precmd() { printf "\\033]3008;\\007"; }'
/** Matches the end of the output while `su` waits for the root password. */
export const DEFAULT_SU_PROMPT = '(?:password|密码)[^\\r\\n]*[:：]\\s*$'
/** Text `su` prints when the root password was wrong. */
export const AUTH_FAILURE = /authentication failure|incorrect password|sorry, try again|密码不正确|认证失败/i
/** Text that shows the host has no usable `su`. */
export const UNAVAILABLE = /su: (?:not found|command not found)|\/su: not found/i

/**
 * npm names of the SSH client, in the order loading tries them. The fork comes
 * first; plain `ssh2` stays as a fallback for a development checkout whose
 * `node_modules` predates the switch.
 */
const SSH_MODULES = ['@electerm/ssh2', 'ssh2']

/**
 * Load the SSH client: through CommonJS `require` from each directory named by
 * the caller, then through a bare import, so a loader that synthesizes ESM
 * named exports from the CommonJS package cannot change the constructor.
 * @param directories - `node_modules` directories that may hold the client, in order.
 * @returns a module-shaped object whose `Client` is the SSH client constructor.
 * @throws Error explaining how to install the module when none resolves it.
 */
export async function loadSsh2(directories = []) {
  return loadOptional({
    directories,
    specifiers: SSH_MODULES,
    exportName: 'Client',
    missing: 'the @electerm/ssh2 module is not installed or exports no Client constructor; extract the complete plugin package, or run "npm install --omit=dev" in the plugin directory',
  })
}

/** @param blob - raw host key. @returns the OpenSSH-style SHA256 fingerprint. */
export function fingerprint(blob) {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`
}

/**
 * Create the synchronous host-key verifier the SSH client calls during the handshake.
 * @param file - JSON record of accepted fingerprints by `host:port`.
 * @param strict - reject unknown hosts instead of trusting them on first use.
 * @param key - `host:port` of the target.
 * @param rejected - set to true when the verifier refuses the key.
 * @returns the verifier.
 */
export function createHostVerifier(file, strict, key, rejected) {
  let accepted = false
  return (blob) => {
    if (accepted) return true
    const shown = fingerprint(blob)
    let known = {}
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) known = parsed
    } catch {
      // An absent or unreadable trust file means that no host is known yet.
    }
    const recorded = known[key]
    if (recorded === shown) return true
    if (recorded !== undefined || strict) {
      rejected.value = true
      return false
    }
    known[key] = shown
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      const temporary = `${file}.${process.pid}.tmp`
      writeFileSync(temporary, `${JSON.stringify(known, null, 2)}\n`, { mode: 0o600 })
      renameSync(temporary, file)
    } catch {
      rejected.value = true
      return false
    }
    accepted = true
    return true
  }
}

/**
 * Describe a connection failure without echoing any credential.
 * @param error - the error the SSH client reported.
 * @param rejectedKey - whether the trust check refused the host key.
 * @returns a secret-free explanation.
 */
export function describeConnectError(error, rejectedKey) {
  if (rejectedKey.value) return 'the host key is not trusted: it changed since it was first accepted, or the trust policy is strict'
  const level = typeof error?.level === 'string' ? error.level : ''
  if (level === 'client-authentication') return 'the host rejected the login account or password'
  if (level === 'client-timeout') return 'the connection timed out'
  return `cannot connect to the host (${String(error?.message ?? error).slice(0, 200)})`
}

/** End a connection; one that is already gone stays so. @param client - the connected client. */
export function endConnection(client) {
  try { client.end() } catch { // The connection is already gone.
  }
}

/**
 * Open one SSH connection.
 * @param Client - the SSH client class.
 * @param target - host, port, username and password.
 * @param options - handshake deadline, trust file, trust policy, the object that
 *   records a refused key, and a tunneled socket to run the handshake over.
 * @returns the connected client.
 * @throws Error when the handshake fails.
 */
export function openConnection(Client, target, options) {
  return new Promise((resolve, reject) => {
    const client = new Client()
    client.on('error', reject)
    client.once('ready', () => resolve(client))
    const connection = {
      host: target.host,
      port: target.port,
      username: target.username,
      password: target.password,
      readyTimeout: options.timeoutMs,
      keepaliveInterval: 15_000,
      keepaliveCountMax: 3,
      hostVerifier: createHostVerifier(options.trustFile, options.strict, `${target.host}:${target.port}`, options.rejectedKey),
    }
    // A tunneled socket replaces the client's own TCP connection; the SSH handshake still
    // verifies the host key of the target, and the host and port only name that target.
    if (options.sock !== undefined) connection.sock = options.sock
    client.connect(connection)
  })
}

/**
 * Connect to a configured host.
 *
 * The SSH client and, for a host with a proxy, the SOCKS client are loaded
 * here from the directories the configuration names. A terminal session and a
 * file transfer both arrive at this function, so neither keeps a copy of that
 * search or of the trust settings.
 * @param config - resolved plugin configuration: where the modules are loaded
 *   from, the trust file, the trust policy and the connect deadline.
 * @param entry - the validated host entry.
 * @param signal - cancellation of the unpublished connection.
 * @returns the connected client.
 * @throws Error with a secret-free explanation when a handshake fails.
 */
export async function connectEntry(config, entry, signal) {
  const { Client } = await loadSsh2(config.moduleDirs)
  const SocksClient = entry.proxy === undefined ? undefined : (await loadSocks(config.moduleDirs)).SocksClient
  const rejectedKey = { value: false }
  const deadline = Date.now() + config.connectTimeoutMs
  let sock
  let abortHandshake
  if (entry.proxy !== undefined && typeof SocksClient !== 'function') {
    throw new Error('the socks module is not installed, so the SOCKS5 proxy cannot be used')
  }
  try {
    if (entry.proxy !== undefined) {
      sock = await openProxyTunnel(SocksClient, entry.proxy, entry, { deadline, signal })
    }
    signal?.throwIfAborted()
    // A cancelled spawn must not keep waiting for a handshake over a tunnel that no one will use.
    if (sock !== undefined) {
      abortHandshake = () => sock.destroy()
      signal?.addEventListener('abort', abortHandshake, { once: true })
    }
    return await openConnection(Client, entry, {
      trustFile: config.knownHostsFile,
      strict: config.hostKeyPolicy === 'strict',
      rejectedKey,
      sock,
      timeoutMs: Math.max(1, deadline - Date.now()),
    })
  } catch (error) {
    sock?.destroy()
    if (signal?.aborted) throw signal.reason ?? new Error('the SSH connection was cancelled')
    // A proxy failure is already worded for the reader; an SSH failure is classified here.
    if (error instanceof ProxyError) throw error
    throw new Error(describeConnectError(error, rejectedKey))
  } finally {
    if (abortHandshake !== undefined) signal?.removeEventListener('abort', abortHandshake)
  }
}
