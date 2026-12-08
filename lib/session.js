/**
 * Registry session over one sidebar terminal whose foreground process is the
 * SSH bridge. The model's text reaches the terminal exactly like a person's
 * keystrokes, so taking over, closing and screen reads come from the terminal
 * controller. The bridge's events file supplies the remote prompt timing that
 * the local process table cannot show.
 * @module dsh-ssh-session/session
 */
import { readFileSync } from 'node:fs'

/** Refusal the model receives once the person has typed into the session's terminal. */
export const TAKEN_OVER = 'The user has taken over this SSH session; read it with terminal_read or open a new session with terminal_open.'

/** Lines returned by `terminal_read` when the model names no count, as its schema states. */
const DEFAULT_READ_LINES = 500
/** Start of every status line the bridge prints. */
export const LABEL = '[dsh-ssh-session:'
const NO_LINES = { lines: [], truncated: false }

/** @returns the monotonic clock used for every silence and deadline comparison. */
export const now = () => performance.now()

/**
 * Translate the controller's takeover refusal into the model-facing explanation.
 * @param error - failure from a terminal operation.
 * @returns the error to report.
 */
export function modelError(error) {
  return error !== null && typeof error === 'object' && error.code === 'user-control' ? new Error(TAKEN_OVER, { cause: error }) : error
}

/**
 * Project controller process state onto the registry's session status.
 * @param info - current terminal metadata.
 * @returns running, or exited with the local process exit code when one exists.
 */
export function statusOf(info) {
  return info.state === 'running' ? { kind: 'running' } : { kind: 'exited', exitCode: info.exitCode, signal: null }
}

