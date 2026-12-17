/**
 * A local SOCKS5 proxy for tests: optional username/password authentication,
 * CONNECT only, and a resolver that lets a test name a destination the client
 * itself cannot reach. Every requested destination is logged.
 * @module dsh-ssh-session/test/fake-socks
 */
import net from 'node:net'

/** Read a SOCKS5 request from a buffer. @returns the parsed request and the bytes it used, or undefined while incomplete. */
function requestOf(buffer) {
  if (buffer.length < 5) return undefined
  const atyp = buffer[3]
  let host
  let offset
  if (atyp === 1) {
    if (buffer.length < 10) return undefined
    host = [...buffer.subarray(4, 8)].join('.')
    offset = 8
  } else if (atyp === 3) {
    const length = buffer[4]
    if (buffer.length < 5 + length + 2) return undefined
    host = buffer.subarray(5, 5 + length).toString('utf8')
    offset = 5 + length
  } else if (atyp === 4) {
    if (buffer.length < 22) return undefined
    host = buffer.subarray(4, 20).toString('hex')
    offset = 20
  } else {
    return { error: true, used: buffer.length }
  }
  return { atyp, host, port: buffer.readUInt16BE(offset), used: offset + 2 }
}

/**
 * Start one fake SOCKS5 proxy.
 * @param options - `username`/`password` to require authentication, `resolve` to map a
 *   requested hostname to a real address, `replyCode` to refuse CONNECT, and `silent`
 *   to accept a connection without answering it.
 * @returns the listening port, the request log, and an idempotent `close`.
 */
export async function startFakeSocks(options = {}) {
  const { username, password, resolve = (host) => host, replyCode = 0, silent = false } = options
  const log = []
  const sockets = new Set()
  const upstreams = new Set()
  const server = net.createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    if (silent) return
    let buffer = Buffer.alloc(0)
    let stage = 'greeting'
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      if (stage === 'greeting') {
        if (buffer.length < 2 || buffer.length < 2 + buffer[1]) return
        const methods = [...buffer.subarray(2, 2 + buffer[1])]
        buffer = buffer.subarray(2 + buffer[1])
        if (username !== undefined) {
          if (!methods.includes(2)) {
            socket.end(Buffer.from([5, 0xff]))
            return
          }
          socket.write(Buffer.from([5, 2]))
          stage = 'auth'
        } else {
          if (!methods.includes(0)) {
            socket.end(Buffer.from([5, 0xff]))
            return
          }
          socket.write(Buffer.from([5, 0]))
          stage = 'request'
        }
      }
      if (stage === 'auth') {
        if (buffer.length < 2) return
        const userLength = buffer[1]
        if (buffer.length < 2 + userLength + 1) return
        const user = buffer.subarray(2, 2 + userLength).toString('utf8')
        const passwordLength = buffer[2 + userLength]
        if (buffer.length < 2 + userLength + 1 + passwordLength) return
        const secret = buffer.subarray(3 + userLength, 3 + userLength + passwordLength).toString('utf8')
        buffer = buffer.subarray(3 + userLength + passwordLength)
        if (user !== username || secret !== password) {
          socket.end(Buffer.from([1, 1]))
          return
        }
        socket.write(Buffer.from([1, 0]))
        stage = 'request'
      }
      if (stage === 'request') {
        const request = requestOf(buffer)
        if (request === undefined) return
        if (request.error === true) {
          socket.destroy()
          return
        }
        buffer = buffer.subarray(request.used)
        log.push({ atyp: request.atyp, host: request.host, port: request.port })
        if (replyCode !== 0) {
          socket.end(Buffer.from([5, replyCode, 0, 1, 0, 0, 0, 0, 0, 0]))
          return
        }
        stage = 'tunnel'
        socket.removeListener('data', onData)
        const upstream = net.connect(request.port, resolve(request.host))
        upstreams.add(upstream)
        upstream.on('close', () => upstreams.delete(upstream))
        upstream.on('error', () => {
          try { socket.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0])) } catch { // The client is gone.
          }
        })
        upstream.on('connect', () => {
          socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]))
          socket.pipe(upstream).pipe(socket)
        })
      }
    }
    socket.on('data', onData)
  })
  await new Promise((resolveReady) => server.listen(0, '127.0.0.1', resolveReady))
  let closing
  return {
    port: server.address().port,
    log,
    close: () => closing ??= new Promise((resolveClose) => {
      server.close(resolveClose)
      for (const upstream of upstreams) upstream.destroy()
      for (const socket of sockets) socket.destroy()
    }),
  }
}
