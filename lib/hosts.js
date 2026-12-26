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
/** A value that passes each field's rule, so every problem of an entry is found in one pass. */
const PASSING = Object.freeze({
  host: 'host',
  port: 22,
  username: 'user',
  password: 'password',
  rootUsername: 'root',
  rootPassword: 'password',
  suPromptPattern: 'pattern',
  fileTransfer: 'scp',
})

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
 * The message for one problem of a host entry. It names the entry, the field
 * and the rule it broke, and never a value.
 * @param alias - the entry's name.
 * @param field - the field the host editor reports.
 * @param rule - the rule the field broke.
 * @returns the message.
 */
function problemMessage(alias, field, rule) {
  if (rule === 'alias') return 'a host entry name may use letters, digits, ".", "_" and "-" only'
  if (rule === 'object') return `hosts[${alias}] must be an object`
  if (rule === 'proxyObject') return `hosts[${alias}].proxy must be an object`
  if (rule === 'proxyType') return `hosts[${alias}].proxy.type must be "socks5"`
  if (rule === 'proxyUsername') return `hosts[${alias}].proxy.username is required when proxy.password is set`
  if (rule === 'proxyPassword') return `hosts[${alias}].proxy.password must be a string`
  // The proxy subfields are reported flat, but a message names them inside the proxy object.
  const path = field.startsWith('proxy') && field !== 'proxy' ? `proxy.${field.charAt(5).toLowerCase()}${field.slice(6)}` : field
  if (rule === 'required') return `hosts[${alias}].${path} must be a non-empty string`
  if (rule === 'port') return `hosts[${alias}].${path} must be an integer from 1 to 65535`
  if (rule === 'account') return `hosts[${alias}].${path} must be an account name`
  if (rule === 'regex') return `hosts[${alias}].${path} must be a regular expression`
  if (rule === 'transfer') return `hosts[${alias}].fileTransfer must be "scp" or "sftp"`
  return `hosts[${alias}].${path} is invalid`
}

/**
 * Check the SOCKS5 proxy of one host and collect every problem.
 *
 * The proxy is optional; when it is present, its account and password are
 * optional too, but a password alone is not a usable authentication.
 * @param raw - the `proxy` value as written.
 * @param problems - the entry's problems, appended to.
 * @returns the proxy settings a session uses, or undefined when a rule is broken.
 */
function inspectProxy(raw, problems) {
  const fail = (field, rule) => problems.push({ field, rule })
  if (!isRecord(raw)) {
    fail('proxy', 'proxyObject')
    return undefined
  }
  const before = problems.length
  if (raw.type !== undefined && raw.type !== 'socks5') fail('proxy', 'proxyType')
  if (typeof raw.host !== 'string' || raw.host.trim() === '') fail('proxyHost', 'required')
  const port = raw.port === undefined ? 1080 : Number(raw.port)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) fail('proxyPort', 'port')
  const username = raw.username
  if (username !== undefined && (typeof username !== 'string' || username.trim() === '')) fail('proxyUsername', 'required')
  if (raw.password !== undefined && typeof raw.password !== 'string') fail('proxyPassword', 'proxyPassword')
  if (raw.password !== undefined && username === undefined) fail('proxyUsername', 'proxyUsername')
  if (problems.length !== before) return undefined
  const proxy = { type: 'socks5', host: raw.host, port }
  if (username !== undefined) {
    proxy.username = username
    proxy.password = raw.password ?? ''
  }
  return proxy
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
 * Check one entry and collect every problem of it.
 *
 * The session switches to the root account with `su` only when both
 * `rootUsername` and `rootPassword` have a value. `rootUsername` still defaults
 * to `root`, so an entry leaves out `rootPassword` to open the login shell of
 * its own account; the session then has that account's identity on the host,
 * which nothing checks.
 * @param alias - entry name.
 * @param raw - entry as written in the file.
 * @returns the validated entry and every problem found; `useSu` tells whether
 *   the session switches to the root account. `entry` is only usable when
 *   `problems` is empty.
 */
export function inspectEntry(alias, raw) {
  const problems = []
  const fail = (field, rule) => problems.push({ field, rule })
  if (typeof alias !== 'string' || !ALIAS.test(alias)) {
    fail('alias', 'alias')
    return { entry: undefined, problems }
  }
  if (!isRecord(raw)) {
    fail('entry', 'object')
    return { entry: undefined, problems }
  }
  const text = (field, value) => {
    if (typeof value !== 'string' || value.trim() === '') {
      fail(field, 'required')
      return PASSING[field]
    }
    return value
  }
  // A su setting that is absent or blank means that the step does not run; any other value must be text.
  const suSetting = (field, value) => {
    if (value === undefined || (typeof value === 'string' && value.trim() === '')) return ''
    if (typeof value !== 'string') {
      fail(field, 'required')
      return PASSING[field]
    }
    return value
  }
  const entry = {
    host: text('host', raw.host),
    port: raw.port === undefined ? 22 : Number(raw.port),
    username: text('username', raw.username),
    password: text('password', raw.password),
    rootUsername: raw.rootUsername === undefined ? 'root' : suSetting('rootUsername', raw.rootUsername),
    rootPassword: suSetting('rootPassword', raw.rootPassword),
    fileTransfer: raw.fileTransfer === undefined ? 'scp' : raw.fileTransfer,
  }
  entry.useSu = entry.rootUsername !== '' && entry.rootPassword !== ''
  if (entry.fileTransfer !== 'scp' && entry.fileTransfer !== 'sftp') fail('fileTransfer', 'transfer')
  if (raw.proxy !== undefined) {
    const proxy = inspectProxy(raw.proxy, problems)
    if (proxy !== undefined) entry.proxy = proxy
  }
  if (!Number.isInteger(entry.port) || entry.port < 1 || entry.port > 65_535) fail('port', 'port')
  if (entry.rootUsername !== '' && !ACCOUNT.test(entry.rootUsername)) fail('rootUsername', 'account')
  if (raw.suPromptPattern !== undefined) {
    const before = problems.length
    const pattern = text('suPromptPattern', raw.suPromptPattern)
    // A pattern that is not text already has its problem; only a text pattern is compiled.
    if (problems.length === before) {
      try {
        new RegExp(pattern, 'i')
      } catch {
        fail('suPromptPattern', 'regex')
      }
      entry.suPromptPattern = pattern
    }
  }
  return { entry, problems }
}

/**
 * Validate one host entry and apply its defaults.
 * @param alias - entry name.
 * @param raw - entry as written in the file.
 * @returns the validated entry; `useSu` tells whether the session switches to the root account.
 * @throws HostsError naming the alias and the offending field.
 */
export function validateEntry(alias, raw) {
  const { entry, problems } = inspectEntry(alias, raw)
  if (problems.length === 0) return entry
  const [first] = problems
  // The alias itself is not an entry field, so its detail carries no alias.
  const detail = first.field === 'alias' ? { field: 'alias', rule: 'alias' } : { alias, field: first.field, rule: first.rule }
  throw new HostsError(problemMessage(alias, first.field, first.rule), detail)
}

/**
 * Resolve one configured alias.
 * @param file - absolute path of the JSON file.
 * @param alias - host to resolve.
 * @returns the validated entry.
 * @throws HostsError when the alias is missing or its entry is invalid.
 */
export function loadEntry(file, alias) {
  if (typeof alias !== 'string' || !ALIAS.test(alias)) throw new HostsError('the host name is not a configured alias')
  const table = readHostTable(file)
  if (!Object.hasOwn(table, alias)) throw new HostsError(`host "${alias}" is not configured`)
  return validateEntry(alias, table[alias])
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
