/**
 * In-process SSH session: one SSH2 PTY channel to a remote root shell, behind
 * the terminal registry. The Host process holds the connection, so no local
 * terminal is started and the Session's local sandbox mode plays no part.
 * @module dsh-ssh-session/ssh/session
 */
import { StringDecoder } from 'node:string_decoder'
import { AUTH_FAILURE, DEFAULT_SU_PROMPT, MARKER, MARKER_SETUP, UNAVAILABLE, connectEntry, endConnection } from './client.js'

const CSI = /\u001b\[[0-?]*[ -/]*[@-~]/g
const OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g
const DEFAULT_READ_LINES = 500
/**
 * The most of a new session's startup output that is shown to the model. What it needs from
 * the startup is the prompt; a long login banner before it stays in the scrollback, where
 * terminal_read pages it, instead of being spent on tokens every time a session opens.
 */
const MOTD_MAX_BYTES = 2_048

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** @returns the monotonic clock used for every silence and deadline comparison. */
const now = () => performance.now()

/**
 * A setup failure whose explanation is already worded for the model and free of
 * secrets. The connection wrapper passes it through unchanged; any other error
 * is classified by the step that failed.
 */
class SessionStartError extends Error {
  /** @param message - what went wrong, without any credential. */
  constructor(message) {
    super(message)
    this.name = 'SessionStartError'
  }
}

/**
 * Keep the newest UTF-8 bytes of text without splitting a code point.
 * @param text - complete text.
 * @param maxBytes - byte bound.
 * @returns the kept suffix and whether anything was dropped.
 */
export function tailBytes(text, maxBytes) {
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length <= maxBytes) return { text, truncated: false }
  let start = bytes.length - maxBytes
  while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start += 1
  return { text: bytes.subarray(start).toString('utf8'), truncated: true }
}

/**
 * Remove control sequences and carriage returns, so the model receives printable text.
 * @param text - raw terminal output.
 * @returns the printable text.
 */
export function printable(text) {
  return text.replace(OSC, '').replace(CSI, '').replaceAll('\r', '')
}

/**
 * Hold back a control sequence that a chunk cut in half, so it is removed whole with the next chunk.
 * @param raw - output ending at a chunk boundary.
 * @returns the text that is safe to project and the sequence to carry over.
 */
export function holdIncomplete(raw) {
  const start = raw.lastIndexOf('\u001b')
  if (start < 0 || raw.length - start > 32) return { text: raw, carry: '' }
  const tail = raw.slice(start)
  const complete = tail.startsWith('\u001b[') ? /[@-~]/.test(tail.slice(1)) : tail.includes('\u0007') || tail.includes('\u001b\\')
  return complete ? { text: raw, carry: '' } : { text: raw.slice(0, start), carry: tail }
}

/** One send: writes the input, then waits for a remote prompt, silence, the deadline or the end of the session. */
class ChannelSend {
  constructor(session, request) {
    this.session = session
    this.buffer = ''
    this.unread = 0
    this.finished = false
    this.cancelRequested = false
    this.writeIssued = false
    this.promptAt = undefined
    const abort = () => { this.cancel() }
    request.signal?.addEventListener('abort', abort, { once: true })
    this.done = this.run(request).finally(() => {
      this.finished = true
      request.signal?.removeEventListener('abort', abort)
      if (session.active === this) session.active = undefined
    })
  }

  /** @returns the output produced since the previous call, for background jobs. */
  readOutput() {
    const text = tailBytes(this.buffer.slice(this.unread), this.session.options.maxReadBytes)
    this.unread = this.buffer.length
    return { delta: text.text, truncated: text.truncated }
  }

  /** @returns false once the send settled; otherwise requests an interrupt of the command it started. */
  cancel() {
    if (this.finished) return false
    if (!this.cancelRequested) {
      this.cancelRequested = true
      if (this.writeIssued) this.session.interrupt()
    }
    return true
  }

  async run(request) {
    const { session } = this
    const { options } = session
    const partialAtStart = session.partial
    const input = `${request.text}${request.submit ? '\r' : ''}`
    if (input.length > 0 && !this.cancelRequested) {
      this.writeIssued = true
      session.channel.write(input)
    }
    const startedAt = now()
    const idleMs = session.marker ? options.markerIdleMs : options.idleSilenceMs
    for (;;) {
      if (request.signal?.aborted || session.exit !== undefined) return this.settle(partialAtStart)
      const time = now()
      const lastChange = Math.max(startedAt, session.lastOutput)
      if (time - startedAt >= options.timeoutMs) return this.settle(partialAtStart, 'timeout')
      if (this.promptAt !== undefined && time - Math.max(this.promptAt, lastChange) >= options.promptTailGraceMs) {
        return this.settle(partialAtStart, 'stdin_read')
      }
      if (this.promptAt === undefined && time - lastChange >= idleMs) return this.settle(partialAtStart, 'inferred_idle')
      await sleep(Math.min(40, options.promptTailGraceMs))
    }
  }

