/**
 * SSH connection test behind the host editor's Test button: validate the draft
 * entry the form holds, open the same session a model request would open (proxy,
 * login and `su` included), run `id`, and return its output.
 *
 * The route answers the authenticated browser only, like the editor's other
 * routes, and never returns credentials. Connection failures are reported as
 * secret-free text, so the panel can show why the host could not be reached.
 * @module dsh-ssh-session/web/host-test
 */
import { HostKeyError, trustHostKey } from '../ssh/client.js'
import { openChannelSession } from '../ssh/session.js'
import { EditorError, refused } from './http.js'
import { inspectEntry, isRecord } from '../hosts.js'

/** The route that tests one host entry the browser holds. */
export const HOSTS_TEST_ROUTE = '/api/ssh-session.hosts.test'
/** The route that confirms a new host key the browser has just seen in a failed test. */
export const HOSTS_TRUST_ROUTE = '/api/ssh-session.hosts.trust'

/** The command the connection test runs on the remote host. */
const TEST_COMMAND = 'id'

/** Matches the identity line `id` prints, such as `uid=0(root) gid=0(root)`. */
const ID_LINE = /(?:^|\s)uid=\d+\(/

/**
 * Take the identity line out of the transcript the session printed. The line is
 * the result of `id`; the echoed command and the shell prompt are left out.
 * @param viewport - printable output of the send that ran `id`.
 * @returns the identity line, or undefined when the transcript has none.
 */
export function idOutputOf(viewport) {
  for (const raw of String(viewport).split('\n')) {
    const line = raw.trim()
    if (ID_LINE.test(line)) return line
  }
  return undefined
}

/**
 * Replace any credential the entry holds in an error sentence, in case a
 * library message echoed one. Longer secrets go first, so a short one cannot
 * split a longer one before it is found.
 * @param text - the sentence to keep safe.
 * @param entry - the validated host entry whose credentials must not be shown.
 * @returns the sentence with its credentials masked.
 */
function withoutSecrets(text, entry) {
  const secrets = [entry.password, entry.rootPassword, entry.proxy?.password]
    .filter((secret) => typeof secret === 'string' && secret.length >= 3)
    .sort((a, b) => b.length - a.length)
  let safe = text
  for (const secret of secrets) safe = safe.split(secret).join('***')
  return safe.slice(0, 400)
}

/**
 * Test one host entry: open the session, run `id` and return the identity line.
 * The session is closed before this answers, whatever the result.
 * @param config - resolved plugin configuration.
 * @param entry - validated host entry from the form.
 * @param signal - cancellation of the browser request.
 * @returns `{ output }` with the line `id` printed.
 * @throws EditorError when the entry is invalid or the connection, login, shell or command fails.
 */
export async function testHostEntry(config, entry, signal) {
  let session
  try {
    session = await openChannelSession(config, entry, signal)
    const result = await session.startSend({ text: TEST_COMMAND, submit: true, signal }).done
    if (signal?.aborted) throw signal.reason ?? new Error('the connection test was cancelled')
    const output = idOutputOf(result.viewport)
    if (output === undefined) {
      const lines = result.viewport.split('\n').map((line) => line.trim()).filter((line) => line !== '' && line !== TEST_COMMAND)
      const shown = withoutSecrets(lines.join(' | '), entry)
      const detail = result.waitReason === 'timeout'
        ? 'the "id" command did not finish in time'
        : shown === '' ? 'the "id" command printed no output' : `unexpected output from "id": ${shown}`
      throw refused('test-failed', 422, { detail })
    }
    return { output }
  } catch (error) {
    if (error instanceof EditorError) throw error
    if (error instanceof HostKeyError && (error.code === 'host-key-changed' || error.code === 'host-key-unknown')) {
      throw refused(error.code, 422, {
        detail: withoutSecrets(String(error.message), entry),
        hostKey: {
          previous: typeof error.previous === 'string' ? error.previous : null,
          presented: typeof error.presented === 'string' ? error.presented : null,
        },
      })
    }
    throw refused('test-failed', 422, { detail: withoutSecrets(String(error?.message ?? error), entry) })
  } finally {
    if (session !== undefined) {
      try {
        await session.close('connection test')
      } catch {
        // The connection is already gone.
      }
    }
  }
}

/**
 * The host entry a submission carries, as the form holds it. The alias names
 * a host but takes no part in the connection; a valid placeholder lets an
 * unsaved host be tested or trusted before it is named.
 * @param submission - `{ entry }` as the browser sends it.
 * @returns the validated entry.
 * @throws EditorError when the submission is malformed or the entry breaks a rule.
 */
function draftEntryOf(submission) {
  if (!isRecord(submission) || !isRecord(submission.entry)) throw refused('invalid-request', 400)
  const { entry, problems } = inspectEntry('host', submission.entry)
  if (problems.length > 0) {
    throw refused('invalid', 422, { problems: problems.map(({ field, rule }) => ({ field, rule })) })
  }
  return entry
}

/**
 * Check the submission the Test button sends and test its entry.
 * @param config - resolved plugin configuration.
 * @param submission - `{ entry }` as the browser sends it.
 * @param signal - cancellation of the browser request.
 * @returns `{ output }` with the line `id` printed.
 * @throws EditorError when the submission is malformed, the entry breaks a
 *   rule, or the connection, login, shell or command fails.
 */
export async function testSubmission(config, submission, signal) {
  return testHostEntry(config, draftEntryOf(submission), signal)
}

/**
 * Check a trust confirmation the Test result offers and write the reviewed key.
 * The entry is the one that was tested, and the old fingerprint must still be
 * the recorded one: if the host changed again in between, the person has to see
 * and confirm the newer key first.
 * @param config - resolved plugin configuration.
 * @param submission - `{ entry, hostKey: { previous, presented } }` as the browser sends it.
 * @returns `{ fingerprint }` of the key now trusted.
 * @throws EditorError when the submission is malformed, the entry is invalid,
 *   the trust record moved, or the trust file cannot be written.
 */
export function trustSubmission(config, submission) {
  if (!isRecord(submission) || !isRecord(submission.hostKey)) throw refused('invalid-request', 400)
  const entry = draftEntryOf(submission)
  const { previous, presented } = submission.hostKey
  if ((previous !== null && typeof previous !== 'string') || typeof presented !== 'string') throw refused('invalid-request', 400)
  try {
    const result = trustHostKey(config.knownHostsFile, `${entry.host}:${entry.port}`, presented, previous)
    return { fingerprint: result.fingerprint }
  } catch (error) {
    if (error?.code === 'conflict') throw refused('host-key-conflict', 409)
    if (error?.code === 'invalid') throw refused('invalid-request', 400)
    throw refused('write-failed', 500, { detail: error?.code ?? 'write error' })
  }
}
