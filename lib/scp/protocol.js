/**
 * The classic SCP wire protocol over an SSH exec channel: status bytes, error
 * lines, `C` file records, exact-size data streams and optional `T` records.
 * It never touches SFTP and never builds shell commands.
 * @module dsh-ssh-session/scp/protocol
 */
import { abortError, raceAbort } from '../transfer/abort.js'
import { sanitizeRemoteText } from '../transfer/text.js'

/** Longest status or error line accepted from the peer. */
const MAX_ERROR_LINE = 4096
/** Longest `C`/`T`/`D` control record accepted. */
const MAX_RECORD_LINE = 4096

/** An error reported by the remote `scp` process in the protocol. */
export class ScpRemoteError extends Error {
  /**
   * @param message - sanitized remote explanation.
   * @param fatal - whether the peer sent the fatal marker (`0x02`).
   */
  constructor(message, fatal = false) {
    super(message)
    this.name = 'ScpRemoteError'
    this.fatal = fatal
  }
}

/** A malformed or unexpected SCP record or stream end. */
export class ScpProtocolError extends Error {
  /** @param message - what was wrong with the protocol stream. */
  constructor(message) {
    super(message)
    this.name = 'ScpProtocolError'
  }
}

/** @param signal - optional cancellation. @throws when it is already aborted. */
function checkAborted(signal) {
  if (signal?.aborted) throw abortError(signal)
}

/**
 * Parse one `C<mode> <size> <name>` record.
 * @param line - record without its newline.
 * @returns the mode, size and file name.
 * @throws ScpProtocolError when the record is malformed.
 */
export function parseFileRecord(line) {
  const match = /^C([0-7]{4}) ([0-9]{1,18}) (.+)$/.exec(line)
  if (match === null) throw new ScpProtocolError('invalid SCP file record')
  const mode = Number.parseInt(match[1], 8)
  const size = Number(match[2])
  const filename = match[3]
  if (!Number.isSafeInteger(size) || size < 0) throw new ScpProtocolError('invalid SCP file size')
  if (filename === '' || filename === '.' || filename === '..' || filename.includes('/') || filename.includes('\0')) {
    throw new ScpProtocolError('invalid SCP file name')
  }
  return { mode, size, filename }
}

/**
 * Build the `C<mode> <size> <name>\n` record for the source side of an upload.
 * @param record - file metadata; the name must be one remote base name.
 * @returns the record text.
 */
export function formatFileRecord({ mode, size, filename }) {
  if (!Number.isSafeInteger(size) || size < 0) throw new Error('the local file size is not a safe integer')
  if (filename === '' || filename === '.' || filename === '..' || filename.includes('/') || /[\0\r\n]/.test(filename)) {
    throw new Error('the remote file name is not valid for the SCP protocol')
  }
  const octal = (mode & 0o7777).toString(8).padStart(4, '0')
  return `C${octal} ${size} ${filename}\n`
}

/**
 * A framed reader/writer over the duplex channel of one remote `scp` process.
 */
export class ScpChannel {
  /**
   * @param stream - the exec channel (duplex byte stream).
   * @param options - line bounds.
   */
  constructor(stream, { maxErrorLine = MAX_ERROR_LINE, maxRecordLine = MAX_RECORD_LINE } = {}) {
    this.stream = stream
    this.iterator = stream[Symbol.asyncIterator]()
    this.chunk = undefined
    this.offset = 0
    this.ended = false
    this.maxErrorLine = maxErrorLine
    this.maxRecordLine = maxRecordLine
    /** The last stream error, if any; the iterator rejects on its own as well. */
    this.streamError = undefined
    stream.on?.('error', (error) => { this.streamError ??= error })
  }

  /**
   * Pull the next non-empty chunk from the channel.
   * @param signal - cancellation.
   */
  async ensureChunk(signal) {
    while (this.chunk === undefined || this.offset >= this.chunk.length) {
      checkAborted(signal)
      if (this.ended) throw new ScpProtocolError('the remote SCP stream ended unexpectedly')
      const next = await raceAbort(this.iterator.next(), signal)
      if (next.done) {
        this.ended = true
        throw new ScpProtocolError('the remote SCP stream ended unexpectedly')
      }
      const value = next.value
      this.chunk = Buffer.isBuffer(value) ? value : Buffer.from(value)
      this.offset = 0
    }
  }

  /** @param signal - cancellation. @returns the next byte. */
  async readByte(signal) {
    await this.ensureChunk(signal)
    return this.chunk[this.offset++]
  }

  /**
   * Read bytes up to and including the next newline, not returning the newline.
   * @param first - first byte already read, if any.
   * @param limit - maximum bytes of content.
   * @param signal - cancellation.
   * @returns the content bytes before the newline.
   */
  async readLineUntilNewline(first, limit, signal) {
    const bytes = []
    if (first !== undefined) bytes.push(first)
    for (;;) {
      const byte = await this.readByte(signal)
      if (byte === 0x0a) return Buffer.from(bytes)
      if (bytes.length >= limit) throw new ScpProtocolError('the remote SCP control line is too long')
      bytes.push(byte)
    }
  }

