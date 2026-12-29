/**
 * Tests of where this plugin keeps its files: the data directory below the
 * harness home, and the paths the configuration resolves to. The home itself
 * is resolved by `@deepseek-ai/dsh-home-paths`; these tests pin what this
 * plugin expects from it.
 * @module dsh-ssh-session/test/paths
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve, sep } from 'node:path'
import { dataDirectory } from '../lib/paths.js'
import { Config, resolveConfig } from '../index.js'

/** An absolute path that exists on this platform only as a name. */
const HOME = resolve('/home/user')
/** Another absolute path, for a configured harness home. */
const ELSEWHERE = resolve('/var/lib/dsh')

/**
 * @param t - the test context.
 * @returns `HOME`, standing in for the operating-system home for the test. `os.homedir()` reads
 *   `HOME` on POSIX and `USERPROFILE` on Windows on every call, so both are set for the test
 *   and restored afterwards.
 */
function fakeHome(t) {
  const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = HOME
  process.env.USERPROFILE = HOME
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })
  return HOME
}

test('the plugin keeps its files in one directory below the harness home', (t) => {
  const home = fakeHome(t)
  assert.equal(dataDirectory({ DSH_HOME: ELSEWHERE }), join(ELSEWHERE, 'dsh-ssh-session'))
  // A blank override would resolve the home to the working directory, so it counts as unset.
  assert.equal(dataDirectory({ DSH_HOME: '' }), join(home, '.dsh', 'dsh-ssh-session'))
  assert.equal(dataDirectory({ DSH_HOME: '   ' }), join(home, '.dsh', 'dsh-ssh-session'))
  assert.equal(dataDirectory({}), join(home, '.dsh', 'dsh-ssh-session'))
})

test('the host file and the trust store default to the data directory', (t) => {
  fakeHome(t)
  const config = resolveConfig({}, { env: { DSH_HOME: ELSEWHERE } })
  assert.equal(config.hostsFile, join(ELSEWHERE, 'dsh-ssh-session', 'ssh-hosts.json'))
  assert.equal(config.knownHostsFile, join(ELSEWHERE, 'dsh-ssh-session', 'known-hosts.json'))
})

test('a relative path resolves in the data directory, never in the package directory', (t) => {
  const home = fakeHome(t)
  const config = resolveConfig({ hostsFile: 'hosts.json', knownHostsFile: 'trust.json' }, { env: {} })
  assert.equal(config.hostsFile, join(home, '.dsh', 'dsh-ssh-session', 'hosts.json'))
  assert.equal(config.knownHostsFile, join(home, '.dsh', 'dsh-ssh-session', 'trust.json'))
})

test('an absolute path is used as written and a tilde is expanded', (t) => {
  const home = fakeHome(t)
  const elsewhere = resolveConfig(
    { hostsFile: ELSEWHERE, knownHostsFile: `~${sep}known-hosts.json` },
    { env: {} },
  )
  assert.equal(elsewhere.hostsFile, ELSEWHERE)
  assert.equal(elsewhere.knownHostsFile, join(home, 'known-hosts.json'))
})

test('the configuration defaults match the documented timings and transfer budget', () => {
  const config = resolveConfig({}, { env: {} })
  assert.equal(config.hostsRescanMs, 0)
  assert.equal(config.hostKeyPolicy, 'tofu')
  assert.equal(config.autoTrustHostKey, false)
  assert.equal(config.approval, 'never')
  assert.equal(config.cols, 160)
  assert.equal(config.rows, 40)
  assert.equal(config.connectTimeoutMs, 20_000)
  assert.equal(config.suPromptTimeoutMs, 30_000)
  assert.equal(config.promptTailGraceMs, 150)
  assert.equal(config.idleSilenceMs, 2_000)
  assert.equal(config.markerIdleMs, 10_000)
  assert.equal(config.timeoutMs, 30_000)
  assert.equal(config.maxReadBytes, 196_608)
  assert.equal(config.scrollbackLines, 2_000)
  assert.equal(config.scrollbackMaxBytes, 1_048_576)
  assert.equal(config.transferTimeoutMs, 600_000)
  assert.equal(config.promptMarker, true)
  // Options given are kept, including a zero hostsRescanMs (the default).
  const tuned = resolveConfig({ hostsRescanMs: 0, transferTimeoutMs: 5_000, promptMarker: false, approval: 'always', hostKeyPolicy: 'strict', autoTrustHostKey: true }, { env: {} })
  assert.equal(tuned.transferTimeoutMs, 5_000)
  assert.equal(tuned.promptMarker, false)
  assert.equal(tuned.approval, 'always')
  assert.equal(tuned.hostKeyPolicy, 'strict')
  assert.equal(tuned.autoTrustHostKey, true)
})

