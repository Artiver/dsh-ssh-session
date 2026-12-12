/**
 * Host table for SSH sessions: one JSON file that maps aliases to connection
 * and elevation settings. Validation messages name the alias and the field only;
 * they never include a value or the file path, because tool errors reach the
 * model and the connection details must not.
 * @module dsh-ssh-session/hosts
 */
import { readFileSync, statSync } from 'node:fs'

/** Alias: the only host identifier the model ever sees. */
export const ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
/** An account name is interpolated into the remote `su` command, so it is restricted. */
const ACCOUNT = /^[A-Za-z_][A-Za-z0-9_-]{0,31}$/

/** @param value - anything. @returns whether it is a plain object, as JSON objects parse to. */
export const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * A host-table problem that is safe to show to the model. The detail names the
 * entry, the field and the rule it broke, so the host-file editor can word the
 * problem in the reader's language; the message stays free of any value.
 */
export class HostsError extends Error {
  /**
   * @param message - what is wrong, safe for the model to read.
   * @param detail - `alias`, `field` and `rule` of a field problem.
   */
  constructor(message, detail = {}) {
    super(message)
    this.name = 'HostsError'
    Object.assign(this, detail)
  }
}

/**
 * Parse the text of a host file. A byte order mark, which some Windows editors
 * put in front of UTF-8, is not part of the JSON.
 * @param text - the file's content.
 * @returns the parsed value, or undefined when the text is not JSON.
 */
export function parseHostFileText(text) {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return undefined
  }
}

/**
 * Read and parse the host table.
 * @param file - absolute path of the JSON file.
 * @returns the `hosts` record.
 * @throws HostsError when the file is unreadable, is not JSON or has no `hosts`
 *   record. A file that is not there yet is marked `missing`: an installation
 *   with no hosts configured, which is worth reporting only when someone asks
 *   for a host.
 */
export function readHostTable(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    throw new HostsError(`cannot read the SSH host file (${error?.code ?? 'read error'})`, { missing: error?.code === 'ENOENT' })
  }
  const parsed = parseHostFileText(text)
  if (parsed === undefined) throw new HostsError('the SSH host file is not valid JSON')
  const hosts = isRecord(parsed) ? parsed.hosts : undefined
  if (!isRecord(hosts)) {
    throw new HostsError('the SSH host file must contain an object with a "hosts" record')
  }
  return hosts
}

/**
 * Validate one host entry and apply its defaults.
 *
 * The session switches to the root account with `su` only when both `rootUsername`
 * and `rootPassword` have a value. `rootUsername` still defaults to `root`, so an
 * entry leaves out `rootPassword` to open the login shell of its own account; the
 * session then has that account's identity on the host, which nothing checks.
 * @param alias - entry name.
 * @param raw - entry as written in the file.
 * @returns the validated entry; `useSu` tells whether the session switches to the root account.
 * @throws HostsError naming the alias and the offending field.
 */
export function validateEntry(alias, raw) {
  if (typeof alias !== 'string' || !ALIAS.test(alias)) throw new HostsError('a host entry name may use letters, digits, ".", "_" and "-" only', { field: 'alias', rule: 'alias' })
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new HostsError(`hosts[${alias}] must be an object`, { alias, field: 'entry', rule: 'object' })
  const problem = (field, what, rule) => new HostsError(`hosts[${alias}].${field} ${what}`, { alias, field, rule })
  const text = (field, value) => {
    if (typeof value !== 'string' || value.trim() === '') throw problem(field, 'must be a non-empty string', 'required')
    return value
  }
  // A su setting that is absent or blank means that the step does not run; any other value must be text.
  const suSetting = (field, value) => value === undefined || (typeof value === 'string' && value.trim() === '') ? '' : text(field, value)
  const entry = {
    host: text('host', raw.host),
    port: raw.port === undefined ? 22 : Number(raw.port),
    username: text('username', raw.username),
    password: text('password', raw.password),
    rootUsername: raw.rootUsername === undefined ? 'root' : suSetting('rootUsername', raw.rootUsername),
    rootPassword: suSetting('rootPassword', raw.rootPassword),
  }
  entry.useSu = entry.rootUsername !== '' && entry.rootPassword !== ''
  if (!Number.isInteger(entry.port) || entry.port < 1 || entry.port > 65_535) throw problem('port', 'must be an integer from 1 to 65535', 'port')
  if (entry.rootUsername !== '' && !ACCOUNT.test(entry.rootUsername)) throw problem('rootUsername', 'must be an account name', 'account')
  if (raw.via !== undefined) entry.via = text('via', raw.via)
  if (raw.suPromptPattern !== undefined) {
    const pattern = text('suPromptPattern', raw.suPromptPattern)
    try {
      new RegExp(pattern, 'i')
    } catch {
      throw problem('suPromptPattern', 'must be a regular expression', 'regex')
    }
    entry.suPromptPattern = pattern
  }
  return entry
}

/**
 * Resolve one alias together with its optional jump host.
 * @param file - absolute path of the JSON file.
 * @param alias - host to resolve.
 * @returns the alias, its validated entry and the validated jump entry.
 * @throws HostsError when the alias is missing or an entry is invalid.
 */
export function loadEntry(file, alias) {
  if (typeof alias !== 'string' || !ALIAS.test(alias)) throw new HostsError('the host name is not a configured alias')
  const table = readHostTable(file)
  if (!Object.hasOwn(table, alias)) throw new HostsError(`host "${alias}" is not configured`)
  const entry = validateEntry(alias, table[alias])
  let jump
  if (entry.via !== undefined) {
    if (!Object.hasOwn(table, entry.via)) throw new HostsError(`host "${alias}" jumps through "${entry.via}", which is not configured`)
    jump = validateEntry(entry.via, table[entry.via])
    if (jump.via !== undefined) throw new HostsError(`host "${entry.via}" cannot itself use "via"`)
  }
  return { alias, entry, jump }
}

/**
 * List the aliases that are valid enough to register.
 * @param file - absolute path of the JSON file.
 * @returns valid aliases in sorted order, plus one message per invalid entry.
 * @throws HostsError when the file itself is unreadable.
 */
export function listAliases(file) {
  const table = readHostTable(file)
  const aliases = []
  const problems = []
  for (const key of Object.keys(table).sort()) {
    try {
      validateEntry(key, table[key])
      aliases.push(key)
    } catch (error) {
      problems.push(error instanceof HostsError ? error.message : `hosts[${key}] is invalid`)
    }
  }
  return { aliases, problems }
}

/**
 * Create a reader of alias lists that reads a file again only after its
 * modification time or size changed. A file that could not be read is not
 * remembered, so the next call notices as soon as it is fixed.
 * @param read - the reader behind the cache, `listAliases` unless a test substitutes it.
 * @returns a function that takes the file path and returns what `read` returns;
 *   its `forget(file)` drops what was read from a file, for a write this process
 *   made that may keep the file's size and modification time.
 */
export function aliasReader(read = listAliases) {
  const remembered = new Map()
  const reader = (file) => {
    let stamp
    try {
      const stats = statSync(file)
      stamp = `${stats.mtimeMs}:${stats.size}`
    } catch {
      // A missing file has no stamp, so nothing is remembered for it.
      stamp = undefined
    }
    const last = remembered.get(file)
    if (last !== undefined && last.stamp === stamp) return { aliases: [...last.aliases], problems: [...last.problems] }
    const result = read(file)
    if (stamp !== undefined) remembered.set(file, { stamp, aliases: [...result.aliases], problems: [...result.problems] })
    return result
  }
  reader.forget = (file) => remembered.delete(file)
  return reader
}
