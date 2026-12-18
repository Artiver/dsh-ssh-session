/**
 * The HTTP plumbing the plugin's Web routes share: the refusal type, the JSON
 * answer, one handler wrapper, and the JSON request body.
 *
 * The host-file editor (`host-editor.js`) and the data-directory cleanup
 * (`data-cleanup.js`) answer the authenticated browser over the same
 * connection, so their routes must agree on the status of a refusal, the
 * response headers and the size a body may have. Keeping one copy of those
 * rules here means a change to one route cannot leave the other route behind.
 * @module dsh-ssh-session/editor-http
 */
import { isRecord, parseHostFileText } from './hosts.js'

/** An editor request with a larger body is refused before it is parsed. */
export const MAX_BODY_BYTES = 1_048_576

/** A refusal the panel shows: an HTTP status and a body whose `error` code the panel words. */
export class EditorError extends Error {
  /**
   * @param code - stable code the panel translates.
   * @param status - HTTP status of the answer.
   * @param extra - further body fields, such as the `problems` of a refused table.
   */
  constructor(code, status, extra = {}) {
    super(code)
    this.name = 'EditorError'
    this.status = status
    this.body = { error: code, ...extra }
  }
}

/** @param code - refusal code. @param status - HTTP status. @param extra - further body fields. @returns the refusal to throw. */
export const refused = (code, status, extra) => new EditorError(code, status, extra)

/**
 * @param value - the answer body.
 * @param status - HTTP status.
 * @returns the JSON response; no browser may cache it, because it describes a file that changes.
 */
const json = (value, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } })

/**
 * Answer one operation, or the refusal it threw.
 * @param onError - told of a failure inside a handler that the person cannot act on,
 *   for the caller's log. Its own failure must not turn the answer into a rejected request.
 * @returns a function that answers one operation.
 */
export function responder(onError = () => {}) {
  return async (operation) => {
    try {
      return json(await operation())
    } catch (error) {
      if (error instanceof EditorError) return json(error.body, error.status)
      // An unexpected failure is not the person's to read; the caller's log keeps its details.
      try {
        onError(error)
      } catch {
        // A reporter that fails must not turn the answer into a rejected request.
      }
      return json({ error: 'failed' }, 500)
    }
  }
}

/**
 * Read the JSON object a request carries, within the size the editor accepts.
 * The JSON content type is part of the check: a cross-site form post cannot
 * send it without a preflight of its own.
 * @param request - the POST request.
 * @param maxBytes - the largest body that is read.
 * @returns the parsed body.
 * @throws EditorError when the body is not a JSON object within the size.
 */
export async function readJsonBody(request, maxBytes = MAX_BODY_BYTES) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) throw refused('unsupported-media-type', 415)
  let text
  try {
    text = await request.text()
  } catch {
    throw refused('invalid-json', 400)
  }
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw refused('too-large', 413)
  const parsed = parseHostFileText(text)
  if (!isRecord(parsed)) throw refused('invalid-json', 400)
  return parsed
}
