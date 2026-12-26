/**
 * Tests of the SOCKS5 tunnel: loading the client, plain and authenticated
 * tunnels, and failure sentences that never carry a proxy credential.
 * @module dsh-ssh-session/test/proxy
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import net from 'node:net'
import { ProxyError, loadSocks, openProxyTunnel } from '../lib/ssh/proxy.js'
import { ssh2Directory } from './fake-host.mjs'
import { startFakeSocks } from './fake-socks.mjs'

/** A TCP server that echoes what it receives. */
async function startEcho() {
  const sockets = new Set()
  const server = net.createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    socket.pipe(socket)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: server.address().port,
    close: () => new Promise((resolve) => {
      server.close(resolve)
      for (const socket of sockets) socket.destroy()
    }),
  }
}

/** A port with nothing listening on it. */
async function unusedPort() {
  const server = net.createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return port
}

/** Open one tunnel through a fake proxy, with the test's default deadline. */
async function tunnelTo(proxy, target, options = {}) {
  const { SocksClient } = await loadSocks([ssh2Directory()])
  return openProxyTunnel(SocksClient, { host: '127.0.0.1', port: proxy.port }, target, { deadline: Date.now() + 5_000, ...options })
}

test('the SOCKS client loads from a node_modules directory', async () => {
  const { SocksClient } = await loadSocks([ssh2Directory()])
  assert.equal(typeof SocksClient, 'function')
})

test('an unauthenticated tunnel carries bytes to a hostname the proxy resolves', async (t) => {
  const echo = await startEcho()
  t.after(echo.close)
  const proxy = await startFakeSocks({ resolve: () => '127.0.0.1' })
  t.after(proxy.close)

  const tunnel = await tunnelTo(proxy, { host: 'echo.test', port: echo.port })
  t.after(() => tunnel.destroy())
  const received = once(tunnel, 'data')
  tunnel.write('hello')
  const [chunk] = await received
  assert.equal(chunk.toString('utf8'), 'hello')
  // The destination went to the proxy as a domain name, not as a locally resolved address.
  assert.deepEqual(proxy.log, [{ atyp: 3, host: 'echo.test', port: echo.port }])
})

test('a username and password authenticate the tunnel', async (t) => {
  const echo = await startEcho()
  t.after(echo.close)
  const proxy = await startFakeSocks({ username: 'proxy-user', password: 'proxy-secret', resolve: () => '127.0.0.1' })
  t.after(proxy.close)

  const { SocksClient } = await loadSocks([ssh2Directory()])
  const authenticated = await openProxyTunnel(
    SocksClient,
    { type: 'socks5', host: '127.0.0.1', port: proxy.port, username: 'proxy-user', password: 'proxy-secret' },
    { host: 'echo.test', port: echo.port },
    { deadline: Date.now() + 5_000 },
  )
  t.after(() => authenticated.destroy())
  const received = once(authenticated, 'data')
  authenticated.write('auth')
  const [chunk] = await received
  assert.equal(chunk.toString('utf8'), 'auth')
  assert.deepEqual(proxy.log, [{ atyp: 3, host: 'echo.test', port: echo.port }])
})

test('a rejected proxy account is reported without the password', async (t) => {
  const proxy = await startFakeSocks({ username: 'proxy-user', password: 'proxy-secret', resolve: () => '127.0.0.1' })
  t.after(proxy.close)
  const { SocksClient } = await loadSocks([ssh2Directory()])

  await assert.rejects(
    openProxyTunnel(
      SocksClient,
      { type: 'socks5', host: '127.0.0.1', port: proxy.port, username: 'proxy-user', password: 'wrong-secret' },
      { host: 'echo.test', port: 22 },
      { deadline: Date.now() + 5_000 },
    ),
    (error) => {
      assert.ok(error instanceof ProxyError)
      assert.equal(error.message, 'the SOCKS5 proxy rejected the proxy account or password')
      assert.ok(!error.message.includes('wrong-secret'))
      return true
    },
  )
})

test('a proxy that refuses CONNECT is reported without an address', async (t) => {
  const proxy = await startFakeSocks({ replyCode: 5 })
  t.after(proxy.close)
  await assert.rejects(tunnelTo(proxy, { host: 'blocked.test', port: 22 }), (error) => {
    assert.ok(error instanceof ProxyError)
    assert.equal(error.message, 'the SOCKS5 proxy could not reach the host')
    assert.ok(!error.message.includes('blocked.test'))
    return true
  })
})

test('a proxy that is not listening is reported as unreachable', async () => {
  const port = await unusedPort()
  const { SocksClient } = await loadSocks([ssh2Directory()])
  await assert.rejects(
    openProxyTunnel(SocksClient, { host: '127.0.0.1', port }, { host: 'nas.test', port: 22 }, { deadline: Date.now() + 5_000 }),
    (error) => {
      assert.ok(error instanceof ProxyError)
      assert.equal(error.message, 'cannot connect to the SOCKS5 proxy')
      return true
    },
  )
})

test('cancelling a proxy hop rejects with the abort reason', async (t) => {
  const proxy = await startFakeSocks({ silent: true })
  t.after(proxy.close)
  const { SocksClient } = await loadSocks([ssh2Directory()])
  const stop = new AbortController()
  const pending = openProxyTunnel(
    SocksClient,
    { host: '127.0.0.1', port: proxy.port },
    { host: 'nas.test', port: 22 },
    { deadline: Date.now() + 5_000, signal: stop.signal },
  )
  setTimeout(() => stop.abort(), 30)
  await assert.rejects(pending, (error) => {
    assert.equal(error.name, 'AbortError')
    return true
  })
})

test('a proxy that never answers is reported as timed out', async (t) => {
  const proxy = await startFakeSocks({ silent: true })
  t.after(proxy.close)
  await assert.rejects(tunnelTo(proxy, { host: 'nas.test', port: 22 }, { deadline: Date.now() + 200 }), (error) => {
    assert.ok(error instanceof ProxyError)
    assert.equal(error.message, 'the SOCKS5 proxy did not answer in time')
    return true
  })
})
