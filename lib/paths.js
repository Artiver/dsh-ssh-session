/**
 * Where this plugin keeps the files it owns.
 *
 * The package directory is not a data location. A bundle added from a
 * development directory is a link into the source tree, an update removes and
 * reinstalls the package, and a package is a pnpm artifact either way. Files
 * that must outlive the plugin go under the harness home, in one directory per
 * package, which is where the shipped packages keep theirs.
 *
 * The home follows the harness convention: `$DSH_HOME` when it is set, and
 * `~/.dsh` otherwise, with a blank value counting as unset.
 * @module dsh-ssh-session/paths
 */
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'

/** This plugin's directory below the harness home. */
export const DATA_DIRECTORY = 'dsh-ssh-session'

/**
 * Expand a leading "~" against the operating-system home, leaving the rest of
 * the path as written: a relative path stays relative, so a caller can resolve
 * it against a directory of its own.
 * @param value - a path that may start with "~".
 * @param home - the operating-system home; the real one by default.
 * @returns the path with any leading "~" expanded. A named-user form such as
 *   "~alice/…" is not this user's home, so it stays as written.
 */
export function expandHome(value, home = homedir()) {
  if (value === '~') return home
  if (value.startsWith(`~${sep}`) || value.startsWith('~/')) return join(home, value.slice(2))
  return value
}

/**
 * The harness home: `$DSH_HOME` when it holds anything, and `~/.dsh` otherwise.
 * @param env - the process environment.
 * @param home - the operating-system home.
 * @returns the absolute home. Directories below it are not created here.
 */
export function resolveDshHome(env = process.env, home = homedir()) {
  const configured = env?.DSH_HOME?.trim()
  // A blank override would resolve the home to the working directory, so it counts as unset.
  if (configured !== undefined && configured !== '') return resolve(expandHome(configured, home))
  return join(home, '.dsh')
}

/**
 * The directory holding this plugin's files: `<harness home>/dsh-ssh-session`.
 * @param env - the process environment.
 * @param home - the operating-system home.
 * @returns the absolute directory. It is not created here; whoever writes into
 *   it creates it, with its owner's permissions only.
 */
export function dataDirectory(env = process.env, home = homedir()) {
  return join(resolveDshHome(env, home), DATA_DIRECTORY)
}
