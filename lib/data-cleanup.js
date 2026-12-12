/**
 * The plugin's own directory below the harness home: what it holds, and how the
 * person removes it from the plugin's page.
 *
 * DSH offers no uninstall hook. Removing a bundle first unloads its plugins and
 * then runs `pnpm remove`, and the uninstall confirmation belongs to the plugin
 * manager, so this plugin cannot ask anything at that moment. What it can do is
 * put the question beside that control, on its own page: the browser reads the
 * directory, the person confirms, and the Host deletes it. See `client.js`.
 *
 * The routes answer the authenticated browser only, as the editor's routes do:
 * the Web connection admits a request before it reaches them, and the model has
 * no browser credential. The directory is the package's own directory and never
 * one an absolute `hostsFile` or `knownHostsFile` points at; those are reported
 * as remaining outside it and are not deleted.
 * @module dsh-ssh-session/data-cleanup
 */
import { lstatSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, resolve, sep } from 'node:path'
import { EditorError, MAX_BODY_BYTES } from './host-editor.js'
import { DATA_DIRECTORY, dataDirectory, resolveDshHome } from './paths.js'

/** The route that reads the data directory for the confirmation dialog. */
export const DATA_ROUTE = '/api/ssh-session.data'
/** The route that deletes the data directory once the person confirmed it. */
export const DATA_DELETE_ROUTE = '/api/ssh-session.data.delete'
/** One answer lists at most this many names; a directory this full is not the plugin's own. */
const MAX_ENTRIES = 200

/** @param code - stable refusal code the dialog words. @param status - HTTP status of the answer. @param extra - further body fields. @returns the refusal to throw. */
const refused = (code, status, extra = {}) => new EditorError(code, status, extra)

/** @param value - anything. @returns whether it is a plain object. */
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Whether a file sits inside the data directory, at any depth.
 * @param directory - the data directory.
 * @param path - the resolved file path.
 * @returns whether deleting the directory would delete the file.
 */
const within = (directory, path) => path === directory || path.startsWith(`${directory}${sep}`)

/**
 * The plugin's directory, resolved, but only the exact directory the plugin owns:
 * one directory below the harness home. Nothing else is ever inspected or removed.
 * @param env - the process environment that names the harness home.
 * @param home - the operating-system home.
 * @returns the absolute directory.
 * @throws EditorError `unsafe-directory` when the path is not the plugin's own.
 */
function ownedDirectory(env, home) {
  const directory = resolve(dataDirectory(env, home))
  const parent = resolve(resolveDshHome(env, home))
  if (basename(directory) !== DATA_DIRECTORY || dirname(directory) !== parent) throw refused('unsafe-directory', 500)
  return directory
}

/**
 * The configured files that the data directory does not hold, so the dialog can
 * say what deleting it leaves behind.
 * @param config - resolved plugin configuration with `hostsFile` and `knownHostsFile`.
 * @param directory - the data directory.
 * @returns the absolute paths outside the directory, once each.
 */
function configuredOutside(config, directory) {
  const paths = [config?.hostsFile, config?.knownHostsFile]
    .filter((path) => typeof path === 'string' && path.trim() !== '')
    .map((path) => resolve(path))
    .filter((path) => !within(directory, path))
  return [...new Set(paths)]
}

/**
 * Describe the data directory: whether it exists, the names at its top level, and
 * the bytes its files hold. A missing directory is an answer, not a failure.
 * @param config - resolved plugin configuration.
 * @param options - `env` and `home` that locate the directory; the running process's by default.
 * @returns the directory, its entries, and the configured files it does not hold.
 * @throws EditorError when the directory cannot be read, or is not a directory.
 */
