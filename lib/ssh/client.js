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
 * @param rejected - set to true when the verifier refuses the key; it also receives
 *   why the key was refused and the fingerprints involved, for the editor to offer
 *   an explicit trust decision.
 * @param autoTrust - accept and record every presented key, including a changed
 *   one and an unknown host under `strict`.
 * @returns the verifier.
 */
export function createHostVerifier(file, strict, key, rejected, autoTrust = false) {
  let accepted = false
  return (blob) => {
    if (accepted) return true
    const shown = fingerprint(blob)
    const known = readKnownHosts(file)
    const recorded = known[key]
    if (recorded === shown) return true
    if (autoTrust) {
      known[key] = shown
      try {
        writeKnownHosts(file, known)
      } catch {
        rejected.value = true
        rejected.reason = 'unwritable'
        rejected.key = key
        rejected.presented = shown
        return false
      }
      accepted = true
      return true
    }
    if (recorded !== undefined) {
      rejected.value = true
      rejected.reason = 'changed'
      rejected.key = key
      rejected.recorded = recorded
      rejected.presented = shown
      return false
    }
    if (strict) {
      rejected.value = true
      rejected.reason = 'unknown'
      rejected.key = key
      rejected.presented = shown
      return false
    }
    known[key] = shown
    try {
      writeKnownHosts(file, known)
    } catch {
      rejected.value = true
      rejected.reason = 'unwritable'
      rejected.key = key
      rejected.presented = shown
      return false
    }
    accepted = true
    return true
  }
}

/**
 * Read the trust file. An absent or malformed file means no host is known yet.
 * @param file - JSON record of accepted fingerprints by `host:port`.
 * @returns the recorded fingerprints.
 */
function readKnownHosts(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch {
    // An absent or unreadable trust file means that no host is known yet.
  }
  return {}
}

/**
 * Write the trust file through a temporary file in the same directory, so a
 * failed write leaves the previous records as they were.
 * @param file - JSON record of accepted fingerprints by `host:port`.
 * @param known - the complete record to write.
 */