  settle(partialAtStart, waitReason = 'session_exit') {
    this.finished = true
    // The prompt that ends a command is an unterminated line; an unchanged partial line belongs to earlier output.
    const prompt = this.session.partial === partialAtStart ? '' : this.session.partial
    const bounded = tailBytes(`${this.buffer}${prompt}`, this.session.options.maxReadBytes)
    return { viewport: bounded.text, waitReason, sessionStatus: this.session.status(), truncated: bounded.truncated }
  }
}

/**
 * Registry session over one remote PTY channel. Output is kept as bounded printable lines;
 * a prompt marker in the stream, when the remote shell supports it, ends a send exactly.
 * @implements {import('@deepseek-ai/dsh-terminal').TerminalBackendSession}
 */
export class ChannelSession {
  /**
   * @param channel - the PTY channel running the root shell.
   * @param client - the SSH client that owns the channel.
   * @param options - send timings and byte bounds.
   */
  constructor(channel, client, options) {
    this.channel = channel
    this.client = client
    this.options = options
    this.decoder = new StringDecoder('utf8')
    this.carry = ''
    this.scanTail = ''
    this.lines = []
    this.bytes = 0
    this.evicted = false
    this.partial = ''
    this.active = undefined
    this.closing = false
    this.exit = undefined
    this.prompts = 0
    this.marker = false
    this.hidden = undefined
    this.login = undefined
    this.lastOutput = now()
    this.motd = ''
    /** Resolves once the remote session has ended, so an owner can stop tracking the session. */
    this.closed = new Promise((resolve) => { this.resolveClosed = resolve })
    channel.on('data', (chunk) => { this.onData(chunk) })
    channel.once('close', (code) => { this.onClose(code) })
    channel.once('error', () => { this.onClose(undefined) })
    client.on('error', () => { this.onClose(undefined) })
  }

  /** @returns the retained output as text, newest bytes first dropped by the read bound. */
  text() {
    return tailBytes(`${this.lines.join('\n')}${this.lines.length > 0 && this.partial !== '' ? '\n' : ''}${this.partial}`, this.options.maxReadBytes).text
  }

  onData(chunk) {
    const raw = this.carry + this.decoder.write(chunk)
    const held = holdIncomplete(raw)
    this.carry = held.carry
    this.lastOutput = now()
    const scan = this.scanTail + held.text
    this.scanTail = scan.slice(-16)
    if (scan.includes(MARKER)) {
      this.prompts += 1
      if (this.active !== undefined) this.active.promptAt ??= this.lastOutput
    }
    const text = printable(held.text)
    if (this.login !== undefined) this.onLogin(text)
    if (text.length > 0) this.append(text)
  }

  /** Watch the `su` password prompt and its failures until the root shell is quiet. */
  onLogin(text) {
    const login = this.login
    login.pre = (login.pre + text).slice(-16_384)
    if (AUTH_FAILURE.test(login.pre)) {
      login.failure = 'su rejected the root password'
    } else if (UNAVAILABLE.test(login.pre)) {
      login.failure = 'su is not available on the host'
    } else if (login.answered && login.prompt.test(login.pre)) {
      login.failure = 'su asked for the root password again, so it rejected the password'
    } else if (!login.answered && login.prompt.test(login.pre)) {
      // The password is written once, while su has turned terminal echo off.
      login.answered = true
      login.pre = ''
      this.channel.write(`${login.password}\n`)
    }
  }

  append(text) {
    const parts = `${this.partial}${text}`.split('\n')
    this.partial = parts.pop()
    for (const line of parts) this.pushLine(line)
  }

  pushLine(line) {
    if (this.hidden !== undefined && line.includes(this.hidden)) return
    this.lines.push(line)
    this.bytes += Buffer.byteLength(line, 'utf8') + 1
    while (this.lines.length > this.options.scrollbackLines || this.bytes > this.options.scrollbackMaxBytes) {
      const dropped = this.lines.shift()
      this.bytes -= Buffer.byteLength(dropped, 'utf8') + 1
      this.evicted = true
    }
    if (this.active !== undefined && !this.active.finished) this.active.buffer += `${line}\n`
  }

