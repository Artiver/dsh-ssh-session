/**
 * Shared fixtures for tests that start the local fake SSH host: a plugin
 * configuration with test timings, and a throwaway session workspace.
 * @module dsh-ssh-session/test/session-support
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ssh2Directory } from './fake-host.mjs'

/** Login and root passwords the fake host accepts by default. */
export const ACCOUNT = { username: 'ubuntu', password: 'login-secret', rootPassword: 'root-secret' }

/**
 * A plugin configuration wired to a temporary host file.
 * @param t - test context that removes the temporary directory afterwards.
 * @param hosts - value of the host file's `hosts` record.
 * @param overrides - configuration overrides.
 * @returns the configuration.
 */
export function configForHosts(t, hosts, overrides = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const hostsFile = join(directory, 'hosts.json')
  writeFileSync(hostsFile, JSON.stringify({ hosts }))
  return {
    hostsFile,
    knownHostsFile: join(directory, 'known-hosts.json'),
    hostKeyPolicy: 'tofu',
    connectTimeoutMs: 8_000,
    suPromptTimeoutMs: 5_000,
    promptTailGraceMs: 60,
    idleSilenceMs: 150,
    markerIdleMs: 500,
    timeoutMs: 3_000,
    maxReadBytes: 65_536,
    scrollbackLines: 100,
    scrollbackMaxBytes: 65_536,
    cols: 120,
    rows: 30,
    promptMarker: true,
    moduleDirs: [ssh2Directory()],
    transferTimeoutMs: 10_000,
    ...overrides,
  }
}

/**
 * A throwaway session workspace.
 * @param t - test context that removes the directory afterwards.
 * @returns helpers to create and inspect files below the workspace root.
 */
export function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ssh-session-workspace-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return {
    root,
    path(name) {
      return join(root, name)
    },
    write(name, content, mode = 0o644) {
      const path = join(root, name)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, content)
      try { chmodSync(path, mode) } catch { // A file system without POSIX modes keeps its own permissions.
      }
      return path
    },
    dir(name) {
      const path = join(root, name)
      mkdirSync(path, { recursive: true })
      return path
    },
  }
}