function writeKnownHosts(file, known) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify(known, null, 2)}\n`, { mode: 0o600 })
  renameSync(temporary, file)
}

/** A fingerprint has the OpenSSH SHA-256 form this module records. */
const FINGERPRINT = /^SHA256:[A-Za-z0-9+/]+$/

/**
 * Explicitly trust a host key, replacing the recorded one only when it is still
 * the fingerprint the connection test refused. This makes a host update
 * recoverable from the editor without letting a race overwrite a key the
 * person has not seen.
 * @param file - JSON record of accepted fingerprints by `host:port`.
 * @param key - `host:port` of the target.
 * @param presented - the fingerprint the host presented.
 * @param previous - the fingerprint recorded before, or null for a host that had none.
 * @returns `{ key, previous, fingerprint }` after the record is written.
 * @throws Error with code `invalid` for a malformed request, `conflict` when the
 *   recorded key is no longer the one that was reviewed, or the file system error
 *   when the trust file cannot be written.
 */
export function trustHostKey(file, key, presented, previous = null) {
  if (typeof key !== 'string' || key === '' || typeof presented !== 'string' || !FINGERPRINT.test(presented)) {
    throw Object.assign(new Error('invalid host key record'), { code: 'invalid' })
  }
  const known = readKnownHosts(file)
  const recorded = recordedValue(known, key)
  // A repeated confirmation of the same key is harmless and leaves the file alone.
  if (recorded === presented) return { key, previous: recorded, fingerprint: presented }
  if (recorded !== previous) {
    throw Object.assign(new Error('the recorded host key is not the one that was reviewed'), { code: 'conflict' })
  }
  known[key] = presented
  writeKnownHosts(file, known)
  return { key, previous: recorded, fingerprint: presented }
}

/** @param known - trust records. @param key - `host:port`. @returns the recorded fingerprint, or null. */
function recordedValue(known, key) {
  return Object.hasOwn(known, key) ? known[key] : null
}

/**
 * A host-key refusal. Its message is free of credentials; the structured fields
 * let the editor show the two fingerprints and offer an explicit trust action.
 */
export class HostKeyError extends Error {
  /**
   * @param message - secret-free explanation for the model and the editor.
   * @param details - why the key was refused, the trust record key and fingerprints.
   */
  constructor(message, details = {}) {
    super(message)
    this.name = 'HostKeyError'
    this.reason = details.reason
    this.key = details.key
    this.previous = details.previous
    this.presented = details.presented
    if (details.reason === 'changed') this.code = 'host-key-changed'
    else if (details.reason === 'unknown') this.code = 'host-key-unknown'
    else this.code = 'host-key-untrusted'
  }
}

/**
 * Describe a connection failure without echoing any credential.
 * @param error - the error the SSH client reported.
 * @param rejectedKey - whether the trust check refused the host key.
 * @returns a secret-free explanation.
 */
export function describeConnectError(error, rejectedKey) {
  if (rejectedKey.value) {
    const base = 'the host key is not trusted: it changed since it was first accepted, or the trust policy is strict'
    if (rejectedKey.reason === 'changed' || rejectedKey.reason === 'unknown') {
      return `${base}; test the host in the SSH hosts panel to review and trust the new key`
    }
    return base
  }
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
      hostVerifier: createHostVerifier(
        options.trustFile,
        options.strict,
        `${target.host}:${target.port}`,
        options.rejectedKey,
        options.autoTrust === true,
      ),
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
 * @param options - optional callbacks for unpublished setup; `confirmHostKey`
 *   asks the person to confirm a changed or unknown host key and resolves true
 *   when the connection may be retried.
 * @returns the connected client.
 * @throws Error with a secret-free explanation when a handshake fails.
 */
export async function connectEntry(config, entry, signal, options = {}) {
  const { Client } = await loadSsh2(config.moduleDirs)
  const SocksClient = entry.proxy === undefined ? undefined : (await loadSocks(config.moduleDirs)).SocksClient
  if (entry.proxy !== undefined && typeof SocksClient !== 'function') {
    throw new Error('the socks module is not installed, so the SOCKS5 proxy cannot be used')
  }
  let prompted = false
  for (;;) {
    const rejectedKey = { value: false }
    // A changed host key may wait for a person to confirm it; the handshake's own
    // deadline starts when the next network attempt starts, not while they decide.
    const deadline = Date.now() + config.connectTimeoutMs
    let sock
    let abortHandshake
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
        autoTrust: config.autoTrustHostKey === true,
        rejectedKey,
        sock,
        timeoutMs: Math.max(1, deadline - Date.now()),
      })
    } catch (error) {
      sock?.destroy()
      if (signal?.aborted) throw signal.reason ?? new Error('the SSH connection was cancelled')
      // A proxy failure is already worded for the reader; an SSH failure is classified here.
      if (error instanceof ProxyError) throw error
      if (rejectedKey.value) {
        const details = {
          reason: rejectedKey.reason,
          key: rejectedKey.key,
          previous: rejectedKey.recorded,
          presented: rejectedKey.presented,
        }
        const keyError = new HostKeyError(describeConnectError(error, rejectedKey), details)
        if (!prompted && (keyError.code === 'host-key-changed' || keyError.code === 'host-key-unknown')
          && typeof options.confirmHostKey === 'function') {
          prompted = true
          const confirmed = await options.confirmHostKey(keyError, signal)
          signal?.throwIfAborted()
          if (confirmed === true) {
            try {
              trustHostKey(config.knownHostsFile, keyError.key, keyError.presented, keyError.previous ?? null)
            } catch (trustError) {
              if (trustError?.code === 'conflict') {
                throw new HostKeyError('the host key changed again while it was being confirmed; try again', details)
              }
              throw new Error(`cannot save the trusted host key (${trustError?.code ?? 'write error'})`)
            }
            continue
          }
          throw new HostKeyError('the host key is not trusted: the new key was not confirmed; trust it in the SSH hosts panel to connect', details)
        }
        throw keyError
      }
      throw new Error(describeConnectError(error, rejectedKey))
    } finally {
      if (abortHandshake !== undefined) signal?.removeEventListener('abort', abortHandshake)
    }
  }
}