export function inspectDataDirectory(config, { env = process.env, home = homedir() } = {}) {
  const directory = ownedDirectory(env, home)
  const outside = configuredOutside(config, directory)
  let info
  try {
    info = lstatSync(directory)
  } catch (error) {
    // A directory that is not there yet has nothing to delete.
    if (error?.code === 'ENOENT') return { directory, exists: false, fileCount: 0, totalBytes: 0, entries: [], outside }
    throw refused('read-failed', 500, { detail: error?.code ?? 'read error' })
  }
  // A link is not the plugin's directory: removing it would remove the link, not what it points at, and
  // the dialog must not claim otherwise.
  if (info.isSymbolicLink() || !info.isDirectory()) throw refused('not-a-directory', 409)
  let names
  try {
    names = readdirSync(directory).sort()
  } catch (error) {
    throw refused('read-failed', 500, { detail: error?.code ?? 'read error' })
  }
  const entries = []
  let fileCount = 0
  let totalBytes = 0
  for (const name of names.slice(0, MAX_ENTRIES)) {
    try {
      const entry = lstatSync(resolve(directory, name))
      if (entry.isDirectory()) {
        entries.push({ name, directory: true })
        continue
      }
      entries.push({ name, size: entry.size })
      fileCount += 1
      totalBytes += entry.size
    } catch {
      // A name that vanished between the listing and its read is not the dialog's to report.
    }
  }
  return { directory, exists: true, fileCount, totalBytes, entries, outside }
}

/**
 * Delete the plugin's data directory, after the confirmation the route requires.
 * The configured files outside the directory stay, as the inspection says.
 * @param config - resolved plugin configuration.
 * @param options - `env` and `home` that locate the directory; the running process's by default.
 * @returns whether anything was deleted, and what the directory held.
 * @throws EditorError when the directory cannot be inspected or removed.
 */
export function deleteDataDirectory(config, options = {}) {
  const inspected = inspectDataDirectory(config, options)
  if (!inspected.exists) return { deleted: false, directory: inspected.directory, fileCount: 0, totalBytes: 0 }
  try {
    rmSync(inspected.directory, { recursive: true, force: true, maxRetries: 3 })
  } catch (error) {
    throw refused('delete-failed', 500, { detail: error?.code ?? 'delete error' })
  }
  return {
    deleted: true,
    directory: inspected.directory,
    fileCount: inspected.fileCount,
    totalBytes: inspected.totalBytes,
  }
}

/**
 * Read the confirmation a delete request carries. The JSON content type is part of
 * the check: a cross-site form post cannot send it without a preflight of its own.
 * @param request - the POST request.
 * @throws EditorError when the body is not a JSON object holding `confirm: true`.
 */
async function confirmed(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) throw refused('unsupported-media-type', 415)
  let text
  try {
    text = await request.text()
  } catch {
    throw refused('invalid-json', 400)
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) throw refused('too-large', 413)
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw refused('invalid-json', 400)
  }
  if (!isRecord(parsed) || parsed.confirm !== true) throw refused('confirmation-required', 400)
}

/**
 * Register the data-directory routes on the Web connection.
 * @param connection - the Host's Web connection, whose `fetch` holds the exact routes.
 * @param config - resolved plugin configuration.
 * @param options - `env` and `home` that locate the directory; `onDeleted` runs after a
 *   deletion, for the caller to register the hosts the now-missing file no longer lists;
 *   `onError` is told of a failure inside a handler that the person cannot act on.
 * @returns the routes' disposers, for the caller to tie to its context.
 */
export function registerDataRoutes(connection, config, { env = process.env, home = homedir(), onDeleted = () => {}, onError = () => {} } = {}) {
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
  return [
    connection.fetch.register({
      path: DATA_ROUTE, methods: ['GET'], requestBody: 'buffered',
      fetch: () => answer(() => inspectDataDirectory(config, { env, home })),
    }),
    connection.fetch.register({
      path: DATA_DELETE_ROUTE, methods: ['POST'], requestBody: 'buffered',
      fetch: (request) => answer(async () => {
        await confirmed(request)
        const result = deleteDataDirectory(config, { env, home })
        if (result.deleted) {
          try {
            onDeleted()
          } catch {
            // The directory is gone. A host list that cannot be refreshed is the caller's to report.
          }
        }
        return result
      }),
    }),
  ]
}
