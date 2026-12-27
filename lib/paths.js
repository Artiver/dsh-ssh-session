/**
 * Where this plugin keeps the files it owns.
 *
 * The package directory is not a data location. A bundle added from a
 * development directory is a link into the source tree, an update removes and
 * reinstalls the package, and a package is a pnpm artifact either way. Files
 * that must outlive the plugin go under the harness home, in one directory per
 * package, which is where the shipped packages keep theirs.
 *
 * The home itself is resolved by `@deepseek-ai/dsh-home-paths`, the library
 * every DSH package uses for that, so this plugin agrees with the rest of the
 * harness wherever `$DSH_HOME` points: the variable when it holds anything,
 * and `~/.dsh` otherwise, with a blank value counting as unset.
 * @module dsh-ssh-session/paths
 */
import { join } from 'node:path'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'

/** This plugin's directory below the harness home. */
export const DATA_DIRECTORY = 'dsh-ssh-session'

/**
 * The directory holding this plugin's files: `<harness home>/dsh-ssh-session`.
 * @param env - the process environment, whose `DSH_HOME` names the harness home.
 * @returns the absolute directory. It is not created here; whoever writes into
 *   it creates it, with its owner's permissions only.
 */
export function dataDirectory(env = process.env) {
  return join(resolveDshHome(undefined, env), DATA_DIRECTORY)
}