  /** Interrupt the remote foreground process the way a Ctrl-C key would. */
  interrupt() {
    this.channel.write('\x03')
  }

  startSend(request) {
    if (this.closing) throw new Error('SSH session is closing')
    if (this.status().kind === 'exited') throw new Error('The SSH session has ended')
    if (this.active !== undefined) throw new Error('The SSH session already has an active send')
    if (request.signal?.aborted === true) throw new Error('The SSH send was aborted before it was written')
    const send = new ChannelSend(this, request)
    this.active = send
    return send
  }

  read(request) {
    const offset = request.offset ?? 0
    const count = request.count ?? DEFAULT_READ_LINES
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('The read offset must be a non-negative safe integer')
    if (!Number.isSafeInteger(count) || count <= 0) throw new Error('The read count must be a positive safe integer')
    const end = Math.max(0, this.lines.length - offset)
    const start = Math.max(0, end - count)
    const bounded = tailBytes(this.lines.slice(start, end).join('\n'), this.options.maxReadBytes)
    return { text: bounded.text, totalLines: this.lines.length, lineBegin: offset, lineEnd: offset + (end - start), truncated: bounded.truncated || this.evicted }
  }

  /**
   * Deliver a signal to the remote session. The remote foreground process group
   * cannot be observed from here: an interrupt or suspend request is typed as
   * the matching key, the others end the channel, which hangs up the remote
   * session. `targetPgid` is 0 in both cases.
   */
  async signal(signal) {
    if (this.closing) throw new Error('SSH session is closing')
    if (this.status().kind === 'exited') throw new Error('The SSH session has ended')
    if (signal === 'SIGINT' || signal === 'SIGTSTP') this.channel.write(signal === 'SIGINT' ? '\x03' : '\x1a')
    else this.channel.close()
    return { delivered: true, targetPgid: 0 }
  }

  status() {
    return this.exit === undefined ? { kind: 'running' } : { kind: 'exited', exitCode: this.exit.exitCode, signal: null }
  }

  async close(_reason) {
    if (this.closing) return
    this.closing = true
    this.channel.close()
    const deadline = now() + 3_000
    while (this.exit === undefined && now() < deadline) await sleep(20)
    endConnection(this.client)
  }

  onClose(code) {
    if (this.exit !== undefined) return
    this.exit = { exitCode: Number.isInteger(code) ? code : 0 }
    this.resolveClosed()
    endConnection(this.client)
  }

  /**
   * Bring the remote shell to its first prompt: answer the `su` password prompt when
   * the session switches to the root account, then install the prompt marker.
   * @param settings - whether `su` runs, the root password, the prompt pattern, the prompt deadline and whether to install the prompt marker.
   * @param signal - cancellation of unpublished setup.
   * @throws Error with a secret-free explanation when the password is rejected, the shell ends or setup is cancelled.
   */
  async setup(settings) {
    try {
      if (settings.su) {
        this.login = { password: settings.password, prompt: new RegExp(settings.promptPattern ?? DEFAULT_SU_PROMPT, 'i'), answered: false, pre: '', failure: undefined }
        await this.waitFor(() => this.login.answered || this.login.failure !== undefined || this.exit !== undefined, settings.suTimeoutMs)
        if (this.login.failure !== undefined) throw new SessionStartError(this.login.failure)
        if (this.exit !== undefined) throw new SessionStartError(`su ended before the root shell started (exit ${this.exit.exitCode})`)
        if (this.login.answered) {
          // su may still report a rejected password until the root shell has been quiet.
          await this.quiet(1_000, 20_000)
          if (this.login.failure !== undefined) throw new SessionStartError(this.login.failure)
          if (this.exit !== undefined) throw new SessionStartError(`su ended before the root shell started (exit ${this.exit.exitCode})`)
        }
      }
      this.login = undefined
      await this.quiet(300, 15_000)
      if (this.exit !== undefined) throw new SessionStartError(`the root shell ended during startup (exit ${this.exit.exitCode})`)
      if (settings.marker) {
        const before = this.prompts
        this.hidden = MARKER_SETUP
        this.channel.write(`${MARKER_SETUP}\n`)
        const marked = await this.waitFor(() => this.prompts > before || this.exit !== undefined, 4_000)
        if (this.exit !== undefined) throw new SessionStartError(`the root shell ended during startup (exit ${this.exit.exitCode})`)
        if (marked) {
          this.marker = true
          // The marker precedes the prompt text of the same render.
          await this.quiet(150, 2_000)
        } else {
          // A shell that did not accept the line may be waiting to complete it: cancel the pending
          // input and let the shell answer, so the session never starts at a continuation prompt.
          await this.writeAndSettle('\x03')
          await this.quiet(300, 3_000)
        }
      }
      this.motd = tailBytes(this.text(), MOTD_MAX_BYTES).text
    } finally {
      this.login = undefined
      settings.signal?.throwIfAborted()
    }
  }

