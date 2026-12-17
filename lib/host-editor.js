/**
 * The host-file editor behind the plugin's Web panel: it reads the file for the
 * form, checks what the form submits, and writes the file back without losing
 * keys the form does not show.
 *
 * The routes answer the authenticated browser only: the Web connection admits a
 * request before it reaches them, and the model has no browser credential. So,
 * unlike a tool error, their answers may name the file and carry field values,
 * because the person reading them is editing exactly those values.
 * @module dsh-ssh-session/host-editor
 */
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, fchmodSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ALIAS, HostsError, PROXY_FIELDS, isRecord, parseHostFileText, validateEntry } from './hosts.js'

/** The route that reads the host file and writes the table the form submits. */
export const HOSTS_ROUTE = '/api/ssh-session.hosts'
/** The route that writes the host file as the person typed it, for a file the form cannot show. */
export const HOSTS_TEXT_ROUTE = '/api/ssh-session.hosts.text'
/** The route that hands the browser the example host file as a template to download. */
export const HOSTS_TEMPLATE_ROUTE = '/api/ssh-session.hosts.template'
/** The name the browser offers the template under; it is the name the example ships with. */
export const TEMPLATE_FILENAME = 'ssh-hosts.example.json'
/** The example host file that ships beside the plugin, read when the template is downloaded. */
const TEMPLATE_FILE = fileURLToPath(new URL('../ssh-hosts.example.json', import.meta.url))
/** An editor request with a larger body is refused before it is parsed. */
export const MAX_BODY_BYTES = 1_048_576
/** A host file the editor will not write: a table this large is a mistake. */
export const MAX_FILE_BYTES = 4_194_304
/**
 * The deepest nesting a written host file may hold. A host file nests a few records
 * at most; a key nested deeper than this is one the form cannot show and the file
 * cannot be written back with.
 */
const MAX_DEPTH = 100
/** More hosts than this in one submission is a mistake, not a host table. */
const MAX_ENTRIES = 1000
/** A value that passes each field's rule. A broken field is given its value to find the next problem behind it. */
const PASSING = { host: 'host', port: 22, username: 'user', password: 'password', rootUsername: 'root', rootPassword: 'password', suPromptPattern: 'pattern' }
/** A value that passes each proxy subfield's rule, to find the problem behind the first one. */
const PROXY_PASSING = { host: 'proxy', port: 1080, username: 'proxy', password: 'password' }
/** A problem field that stands for the proxy object itself rather than one of its subfields. */
const PROXY = 'proxy'
/** How often replacing the file is tried when another program holds it for a moment, as a virus scanner does. */
const REPLACE_ATTEMPTS = 5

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
const refused = (code, status, extra) => new EditorError(code, status, extra)


/**
 * The file as it is now.
 * @param file - absolute path of the host file.
 * @returns the file's revision and text, or null while the file does not exist.
 * @throws EditorError when the file exists but cannot be read.
 */
function currentFile(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    // Only a missing file is an empty table; anything else is a file the person must hear about.
    if (error?.code === 'ENOENT') return null
    throw refused('read-failed', 500, { detail: error?.code ?? 'read error' })
  }
  // The revision is the content: two versions written in the same clock tick still differ, and a file
  // that was only touched does not count as changed.
  const digest = createHash('sha256').update(text).digest('hex').slice(0, 16)
  return { text, revision: digest }
}

/**
 * Every problem of one entry. The check of an entry stops at its first broken
 * field, so each broken field is given a passing value to find the next one.
 * @param alias - the entry's name.
 * @param entry - the entry as written.
 * @returns the entry's problems, each naming its field and rule.
 */
function entryProblems(alias, entry) {
  const problems = []
  const patched = { ...entry }
  const limit = Object.keys(PASSING).length + Object.keys(PROXY_FIELDS).length + 1
  while (problems.length < limit) {
    try {
      validateEntry(alias, patched)
      return problems
    } catch (error) {
      if (!(error instanceof HostsError) || error.field === undefined) {
        return [...problems, { field: 'entry', rule: 'object' }]
      }
      const subfield = PROXY_FIELDS[error.field]
      if (subfield !== undefined) {
        problems.push({ field: error.field, rule: error.rule })
        const proxy = isRecord(patched.proxy) ? { ...patched.proxy } : {}
        proxy[subfield] = PROXY_PASSING[subfield]
        patched.proxy = proxy
        continue
      }
      // A proxy that is not an object, or a type other than socks5, is one problem of the
      // proxy as a whole: the form has no subfield to put it under.
      if (error.field === PROXY) {
        problems.push({ field: PROXY, rule: error.rule })
        patched.proxy = { type: 'socks5', host: 'proxy', port: 1080 }
        continue
      }
      if (!Object.hasOwn(PASSING, error.field)) return [...problems, { field: 'entry', rule: 'object' }]
      problems.push({ field: error.field, rule: error.rule })
      patched[error.field] = PASSING[error.field]
    }
  }
  return problems
}

