/**
 * Tests of where this plugin keeps its files: the harness home, the data
 * directory below it, and the paths the configuration resolves to.
 * @module dsh-ssh-session/test/paths
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve, sep } from 'node:path'
import { dataDirectory, expandHome, resolveDshHome } from '../lib/paths.js'
import { Config, resolveConfig } from '../index.js'

/** An absolute path that exists on this platform only as a name. */
const HOME = resolve('/home/user')
/** Another absolute path, for a configured harness home. */
const ELSEWHERE = resolve('/var/lib/dsh')

test('the harness home is $DSH_HOME, then ~/.dsh', () => {
  assert.equal(resolveDshHome({ DSH_HOME: ELSEWHERE }, HOME), ELSEWHERE)
  assert.equal(resolveDshHome({}, HOME), join(HOME, '.dsh'))
  // A blank override would resolve the home to the working directory, so it counts as unset.
  assert.equal(resolveDshHome({ DSH_HOME: '' }, HOME), join(HOME, '.dsh'))
  assert.equal(resolveDshHome({ DSH_HOME: '   ' }, HOME), join(HOME, '.dsh'))
  // Room around the value is not part of the path, and a leading "~" is this user's home.
  assert.equal(resolveDshHome({ DSH_HOME: `  ~${sep}elsewhere  ` }, HOME), join(HOME, 'elsewhere'))
})

test('a configured home is otherwise taken as the path it spells', () => {
  // A named user's home is not this user's, so it stays as written and resolves against the working directory.
  assert.equal(resolveDshHome({ DSH_HOME: `~alice${sep}elsewhere` }, HOME), resolve(`~alice${sep}elsewhere`))
  assert.equal(resolveDshHome({ DSH_HOME: 'relative/home' }, HOME), resolve('relative/home'))
})

test('only a leading tilde naming this user is expanded', () => {
  assert.equal(expandHome('~', HOME), HOME)
  assert.equal(expandHome(`~${sep}hosts.json`, HOME), join(HOME, 'hosts.json'))
  assert.equal(expandHome('~/hosts.json', HOME), join(HOME, 'hosts.json'))
  assert.equal(expandHome(`~alice${sep}hosts.json`, HOME), `~alice${sep}hosts.json`)
  assert.equal(expandHome('a~/b', HOME), 'a~/b')
  assert.equal(expandHome('relative', HOME), 'relative')
})

test('the plugin keeps its files in one directory below the harness home', () => {
  assert.equal(dataDirectory({ DSH_HOME: ELSEWHERE }, HOME), join(ELSEWHERE, 'dsh-ssh-session'))
  assert.equal(dataDirectory({}, HOME), join(HOME, '.dsh', 'dsh-ssh-session'))
})

test('the host file and the trust store default to the data directory', () => {
  const config = resolveConfig({}, { env: { DSH_HOME: ELSEWHERE }, home: HOME })
  assert.equal(config.hostsFile, join(ELSEWHERE, 'dsh-ssh-session', 'ssh-hosts.json'))
  assert.equal(config.knownHostsFile, join(ELSEWHERE, 'dsh-ssh-session', 'known-hosts.json'))
})

test('a relative path resolves in the data directory, never in the package directory', () => {
  const config = resolveConfig({ hostsFile: 'hosts.json', knownHostsFile: 'trust.json' }, { env: {}, home: HOME })
  assert.equal(config.hostsFile, join(HOME, '.dsh', 'dsh-ssh-session', 'hosts.json'))
  assert.equal(config.knownHostsFile, join(HOME, '.dsh', 'dsh-ssh-session', 'trust.json'))
})

test('an absolute path is used as written and a tilde is expanded', () => {
  const elsewhere = resolveConfig(
    { hostsFile: ELSEWHERE, knownHostsFile: `~${sep}known-hosts.json` },
    { env: {}, home: HOME },
  )
  assert.equal(elsewhere.hostsFile, ELSEWHERE)
  assert.equal(elsewhere.knownHostsFile, join(HOME, 'known-hosts.json'))
})

test('the configuration defaults match the documented timings and transfer budget', () => {
  const config = resolveConfig({}, { env: {}, home: HOME })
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
  assert.equal(config.maxReadBytes, 262_144)
  assert.equal(config.scrollbackLines, 2_000)
  assert.equal(config.scrollbackMaxBytes, 1_048_576)
  assert.equal(config.transferTimeoutMs, 600_000)
  assert.equal(config.promptMarker, true)
  // Options given are kept, including a zero hostsRescanMs (the default).
  const tuned = resolveConfig({ hostsRescanMs: 0, transferTimeoutMs: 5_000, promptMarker: false, approval: 'always', hostKeyPolicy: 'strict', autoTrustHostKey: true }, { env: {}, home: HOME })
  assert.equal(tuned.transferTimeoutMs, 5_000)
  assert.equal(tuned.promptMarker, false)
  assert.equal(tuned.approval, 'always')
  assert.equal(tuned.hostKeyPolicy, 'strict')
  assert.equal(tuned.autoTrustHostKey, true)
})

test('the plugin Config schema validates autoTrustHostKey as a live field', () => {
  const parsed = Config['~standard'].validate({ autoTrustHostKey: true, hostsFile: 'hosts.json' })
  assert.equal('issues' in parsed, false)
  assert.equal(parsed.value.autoTrustHostKey.get(), true)
  // Unknown existing config fields stay in the resolved config for resolveConfig to handle.
  assert.equal(parsed.value.hostsFile, 'hosts.json')
  const rejected = Config['~standard'].validate({ autoTrustHostKey: 'yes' })
  assert.ok(Array.isArray(rejected.issues) && rejected.issues.length > 0)
  // A volatile reference passed directly to resolveConfig is read like a plain value.
  assert.equal(resolveConfig({ autoTrustHostKey: { get: () => true } }, { env: {}, home: HOME }).autoTrustHostKey, true)
})

test('the configuration refuses values that could not work and names the field', () => {
  const options = { env: {}, home: HOME }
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