  /**
   * Read one status response: `0x00` is success; `0x01`/`0x02` is an error line.
   * @param signal - cancellation.
   * @throws ScpRemoteError for a remote error response.
   * @throws ScpProtocolError for an unexpected status.
   */
  async readStatus(signal) {
    const first = await this.readByte(signal)
    if (first === 0) return
    if (first === 1 || first === 2) {
      const message = await this.readLineUntilNewline(undefined, this.maxErrorLine, signal)
      const text = sanitizeRemoteText(message.toString('utf8'))
      throw new ScpRemoteError(text === '' ? 'the remote scp reported an error' : text, first === 2)
    }
    const rest = await this.readLineUntilNewline(first, this.maxErrorLine, signal)
    throw new ScpProtocolError(`unexpected SCP status: ${sanitizeRemoteText(rest.toString('utf8'))}`)
  }

  /**
   * Read a source record: skip acknowledged `T` records, return a `C` record,
   * and turn protocol error lines into ScpRemoteError.
   * @param signal - cancellation.
   * @returns the parsed `C` record.
   */
  async readRecord(signal) {
    for (;;) {
      const first = await this.readByte(signal)
      if (first === 0) throw new ScpProtocolError('unexpected NUL byte in an SCP record')
      if (first === 1 || first === 2) {
        const message = await this.readLineUntilNewline(undefined, this.maxErrorLine, signal)
        const text = sanitizeRemoteText(message.toString('utf8'))
        throw new ScpRemoteError(text === '' ? 'the remote scp reported an error' : text, first === 2)
      }
      const line = (await this.readLineUntilNewline(first, this.maxRecordLine, signal)).toString('utf8')
      if (line.startsWith('T')) {
        if (!/^T\d+ \d+ \d+ \d+$/.test(line)) throw new ScpProtocolError('invalid SCP timestamp record')
        await this.ack(signal)
        continue
      }
      if (line.startsWith('D')) throw new ScpProtocolError('directory transfers are not supported')
      if (line.startsWith('C')) return parseFileRecord(line)
      throw new ScpProtocolError(`unexpected SCP record: ${sanitizeRemoteText(line)}`)
    }
  }

  /**
   * Read exactly `size` data bytes and deliver them chunk by chunk.
   * @param size - declared number of bytes.
   * @param onChunk - async sink for each chunk (the chunk may be a view of an internal buffer).
   * @param signal - cancellation.
   */
  async readData(size, onChunk, signal) {
    let remaining = size
    while (remaining > 0) {
      await this.ensureChunk(signal)
      const take = Math.min(remaining, this.chunk.length - this.offset)
      const piece = this.chunk.subarray(this.offset, this.offset + take)
      this.offset += take
      remaining -= take
      await onChunk(piece)
    }
  }

  /**
   * Write bytes with backpressure and cancellation.
   * @param data - Buffer, Uint8Array or string.
   * @param signal - cancellation.
   */
  async write(data, signal) {
    checkAborted(signal)
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data)
    if (buffer.length === 0) return
    let ok
    try {
      ok = this.stream.write(buffer)
    } catch (error) {
      throw new ScpProtocolError(`the remote SCP stream rejected a write (${sanitizeRemoteText(error?.message ?? error)})`)
    }
    if (ok) return
    await raceAbort(new Promise((resolve, reject) => {
      const onDrain = () => { cleanup(); resolve() }
      const onError = (error) => {
        cleanup()
        reject(new ScpProtocolError(`the remote SCP stream failed (${sanitizeRemoteText(error?.message ?? error)})`))
      }
      const onClose = () => { cleanup(); reject(new ScpProtocolError('the remote SCP stream closed during a write')) }
      const cleanup = () => {
        this.stream.removeListener('drain', onDrain)
        this.stream.removeListener('error', onError)
        this.stream.removeListener('close', onClose)
      }
      this.stream.once('drain', onDrain)
      this.stream.once('error', onError)
      this.stream.once('close', onClose)
    }), signal)
  }

  /** @param signal - cancellation. Write the success byte `0x00`. */
  async ack(signal) {
    await this.write(Buffer.from([0]), signal)
  }

  /**
   * Write a remote error line (`0x01` + text + newline), for peers in tests and protocol errors.
   * @param message - safe explanation.
   * @param signal - cancellation.
   */
  async sendError(message, signal) {
    const text = sanitizeRemoteText(message).replaceAll('\n', ' ')
    await this.write(Buffer.from(`\x01${text}\n`), signal)
  }

  /**
   * Write the `C` record for an upload.
   * @param record - mode, size and remote base name.
   * @param signal - cancellation.
   */
  async sendFileRecord(record, signal) {
    await this.write(formatFileRecord(record), signal)
  }
}
