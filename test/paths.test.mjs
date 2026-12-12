/**
 * Tests of where this plugin keeps its files: the harness home, the data
 * directory below it, and the paths the configuration resolves to.
 * @module dsh-ssh-session/test/paths
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve, sep } from 'node:path'
import { dataDirectory, resolveDshHome } from '../lib/paths.js'
import { resolveConfig } from '../index.js'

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