  /** Write input and wait until the shell has answered it, or two seconds pass. */
  async writeAndSettle(input) {
    const sentAt = now()
    this.channel.write(input)
    await this.waitFor(() => this.lastOutput >= sentAt || this.exit !== undefined, 2_000)
  }

  /** Wait until output has been silent for `silenceMs`, or `timeoutMs` passes, or the shell ends. */
  async quiet(silenceMs, timeoutMs) {
    const deadline = now() + timeoutMs
    while (this.exit === undefined && now() - this.lastOutput < silenceMs && now() < deadline) await sleep(20)
  }

  /** Poll a condition until it holds, the deadline passes or the caller cancels. */
  async waitFor(predicate, timeoutMs) {
    const deadline = now() + timeoutMs
    while (!predicate()) {
      if (now() >= deadline) return false
      await sleep(20)
    }
    return true
  }
}

/** @param config - resolved plugin configuration. @returns the options of one session. */
function sessionOptions(config) {
  return {
    promptTailGraceMs: config.promptTailGraceMs,
    idleSilenceMs: config.idleSilenceMs,
    markerIdleMs: config.markerIdleMs,
    timeoutMs: config.timeoutMs,
    // Read the live setting on every bounded read so a change applies to running sessions too.
    get maxReadBytes() { return config.maxReadBytes },
    scrollbackLines: config.scrollbackLines,
    scrollbackMaxBytes: config.scrollbackMaxBytes,
  }
}

/**
 * Request the shell a session runs in.
 * @param client - connected client that owns the channel.
 * @param entry - validated host entry.
 * @param config - resolved plugin configuration; its terminal size is requested.
 * @returns the PTY channel of the shell.
 * @throws Error from the SSH client when the server refuses the session, the terminal or the request.
 */
function openShell(client, entry, config) {
  const pty = { term: 'xterm-256color', cols: config.cols, rows: config.rows }
  return new Promise((resolve, reject) => {
    const opened = (error, stream) => error ? reject(error) : resolve(stream)
    // With su, a command under the terminal starts the login shell of the root account;
    // without it, the server starts the login shell of the account it authenticated.
    if (entry.useSu) client.exec(`su - ${entry.rootUsername}`, { pty }, opened)
    else client.shell(pty, opened)
  })
}

/**
 * Open a session on a configured host and return the session behind it.
 * @param config - resolved plugin configuration, including where the SSH client can be loaded from.
 * @param entry - the validated host entry.
 * @param signal - cancellation of unpublished setup.
 * @param options - optional connection callbacks, such as confirming a changed host key.
 * @returns the session once the remote shell answered its first prompt.
 * @throws Error with a secret-free explanation when connecting, logging in or starting the remote shell fails.
 */
export async function openChannelSession(config, entry, signal, options = {}) {
  signal?.throwIfAborted()
  const client = await connectEntry(config, entry, signal, options)
  let session
  try {
    signal?.throwIfAborted()
    const channel = await openShell(client, entry, config)
    session = new ChannelSession(channel, client, sessionOptions(config))
    await session.setup({
      su: entry.useSu,
      password: entry.rootPassword,
      promptPattern: entry.suPromptPattern,
      suTimeoutMs: config.suPromptTimeoutMs,
      marker: config.promptMarker,
      signal,
    })
    return session
  } catch (error) {
    endConnection(client)
    if (session !== undefined) session.exit = session.exit ?? { exitCode: 0 }
    signal?.throwIfAborted()
    // The setup's own explanations are secret-free; an error from the SSH client is only classified by the step that failed.
    if (error instanceof SessionStartError) throw error
    const stage = entry.useSu ? 'su' : 'the login shell'
    throw new Error(`cannot start ${stage} on the host (${String(error?.message ?? error).slice(0, 200)})`)
  }
}
