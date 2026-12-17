/**
 * SOCKS5 tunnel for the SSH client: load the `socks` package, open one CONNECT
 * tunnel, and translate every failure into a fixed, secret-free sentence.
 *
 * The tunnel is handed to `@electerm/ssh2` as its `sock` option, so the SSH
 * handshake runs unchanged over the proxy. The proxy is a trusted hop: it sees
 * the target host and the size of the traffic, but not the SSH plaintext, and
 * the host key is still verified against the target.
 * @module dsh-ssh-session/proxy
 */
import net from 'node:net'
import { createRequire } from 'node:module'
import { join } from 'node:path'

/** npm name of the SOCKS client. */
const SOCKS_MODULE = 'socks'

/** A failure of the proxy hop, already worded for a person and the model. */
export class ProxyError extends Error {
  /** @param message - what failed, without any address, account or password. */
  constructor(message) {
    super(message)
    this.name = 'ProxyError'
  }
}

/**
 * Whether a module load failed because Node could not resolve the specifier at
 * all, as opposed to the module throwing while it loaded.
 * @param error - the error the require or import threw.
 * @returns true when the module is simply not installed.
 */
function notInstalled(error) {
  return error?.code === 'ERR_MODULE_NOT_FOUND' || error?.code === 'MODULE_NOT_FOUND' || error?.code === 'ERR_REQUIRE_ESM'
}

/**
 * The `SocksClient` constructor of a loaded `socks` module, whatever shape the
 * module system gives the CommonJS package.
 * @param module - the loaded module or its exports.
 * @returns the constructor, or undefined when the module is not the SOCKS client.
 */
function socksClientOf(module) {
  for (const candidate of [module?.SocksClient, module?.default?.SocksClient, module?.default]) {
    if (typeof candidate === 'function') return candidate
  }
  return undefined
}

/**
 * Load the SOCKS client from the directories that may hold the plugin's
 * dependencies, then through a bare import.
 * @param directories - `node_modules` directories to try, in order.
 * @returns a module-shaped object whose `SocksClient` opens tunnels.
 * @throws Error explaining how to install the module when none resolves it.
 */
export async function loadSocks(directories = []) {
  for (const directory of directories) {
    if (directory === undefined || directory === '') continue
    const require = createRequire(join(directory, 'package.json'))
    try {
      const loaded = require(SOCKS_MODULE)
      const SocksClient = socksClientOf(loaded)
      if (SocksClient === undefined) throw new Error('the socks module exports no SocksClient class')
      return { SocksClient }
    } catch (error) {
      if (!notInstalled(error)) throw error
      // Try the next directory, then the bare import below.
    }
  }
  try {
    const SocksClient = socksClientOf(await import(SOCKS_MODULE))
    if (SocksClient === undefined) throw new Error('the socks module exports no SocksClient class')
    return { SocksClient }
  } catch (error) {
    if (!notInstalled(error)) throw error
  }
  throw new Error('the socks module is not installed, so a SOCKS5 proxy cannot be opened; extract the complete plugin package, or run "npm install --omit=dev" in the plugin directory')
}

/**
 * Connect the socket to the proxy, with a deadline and cancellation. `once()`
 * cannot be used: destroying the socket on cancellation would leave a promise
 * that waits for a `connect` event that never comes.
 * @param socket - the socket to connect.
 * @param timeoutMs - how long the proxy may take to accept the connection.
 * @param signal - cancellation of the connection attempt.
 * @returns a promise that resolves once the proxy accepted the connection.
 */
function connectSocket(socket, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup()
      socket.destroy()
      reject(new Error('proxy connection timed out'))
    }, timeoutMs)
    timer.unref?.()
    const cleanup = () => {
      clearTimeout(timer)
      socket.removeListener('connect', onConnect)
      socket.removeListener('error', onError)
      signal?.removeEventListener('abort', onAbort)
    }
    const onConnect = () => {
      cleanup()
      resolve()
    }
    const onError = (error) => {
      cleanup()
      reject(error)
    }
    const onAbort = () => {
      cleanup()
      socket.destroy()
      reject(signal.reason)
    }
    socket.once('connect', onConnect)
    socket.once('error', onError)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * The sentence for a proxy failure. The original error is never shown: the
 * SOCKS client keeps the proxy options, including its password, on the error
 * object, and a message is not worth that risk.
 * @param error - the error from `net` or the SOCKS client.
 * @returns a fixed explanation without an address, account or password.
 */
function describeProxyError(error) {
  const message = String(error?.message ?? '')
  const code = String(error?.code ?? '')
  if (/timed out/i.test(message) || code === 'ETIMEDOUT') return 'the SOCKS5 proxy did not answer in time'
  if (/authentication failed/i.test(message)) return 'the SOCKS5 proxy rejected the proxy account or password'
  if (/no accepted auth|unknown authentication|authentication method|auth type/i.test(message)) return 'the SOCKS5 proxy does not accept the configured authentication method'
  if (/invalid Socks5|negotiation error/i.test(message)) return 'the SOCKS5 proxy sent an unexpected answer'
  if (/rejected connection|not allowed|host unreachable|network unreachable|connection refused|ttl expired/i.test(message)) return 'the SOCKS5 proxy could not reach the host'
  if (/socket closed/i.test(message)) return 'the SOCKS5 proxy closed the connection'
  if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|EACCES/i.test(code) || /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH/i.test(message)) return 'cannot connect to the SOCKS5 proxy'
  return 'cannot use the SOCKS5 proxy'
}

/**
 * Open one SOCKS5 CONNECT tunnel to the SSH host. A hostname is sent to the
 * proxy as a domain name, so the proxy resolves it; the SSH client never
 * resolves the target itself.
 * @param SocksClient - the SOCKS client constructor.
 * @param proxy - the validated proxy settings of the host.
 * @param target - the SSH host and port to reach through the proxy.
 * @param options - the deadline of the whole connect and the cancellation signal.
 * @returns the connected tunnel socket, ready for the SSH handshake.
 * @throws ProxyError with a fixed sentence when the proxy refuses or cannot be reached.
 */
export async function openProxyTunnel(SocksClient, proxy, target, { deadline, signal } = {}) {
  signal?.throwIfAborted()
  const end = Number.isFinite(deadline) ? deadline : Date.now() + 20_000
  const remaining = () => Math.max(1, end - Date.now())
  const socket = net.connect({ host: proxy.host, port: proxy.port })
  // An error emitted after a rejection must not become an uncaught exception; the
  // client or the SOCKS handshake reports the failure that matters.
  socket.on('error', () => {})
  let abortHandshake
  try {
    await connectSocket(socket, remaining(), signal)
    // The cancellation of the SOCKS negotiation destroys the socket; the client
    // then reports a closed socket, which the catch below turns into the reason.
    abortHandshake = () => socket.destroy()
    signal?.addEventListener('abort', abortHandshake, { once: true })
    const proxyOptions = { type: 5, host: proxy.host, port: proxy.port }
    if (proxy.username !== undefined) {
      proxyOptions.userId = proxy.username
      proxyOptions.password = proxy.password
    }
    const { socket: tunnel } = await SocksClient.createConnection({
      command: 'connect',
      existing_socket: socket,
      proxy: proxyOptions,
      destination: { host: target.host, port: target.port },
      timeout: remaining(),
    })
    return tunnel
  } catch (error) {
    socket.destroy()
    if (signal?.aborted) throw signal.reason ?? new Error('the proxy hop was cancelled')
    throw new ProxyError(describeProxyError(error))
  } finally {
    if (abortHandshake !== undefined) signal?.removeEventListener('abort', abortHandshake)
  }
}
