/**
 * Host table for SSH sessions: one JSON file that maps aliases to connection
 * and elevation settings. Validation messages name the alias and the field only;
 * they never include a value or the file path, because tool errors reach the
 * model and the connection details must not.
 * @module dsh-ssh-session/hosts
 */
import { readFileSync, statSync } from 'node:fs'

/** Alias: the only host identifier the model ever sees. */
const ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
/** An account name is interpolated into the remote `su` command, so it is restricted. */
const ACCOUNT = /^[A-Za-z_][A-Za-z0-9_-]{0,31}$/

/** A host-table problem that is safe to show to the model. */
export class HostsError extends Error {
  constructor(message) {
    super(message)
    this.name = 'HostsError'
  }
}

/**
 * Read and parse the host table.
 * @param file - absolute path of the JSON file.
 * @returns the `hosts` record.
 * @throws HostsError when the file is unreadable, is not JSON or has no `hosts` record.
 */
export function readHostTable(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    throw new HostsError(`cannot read the SSH host file (${error?.code ?? 'read error'})`)
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new HostsError('the SSH host file is not valid JSON')
  }
  const hosts = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed.hosts : undefined
  if (hosts === null || typeof hosts !== 'object' || Array.isArray(hosts)) {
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
  if (typeof alias !== 'string' || !ALIAS.test(alias)) throw new HostsError('a host entry name may use letters, digits, ".", "_" and "-" only')
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new HostsError(`hosts[${alias}] must be an object`)
  const problem = (field, what) => new HostsError(`hosts[${alias}].${field} ${what}`)
  const text = (field, value) => {
    if (typeof value !== 'string' || value.trim() === '') throw problem(field, 'must be a non-empty string')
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
    useSu: false,
  }
  entry.useSu = entry.rootUsername !== '' && entry.rootPassword !== ''
  if (!Number.isInteger(entry.port) || entry.port < 1 || entry.port > 65_535) throw problem('port', 'must be an integer from 1 to 65535')
  if (entry.rootUsername !== '' && !ACCOUNT.test(entry.rootUsername)) throw problem('rootUsername', 'must be an account name')
  if (raw.via !== undefined) entry.via = text('via', raw.via)
  if (raw.suPromptPattern !== undefined) {
    const pattern = text('suPromptPattern', raw.suPromptPattern)
    try {
      new RegExp(pattern, 'i')
    } catch {
      throw problem('suPromptPattern', 'must be a regular expression')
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
 * @returns a function that takes the file path and returns what `read` returns.
 */
export function aliasReader(read = listAliases) {
  const remembered = new Map()
  return (file) => {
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
}
