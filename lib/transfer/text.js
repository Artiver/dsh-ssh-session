/**
 * Text from the remote side of a transfer, made safe to show. An error line or
 * a diagnostic may carry escape sequences, control characters and no bound on
 * its length; before it reaches an error message, a log or the model, it is
 * reduced to one short printable line.
 * @module dsh-ssh-session/transfer/text
 */

/** Remote text is bounded before it can reach a model or log. */
const MAX_TEXT = 300

/**
 * Clean remote diagnostic text: no ANSI sequences, no control characters, one line.
 * @param text - bytes or text from the peer.
 * @param max - maximum length kept.
 * @returns the printable, bounded text.
 */
export function sanitizeRemoteText(text, max = MAX_TEXT) {
  return String(text)
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, ' ')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, ' ')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}