/**
 * Check a host table as a whole. Each entry is checked on its own with the
 * rules a session is opened under, and the aliases must be unique. The Host
 * registers each alias once, so a duplicate is easy to miss; the editor reports
 * it before anything is written.
 * @param entries - the table in file order: an alias and the entry as written.
 * @returns one problem per broken rule, each naming its entry by position. A rule
 *   is spelled as the key of the sentence the panel shows for it, so that the
 *   panel can look that sentence up by the rule as it is reported.
 */
export function tableProblems(entries) {
  const problems = []
  const positions = new Map()
  entries.forEach(({ alias }, index) => {
    if (!ALIAS.test(alias)) problems.push({ index, field: 'alias', rule: 'alias' })
    if (positions.has(alias)) problems.push({ index, field: 'alias', rule: 'duplicate' })
    else positions.set(alias, index)
  })
  entries.forEach(({ alias, entry }, index) => {
    if (!ALIAS.test(alias)) return
    if (!isRecord(entry)) {
      problems.push({ index, field: 'entry', rule: 'object' })
      return
    }
    for (const problem of entryProblems(alias, entry)) problems.push({ index, ...problem })
  })
  return problems
}

/**
 * Read the host file for the editor.
 * @param file - absolute path of the host file.
 * @returns the file's revision, whether it exists and its text, the entries when
 *   the form can show them with the problems found in them, and otherwise the
 *   `error` that keeps the file from the form.
 */
export function readForEditor(file) {
  const snapshot = { path: file, revision: null, exists: false, text: null, hosts: null, problems: [], error: null }
  let current
  try {
    current = currentFile(file)
  } catch (error) {
    if (!(error instanceof EditorError)) throw error
    return { ...snapshot, error: { code: 'read-failed', detail: error.body.detail } }
  }
  // A file that does not exist yet is an empty table: saving it creates the file.
  if (current === null) return { ...snapshot, hosts: [] }
  Object.assign(snapshot, { revision: current.revision, exists: true, text: current.text })
  const parsed = parseHostFileText(current.text)
  if (parsed === undefined) return { ...snapshot, error: { code: 'not-json' } }
  if (!isRecord(parsed) || !isRecord(parsed.hosts)) return { ...snapshot, error: { code: 'no-hosts-record' } }
  const entries = Object.entries(parsed.hosts).map(([alias, entry]) => ({ alias, entry }))
  // The form edits fields of an object, so an entry that is not one is left to the raw editor.
  const malformed = entries.find(({ entry }) => !isRecord(entry))
  if (malformed !== undefined) return { ...snapshot, error: { code: 'entry-not-object', alias: malformed.alias } }
  return { ...snapshot, hosts: entries, problems: tableProblems(entries) }
}

/**
 * The example host file the plugin ships, as the browser downloads it.
 * @returns the file's text.
 * @throws EditorError when the example is missing or cannot be read, which an
 *   installation that stripped it would be.
 */
function templateText() {
  try {
    return readFileSync(TEMPLATE_FILE, 'utf8')
  } catch (error) {
    throw refused('template-failed', 500, { detail: error?.code ?? 'read error' })
  }
}

/**
 * Refuse a submission that was written against another version of the file,
 * such as one edited by hand while the form was open.
 * @param file - absolute path of the host file.
 * @param revision - the revision the form loaded the file under.
 * @throws EditorError when the file changed since then, or cannot be read.
 */
function requireRevision(file, revision) {
  const current = currentFile(file)
  if ((current?.revision ?? null) !== (revision ?? null)) throw refused('changed', 409)
}

/**
 * Whether a value nests deeper than a host file the editor writes.
 * The walk keeps its own stack, so the answer comes from the value and not from
 * the stack the platform happens to give `JSON.stringify`: that function throws
 * for a value this deep on some systems, which would make the refusal one code
 * here and another one there.
 * @param value - the value to measure.
 * @returns whether it nests deeper than `MAX_DEPTH`.
 */
function tooDeep(value) {
  const pending = [{ value, depth: 1 }]
  while (pending.length > 0) {
    const { value: current, depth } = pending.pop()
    if (depth > MAX_DEPTH) return true
    if (typeof current !== 'object' || current === null) continue
    for (const child of Object.values(current)) pending.push({ value: child, depth: depth + 1 })
  }
  return false
}

/**
 * The text of the host file with a new table in it. Keys beside `hosts` stay as
 * the file holds them.
 * @param file - absolute path of the host file.
 * @param entries - the checked table, in the order the form lists it.
 * @returns the complete content to write.
 * @throws EditorError when the result is not a file the editor writes.
 */
