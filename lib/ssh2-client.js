/**
 * ssh2 connection helpers shared by the in-process sessions and the sidebar
 * bridge process: module loading, host-key trust, connection through an
 * optional jump host, and secret-free connection errors.
 * @module dsh-ssh-session/ssh2-client
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, dirname, join } from 'node:path'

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
 * Load ssh2: a bare import first, then each directory named by the caller.
 * @param directories - `node_modules` directories that may hold ssh2, in order.
 * @returns the ssh2 module.
 * @throws Error explaining how to install the module when none resolves it.
 */
export async function loadSsh2(directories = []) {
  try {
    return await import('ssh2')
  } catch {
    // The plugin directory may hold no node_modules; the caller names other locations.
  }
  for (const directory of directories) {
    if (directory === undefined || directory === '') continue
    try {
      return createRequire(join(directory, 'package.json'))('ssh2')
    } catch {
      // Try the next directory.
    }
  }
  throw new Error('the ssh2 module is not installed; extract the complete plugin package, or run "npm install --omit=dev" in the plugin directory')
}

/** @param directories - directories joined with the platform path list separator. @returns them as a list. */
export function splitDirectories(value) {
  return (value ?? '').split(delimiter)
}

/** @param blob - raw host key. @returns the OpenSSH-style SHA256 fingerprint. */
export function fingerprint(blob) {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`
}

/**
 * Create the synchronous host-key verifier ssh2 calls during the handshake.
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
 * @param error - the error ssh2 reported.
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

/**
 * Open one SSH connection.
 * @param Client - the ssh2 client class.
 * @param target - host, port, username and password; `key` is the trust-store entry.
 * @param timeoutMs - handshake deadline.
 * @param sock - an existing stream to run the connection over, for a jump host.
 * @param options - trust file, trust policy and the object that records a refused key.
 * @returns the connected client.
 * @throws Error when the handshake fails.
 */
export function openConnection(Client, target, timeoutMs, sock, options) {
  return new Promise((resolve, reject) => {
    const client = new Client()
    client.on('error', reject)
    client.once('ready', () => resolve(client))
    client.connect({
      host: target.host,
      port: target.port,
      username: target.username,
      password: target.password,
      readyTimeout: timeoutMs,
      keepaliveInterval: 15_000,
      keepaliveCountMax: 3,
      hostVerifier: createHostVerifier(options.trustFile, options.strict, `${target.host}:${target.port}`, options.rejectedKey),
      ...sock === undefined ? {} : { sock },
    })
  })
}

/**
 * Connect to a host, through its jump host when it has one.
 * @param Client - the ssh2 client class.
 * @param entry - the target host entry.
 * @param jump - the validated jump host entry, or undefined.
 * @param options - trust file and trust policy.
 * @returns every opened client, the last of which reaches the target.
 * @throws Error with a secret-free explanation when a handshake fails.
 */
export async function connectChain(Client, entry, jump, options) {
  const chain = []
  const rejectedKey = { value: false }
  try {
    if (jump === undefined) {
      chain.push(await openConnection(Client, entry, options.timeoutMs, undefined, { ...options, rejectedKey }))
    } else {
      const first = await openConnection(Client, jump, options.timeoutMs, undefined, { ...options, rejectedKey })
      chain.push(first)
      const stream = await new Promise((resolve, reject) => {
        first.forwardOut('127.0.0.1', 0, entry.host, entry.port, (error, forwarded) => error ? reject(error) : resolve(forwarded))
      })
      chain.push(await openConnection(Client, entry, options.timeoutMs, stream, { ...options, rejectedKey }))
    }
    return chain
  } catch (error) {
    for (const client of chain) {
      try { client.end() } catch { // The connection is already gone.
      }
    }
    throw new Error(describeConnectError(error, rejectedKey))
  }
}