test('the plugin Config schema validates the Settings tab fields as live fields', () => {
  const values = {
    autoTrustHostKey: true,
    maxReadBytes: 65_536,
    connectTimeoutMs: 8_000,
    suPromptTimeoutMs: 5_000,
    transferTimeoutMs: 30_000,
    cols: 120,
    rows: 30,
  }
  const parsed = Config['~standard'].validate({ ...values, hostsFile: 'hosts.json' })
  assert.equal('issues' in parsed, false)
  for (const [field, value] of Object.entries(values)) assert.equal(parsed.value[field].get(), value, field)
  // Unknown existing config fields stay in the resolved config for resolveConfig to handle.
  assert.equal(parsed.value.hostsFile, 'hosts.json')
  const rejected = Config['~standard'].validate({ autoTrustHostKey: 'yes' })
  assert.ok(Array.isArray(rejected.issues) && rejected.issues.length > 0)
  for (const field of ['maxReadBytes', 'connectTimeoutMs', 'suPromptTimeoutMs', 'transferTimeoutMs', 'cols', 'rows']) {
    for (const value of [0, -1, 1.5, '10', Number.MAX_SAFE_INTEGER + 1]) {
      const invalid = Config['~standard'].validate({ [field]: value })
      assert.ok(Array.isArray(invalid.issues) && invalid.issues.length > 0, `${field}=${String(value)}`)
    }
  }
  // An omitted field still reaches the form with its documented default.
  const defaults = Config['~standard'].validate({})
  assert.equal('issues' in defaults, false)
  assert.equal(defaults.value.maxReadBytes.get(), 196_608)
  assert.equal(defaults.value.connectTimeoutMs.get(), 20_000)
  assert.equal(defaults.value.suPromptTimeoutMs.get(), 30_000)
  assert.equal(defaults.value.transferTimeoutMs.get(), 600_000)
  assert.equal(defaults.value.cols.get(), 160)
  assert.equal(defaults.value.rows.get(), 40)
  // Volatile references passed directly to resolveConfig are read like plain values.
  const refs = Object.fromEntries(Object.entries(values).map(([field, value]) => [field, { get: () => value }]))
  const resolved = resolveConfig({ ...refs, hostsFile: 'hosts.json', knownHostsFile: 'trust.json' }, { env: {} })
  for (const [field, value] of Object.entries(values)) assert.equal(resolved[field], value, field)
})

test('the configuration refuses values that could not work and names the field', () => {
  const options = { env: {} }
  for (const field of ['hostsFile', 'knownHostsFile']) {
    for (const value of ['', '   ', 5, null]) {
      assert.throws(() => resolveConfig({ [field]: value }, options), new RegExp(`ssh-session: ${field} must be a non-empty path`))
    }
  }
  assert.throws(() => resolveConfig({ hostKeyPolicy: 'accept-all' }, options), /hostKeyPolicy must be "tofu" or "strict"/)
  assert.throws(() => resolveConfig({ autoTrustHostKey: 'yes' }, options), /autoTrustHostKey must be a boolean/)
  assert.throws(() => resolveConfig({ approval: 'sometimes' }, options), /approval must be "always" or "never"/)
  for (const field of [
    'hostsRescanMs', 'connectTimeoutMs', 'suPromptTimeoutMs', 'promptTailGraceMs', 'idleSilenceMs',
    'markerIdleMs', 'timeoutMs', 'maxReadBytes', 'cols', 'rows', 'scrollbackLines', 'scrollbackMaxBytes', 'transferTimeoutMs',
  ]) {
    for (const value of [-1, 1.5, Number.NaN, '10', null]) {
      assert.throws(() => resolveConfig({ [field]: value }, options), new RegExp(`ssh-session: ${field} must be a positive integer`), `${field}=${String(value)}`)
    }
    if (field !== 'hostsRescanMs') {
      assert.throws(() => resolveConfig({ [field]: 0 }, options), new RegExp(`ssh-session: ${field} must be a positive integer`), `${field}=0`)
    }
  }
  assert.equal(resolveConfig({ hostsRescanMs: 0 }, options).hostsRescanMs, 0)
})