function tableText(file, entries) {
  const current = currentFile(file)
  const parsed = current === null ? undefined : parseHostFileText(current.text)
  const document = isRecord(parsed) ? parsed : {}
  document.hosts = Object.fromEntries(entries.map(({ alias, entry }) => [alias, entry]))
  // A key the form does not show is written back as it was, unless it nests deeper than a host file goes:
  // the depth is measured here, where every system answers the same, before the serializer and its size are
  // reached, where one system would answer differently from another.
  if (tooDeep(document)) throw refused('not-writable', 413)
  const text = `${JSON.stringify(document, null, 2)}\n`
  if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) throw refused('too-large', 413)
  return text
}

/**
 * Check the table the form submits and write it. Nothing is written when any
 * entry breaks a rule.
 * @param file - absolute path of the host file.
 * @param submission - `{ revision, entries: [{ alias, entry }] }` as the form sends it.
 * @throws EditorError when the submission is malformed, the file changed since
 *   it was loaded, an entry breaks a rule, or the file cannot be written.
 */
export function saveEntries(file, submission) {
  if (!isRecord(submission) || !Array.isArray(submission.entries)) throw refused('invalid-request', 400)
  if (submission.entries.length > MAX_ENTRIES) throw refused('too-many-entries', 413)
  const entries = submission.entries.map((item) => {
    if (!isRecord(item) || typeof item.alias !== 'string' || !isRecord(item.entry)) throw refused('invalid-request', 400)
    return { alias: item.alias, entry: item.entry }
  })
  requireRevision(file, submission.revision)
  const problems = tableProblems(entries)
  if (problems.length > 0) throw refused('invalid', 422, { problems })
  writeFile(file, tableText(file, entries))
}

/**
 * Write the host file as the person typed it. Only the shape a host file needs
 * is checked, so a broken file can be repaired here; the entries themselves are
 * checked when the form shows them.
 * @param file - absolute path of the host file.
 * @param submission - `{ revision, text }` as the raw editor sends it.
 * @throws EditorError when the submission is malformed, the file changed since
 *   it was loaded, the text is not a host file, or the file cannot be written.
 */
export function saveText(file, submission) {
  if (!isRecord(submission) || typeof submission.text !== 'string') throw refused('invalid-request', 400)
  requireRevision(file, submission.revision)
  const parsed = parseHostFileText(submission.text)
  if (parsed === undefined) throw refused('not-json', 422)
  if (!isRecord(parsed) || !isRecord(parsed.hosts)) throw refused('no-hosts-record', 422)
  if (Buffer.byteLength(submission.text, 'utf8') > MAX_FILE_BYTES) throw refused('too-large', 413)
  writeFile(file, submission.text)
}

/**
 * Wait briefly, in a function that cannot await.
 * @param milliseconds - how long.
 */
function pause(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds)
}

/**
 * Whether a failed replace is worth trying again. A file another program holds
 * for a moment, as a virus scanner does, may be released; one that is read-only,
 * or a folder, will not be.
 * @param target - the host file.
 * @returns whether another attempt can succeed.
 */
function mayBeReleased(target) {
  try {
    const stats = statSync(target)
    return !stats.isDirectory() && (stats.mode & 0o200) !== 0
  } catch {
    // A target that cannot be examined now may be there, or gone, by the next attempt.
    return true
  }
}

/**
 * Take the place of the host file with the file just written, trying again a
 * few times when another program holds the new file for a moment.
 * @param temporary - the file that was written.
 * @param target - the host file.
 * @throws the error of the first attempt when another cannot succeed, or of the last one.
 */
function replace(temporary, target) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      renameSync(temporary, target)
      return
    } catch (error) {
      if (attempt >= REPLACE_ATTEMPTS || !mayBeReleased(target)) throw error
      pause(15 * attempt)
    }
  }
}

/**
 * Where a write to the host file lands. A linked host file is written where the
 * link leads, so the link stays in place; a file that is not there yet is
 * written at its own path.
 * @param file - absolute path of the host file.
 * @returns the path to write.
 */
function targetOf(file) {
  try {
    return realpathSync(file)
  } catch (error) {
    // A link whose target does not exist yet cannot be followed; its text can.
    if (error?.code === 'ENOENT') {
      try {
        return resolve(dirname(file), readlinkSync(file))
      } catch {
        // Not a link: a file that does not exist yet.
      }
    }
    return file
  }
}

/**
 * Write the whole file through a temporary file in the same directory, so a
 * failed write leaves the previous file as it was. The content is on the disk
 * before the new file takes the place of the old one.
 * @param file - absolute path of the host file.
 * @param text - the complete new content.
 * @throws EditorError when the file cannot be replaced.
 */