/** @param file - events file. @returns its current text, or an empty string when it cannot be read. */
export function readEvents(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

/** @param events - events text. @returns the bridge exit code, or undefined while it runs. */
export function bridgeExit(events) {
  const match = /x(\d+);/.exec(events)
  return match === null ? undefined : Number(match[1])
}

/** @param events - events text. @returns how many remote prompts were printed so far. */
export function promptCount(events) {
  let count = 0
  for (let index = 0; index < events.length; index += 1) if (events[index] === 'p') count += 1
  return count
}

/** @param text - rendered terminal text. @returns the text without the bridge's tagged status lines. */
export function withoutNotices(text) {
  return text.split(/\r?\n/).filter((line) => !line.includes(LABEL)).join('\n')
}

/** @param text - rendered terminal text. @returns the bridge's status texts without their tags. */
export function notices(text) {
  const found = []
  for (const line of text.split(/\r?\n/)) {
    const start = line.indexOf(LABEL)
    const end = line.indexOf('] ', start)
    if (start < 0 || end < 0) continue
    const notice = line.slice(end + 2).trim()
    if (notice !== '') found.push(notice)
  }
  return found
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
 * Inspect the foreground process group, treating an inspection failure as unknown.
 * @param terminal - terminal to inspect.
 * @returns the foreground facts, or undefined when they cannot be observed.
 */
export async function inspect(terminal) {
  try {
    return await terminal.inspectForeground()
  } catch {
    // An unobservable foreground leaves silence as the only readiness evidence.
    return undefined
  }
}

/**
 * Whether the local shell is back at its prompt.
 * @param terminal - terminal whose top-level process is the shell.
 * @param foreground - inspected foreground facts.
 * @returns true when the shell's own group owns the foreground.
 */
export function waitsForInput(terminal, foreground) {
  return foreground !== undefined && (foreground.processGroupId === terminal.pid || foreground.inputWaiting)
}

/**
 * Wait for a revision after `revision`, a delay, or `stop`, whichever comes first.
 * @param terminal - terminal whose changes are awaited.
 * @param revision - revision already observed.
 * @param delayMs - longest wait.
 * @param stop - ends the wait early.
 * @returns whether the terminal changed.
 */
export async function changedWithin(terminal, revision, delayMs, stop) {
  if (terminal.revision > revision) return true
  const wait = new AbortController()
  const end = () => { wait.abort() }
  const timer = setTimeout(end, Math.max(0, delayMs))
  stop.addEventListener('abort', end, { once: true })
  try {
    await terminal.changed(revision, wait.signal)
    return true
  } catch (error) {
    if (wait.signal.aborted) return false
    throw error
  } finally {
    clearTimeout(timer)
    stop.removeEventListener('abort', end)
  }
}

/** @param terminal - open terminal. @returns its newest screen text without the bridge's status lines, or an empty string when it cannot be read. */
export function screenText(terminal) {
  try {
    return withoutNotices(terminal.read({ offset: 0, count: 200, maxBytes: 16_384 }).text).trim()
  } catch {
    return ''
  }
}

/** @param terminal - terminal whose process ended. @returns its state, exit code, error and last screen lines, for a diagnostic. */
export function exitDetails(terminal) {
  const info = terminal.info
  const facts = [`state: ${info.state}`]
  if (info.exitCode !== null && info.exitCode !== undefined) facts.push(`exit code: ${info.exitCode}`)
  if (typeof info.error === 'string' && info.error !== '') facts.push(`error: ${info.error}`)
  const screen = screenText(terminal)
  if (screen !== '') facts.push(`screen: ${tailBytes(screen, 600).text.split('\n').slice(-5).join(' | ')}`)
  return facts.join('; ')
}

/**
 * Wait until the local shell has printed, gone silent and owns the foreground,
 * so that the launch command is typed into a prompt and not into a startup file.
 * @param terminal - newly opened terminal.
 * @param options - startup thresholds and the screen byte bound.
 * @param signal - cancellation of unpublished setup.
 * @throws Error naming the terminal's state and exit code when the shell exits or stays silent past the startup timeout.
 */
export async function startup(terminal, options, signal) {
  const deadline = now() + options.startupTimeoutMs
  let revision = terminal.revision
  // A screen printed before startup began counts as output; the revision alone also advances on attachment state.
  let lastChange = screenText(terminal) !== '' ? now() : undefined
  let lastProbe = -Infinity
  for (;;) {
    signal.throwIfAborted()
    if (terminal.info.state !== 'running') throw new Error(`The terminal shell exited during startup (${exitDetails(terminal)})`)
    const time = now()
    if (time >= deadline) throw new Error(`The terminal shell did not reach its prompt within ${options.startupTimeoutMs} ms`)
    if (lastChange !== undefined && time - lastChange >= options.startupSilenceMs && time - lastProbe >= options.probeIntervalMs) {
      lastProbe = time
      const foreground = await inspect(terminal)
      if (terminal.revision !== revision) {
        revision = terminal.revision
        lastChange = now()
        continue
      }
      // An unobservable foreground leaves silence as the only evidence that startup files finished.
      if (foreground === undefined || waitsForInput(terminal, foreground)) return
      continue
    }
    const wake = lastChange === undefined
      ? deadline
      : Math.min(deadline, Math.max(lastChange + options.startupSilenceMs, lastProbe + options.probeIntervalMs))
    if (await changedWithin(terminal, revision, wake - now(), signal)) {
      revision = terminal.revision
      lastChange = now()
    }
  }
}

/** A send's output, rendered from a screen mark that moves past the lines already read. */
class OutputReader {
  constructor(terminal, mark, maxBytes) {
    this.terminal = terminal
    this.mark = mark
    this.maxBytes = maxBytes
  }

  /**
   * Take the complete lines written since the previous read; the last line may still change and is read next time.
   * @returns the lines, each ending in a newline, and whether output was lost.
   */
  consume() {
    const rendered = this.render()
    const complete = rendered.lines.slice(0, -1)
    if (complete.length === 0 && !rendered.truncated) return { delta: '', truncated: false }
    this.mark.dispose()
    this.mark = this.terminal.mark()
    const bounded = tailBytes(complete.map((line) => `${line}\n`).join(''), this.maxBytes)
    return { delta: bounded.text, truncated: bounded.truncated || rendered.truncated }
  }

  /**
   * Render everything not yet read.
   * @returns the newest bytes of the remaining lines and whether output was lost.
   */
  remainder() {
    const rendered = this.render()
    const bounded = tailBytes(rendered.lines.join('\n'), this.maxBytes)
    return { text: bounded.text, truncated: bounded.truncated || rendered.truncated }
  }

  dispose() {
    this.mark.dispose()
  }

  render() {
    try {
      return this.mark.lines()
    } catch (error) {
      if (error !== null && typeof error === 'object' && error.code === 'unavailable') return NO_LINES
      throw error
    }
  }
}

/** One send: writes the input, then waits for a remote prompt, silence, the deadline or the end of the session. */
class SshSend {
  constructor(terminal, request, options, settled) {
    this.terminal = terminal
    this.options = options
    this.reader = undefined
    this.finished = false
    this.cancelRequested = false
    this.writeIssued = false
    this.exitCode = undefined
    this.stop = new AbortController()
    const abort = () => { this.cancel() }
    request.signal?.addEventListener('abort', abort, { once: true })
    this.done = this.run(request).finally(() => {
      this.finished = true
      this.reader?.dispose()
      request.signal?.removeEventListener('abort', abort)
      settled()
    })
  }

  readOutput() {
    if (this.finished || this.reader === undefined) return { delta: '', truncated: false }
    return this.reader.consume()
  }

  cancel() {
    if (this.finished) return false
    if (!this.cancelRequested) {
      this.cancelRequested = true
      if (this.writeIssued) this.interrupt()
    }
    return true
  }

  /** End the wait because the session was closed or released. */
  release() {
    this.stop.abort()
  }

  interrupt() {
    // The interrupt is queued behind the written input, so it reaches the command that input started.
    this.terminal.write('\x03').catch(() => {
      // After takeover or exit nothing can be interrupted; the wait still settles by readiness or deadline.
    })
  }

  async run(request) {
    const { terminal, options } = this
    await terminal.drain()
    const reader = new OutputReader(terminal, terminal.mark(), options.maxReadBytes)
    this.reader = reader
    const initial = readEvents(options.events)
    const exact = initial.includes('m')
    const idleMs = exact ? options.markerIdleMs : options.idleSilenceMs
    this.exitCode = bridgeExit(initial)
    let prompts = promptCount(initial)
    const input = `${request.text}${request.submit ? '\r' : ''}`
    if (input.length > 0 && !this.cancelRequested) {
      this.writeIssued = true
      try {
        await terminal.write(input)
      } catch (error) {
        throw modelError(error)
      }
    }
    const startedAt = now()
    let revision = terminal.revision
    let lastChange = startedAt
    let promptAt
    for (;;) {
      if (this.stop.signal.aborted) return this.settle(reader, 'session_exit')
      const events = readEvents(options.events)
      const exit = bridgeExit(events)
      if (exit !== undefined || terminal.info.state !== 'running') {
        this.exitCode = exit
        return this.settle(reader, 'session_exit')
      }
      const time = now()
      if (time - startedAt >= options.timeoutMs) return this.settle(reader, 'timeout')
      if (promptCount(events) > prompts) promptAt ??= time
      else if (promptAt === undefined && time - lastChange >= idleMs) return this.settle(reader, 'inferred_idle')
      if (promptAt !== undefined && time - Math.max(promptAt, lastChange) >= options.promptTailGraceMs) return this.settle(reader, 'stdin_read')
      const wake = Math.min(
        startedAt + options.timeoutMs,
        promptAt === undefined ? lastChange + idleMs : Math.max(promptAt, lastChange) + options.promptTailGraceMs,
      )
      if (await changedWithin(terminal, revision, wake - now(), this.stop.signal)) {
        revision = terminal.revision
        lastChange = now()
      }
    }
  }

  async settle(reader, waitReason) {
    this.finished = true
    await this.terminal.drain()
    const remainder = reader.remainder()
    return {
      viewport: withoutNotices(remainder.text),
      waitReason,
      sessionStatus: this.exitCode === undefined ? statusOf(this.terminal.info) : { kind: 'exited', exitCode: this.exitCode, signal: null },
      truncated: remainder.truncated,
    }
  }
}

/**
 * Registry session over one sidebar terminal. Closing before takeover ends the
 * terminal; afterwards it only releases the session, and the person keeps the SSH shell.
 * @implements {import('@deepseek-ai/dsh-terminal').TerminalBackendSession}
 */
export class SshSession {
  constructor(terminal, motd, options) {
    this.terminal = terminal
    this.motd = motd
    this.options = options
    this.active = undefined
    this.closing = false
    this.exitCode = undefined
  }

  /** Top-level process id of the terminal's local shell. */
  get pid() {
    return this.terminal.pid
  }

  startSend(request) {
    if (this.closing) throw new Error('SSH session is closing')
    if (this.active !== undefined) throw new Error('The SSH session already has an active send')
    if (this.status().kind === 'exited') throw new Error('The SSH session has ended')
    if (this.terminal.info.control !== 'agent') throw new Error(TAKEN_OVER)
    if (request.signal?.aborted === true) throw new Error('The SSH send was aborted before it was written')
    // Only one send runs at a time, so the settling send is always the active one.
    const send = new SshSend(this.terminal, request, this.options, () => { this.active = undefined })
    this.active = send
    return send
  }

  read(request) {
    const offset = request.offset ?? 0
    const count = request.count ?? DEFAULT_READ_LINES
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('The read offset must be a non-negative safe integer')
    if (!Number.isSafeInteger(count) || count <= 0) throw new Error('The read count must be a positive safe integer')
    const page = this.terminal.read({ offset, count, maxBytes: this.options.maxReadBytes })
    return { ...page, text: withoutNotices(page.text) }
  }

  /**
   * Interrupt or end the remote session. The remote foreground process group is
   * not observable from here, so an interrupt travels as the terminal's Ctrl-C
   * or Ctrl-Z key and the other signals end the local bridge, which hangs up
   * the remote session; the reported group is then the local bridge's.
   */
  async signal(signal) {
    if (this.closing) throw new Error('SSH session is closing')
    if (this.terminal.info.control !== 'agent') throw new Error(TAKEN_OVER)
    try {
      if (signal === 'SIGINT' || signal === 'SIGTSTP') {
        await this.terminal.write(signal === 'SIGINT' ? '\x03' : '\x1a')
        return { delivered: true, targetPgid: this.terminal.pid }
      }
      return { delivered: true, targetPgid: await this.terminal.signal(signal) }
    } catch (error) {
      throw modelError(error)
    }
  }

  status() {
    const exit = this.exitCode ?? bridgeExit(readEvents(this.options.events))
    if (exit !== undefined) this.exitCode = exit
    if (this.exitCode !== undefined) return { kind: 'exited', exitCode: this.exitCode, signal: null }
    return statusOf(this.terminal.info)
  }

  async close(_reason) {
    this.closing = true
    try {
      if (this.terminal.info.control === 'agent') await this.terminal.close()
    } catch (error) {
      // The person may type between the control check and the close; the terminal then stays theirs.
      if (!(error !== null && typeof error === 'object' && error.code === 'user-control')) throw error
    } finally {
      // A failed close still ends the wait of the send in flight; the registry reports the failure.
      this.active?.release()
    }
  }
}