function writeFile(file, text) {
  const target = targetOf(file)
  const temporary = `${target}.${randomBytes(6).toString('hex')}.tmp`
  try {
    // The host file's directory is the plugin's own below the harness home, so the first save creates it:
    // only its owner may enter it, because the file holds passwords.
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    // The file holds passwords. A new file is readable by its owner only; a replaced one keeps the
    // permissions its owner gave it, so a mode set by hand, such as 0640 for a group that runs the Host,
    // is not changed by saving. The type bits beside the permission bits are not part of the mode.
    let mode = 0o600
    try {
      mode = statSync(target).mode & 0o777
    } catch {
      // The file does not exist yet.
    }
    // A file no account may open is replaced with one its owner can still read and write.
    if (mode === 0) mode = 0o600
    const handle = openSync(temporary, 'wx', mode)
    try {
      writeFileSync(handle, text, 'utf8')
      try {
        fchmodSync(handle, mode)
      } catch {
        // The permissions asked for when the file was opened apply.
      }
      // The content and its permissions reach the disk before the file replaces the old one, where the disk allows that.
      try {
        fsyncSync(handle)
      } catch {
        // A file system that cannot flush has still written the file.
      }
    } finally {
      closeSync(handle)
    }
    replace(temporary, target)
  } catch (error) {
    try {
      rmSync(temporary, { force: true })
    } catch {
      // The write failure is the one to report.
    }
    throw refused('write-failed', 500, { detail: error?.code ?? 'write error' })
  }
}

/**
 * Remove the temporary files an interrupted write left beside the host file.
 * They hold passwords, and nothing else uses them.
 * @param file - absolute path of the host file.
 */
function removeLeftovers(file) {
  const target = targetOf(file)
  const prefix = `${basename(target)}.`
  /** @param name - a file beside the host file. @returns whether it is a temporary file of an interrupted write. */
  const leftover = (name) => name.startsWith(prefix) && /^[0-9a-f]{12}\.tmp$/.test(name.slice(prefix.length))
  try {
    const directory = dirname(target)
    for (const name of readdirSync(directory)) {
      if (leftover(name)) rmSync(join(directory, name), { force: true })
    }
  } catch {
    // A folder that cannot be listed is reported when something is written to it.
  }
}

/**
 * Register the editor's routes on the Web connection. The panel in the browser
 * (`client.js`) is their only caller. The connection keeps one route per path,
 * so reading and writing the file share a registration. The template route is
 * separate: it always answers, whatever state the host file is in.
 * @param connection - the Host's Web connection, whose `fetch` holds the exact routes.
 * @param config - resolved plugin configuration; `hostsFile` names the file to edit.
 * @param onSaved - called after a write, for the caller to register the hosts the file now lists.
 * @param onError - told of a failure inside a handler that the person cannot act on, for the caller's log.
 * @returns the routes' disposers, for the caller to tie to its context.
 */
export function registerHostRoutes(connection, config, onSaved = () => {}, onError = () => {}) {
  removeLeftovers(config.hostsFile)
  const json = (value, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } })
  /** Answer one operation, or the refusal it threw. */
  const answer = async (operation) => {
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
  /** Read the JSON object a request carries, within the size the editor accepts. */
  const body = async (request) => {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) throw refused('unsupported-media-type', 415)
    let text
    try {
      text = await request.text()
    } catch {
      throw refused('invalid-json', 400)
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) throw refused('too-large', 413)
    const parsed = parseHostFileText(text)
    if (!isRecord(parsed)) throw refused('invalid-json', 400)
    return parsed
  }
  /** Write the file, then tell the caller and answer what the file holds now. */
  const write = (save) => {
    save()
    const snapshot = readForEditor(config.hostsFile)
    try {
      onSaved()
    } catch {
      // The file is written. A host that cannot be registered is the caller's to report.
    }
    return snapshot
  }
  return [
    connection.fetch.register({
      path: HOSTS_ROUTE, methods: ['GET', 'POST'], requestBody: 'buffered',
      fetch: (request) => answer(() => {
        if (request.method === 'GET') return readForEditor(config.hostsFile)
        return body(request).then((submission) => write(() => saveEntries(config.hostsFile, submission)))
      }),
    }),
    connection.fetch.register({
      path: HOSTS_TEXT_ROUTE, methods: ['POST'], requestBody: 'buffered',
      fetch: (request) => answer(() => body(request).then((submission) => write(() => saveText(config.hostsFile, submission)))),
    }),
    connection.fetch.register({
      // Every exact route names how its body arrives: a route without it is
      // read as a stream, and a streamed GET cannot be turned into a Request.
      path: HOSTS_TEMPLATE_ROUTE, methods: ['GET'], requestBody: 'buffered',
      fetch: () => answer(() => ({ filename: TEMPLATE_FILENAME, text: templateText() })),
    }),
  ]
}
