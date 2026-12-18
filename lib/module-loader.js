/**
 * Loader for the plugin's optional CommonJS dependencies.
 *
 * `@electerm/ssh2` and `socks` are runtime dependencies that a bundle installed
 * from a development directory may not resolve from the plugin directory. Each
 * is loaded through CommonJS `require` from the `node_modules` directories the
 * caller names, then through a bare import, so a loader that synthesizes ESM
 * named exports from the CommonJS package cannot change the constructor. One
 * copy of that search keeps the two clients from drifting apart.
 * @module dsh-ssh-session/module-loader
 */
import { createRequire } from 'node:module'
import { join } from 'node:path'

/**
 * Whether a module load failed because Node could not resolve the specifier at
 * all, as opposed to the module throwing while it loaded. Only the former may
 * fall through to the next candidate: a broken installation must be reported.
 * @param error - the error the import or require threw.
 * @returns true when the module is simply not installed.
 */
export function notInstalled(error) {
  // A package that can only be imported is left to the import fallback below.
  return error?.code === 'ERR_MODULE_NOT_FOUND' || error?.code === 'MODULE_NOT_FOUND' || error?.code === 'ERR_REQUIRE_ESM'
}

/**
 * The named constructor of a loaded module. The package is CommonJS, and an ESM
 * import of it may expose the constructor as a named export, as the default
 * export, or as a member of the default export, depending on the loader that
 * performs the import.
 * @param module - the loaded module or its exports.
 * @param name - the export name of the constructor.
 * @returns the constructor, or undefined when the module does not export it.
 */
function exportOf(module, name) {
  for (const candidate of [module?.[name], module?.default?.[name], module?.default]) {
    if (typeof candidate === 'function') return candidate
  }
  return undefined
}

/**
 * Load one optional dependency's constructor.
 * @param options - the directories that may hold the module, the npm names to try
 *   in order, the export name of the constructor, and the explanation to throw.
 * @returns a module-shaped object whose named export is the constructor.
 * @throws Error with the explanation when none of the candidates resolves it.
 */
export async function loadOptional({ directories = [], specifiers, exportName, missing }) {
  for (const directory of directories) {
    if (directory === undefined || directory === '') continue
    const require = createRequire(join(directory, 'package.json'))
    for (const specifier of specifiers) {
      try {
        const found = exportOf(require(specifier), exportName)
        if (found !== undefined) return { [exportName]: found }
      } catch (error) {
        if (!notInstalled(error)) throw error
        // Try the next specifier and directory.
      }
    }
  }
  for (const specifier of specifiers) {
    try {
      const found = exportOf(await import(specifier), exportName)
      if (found !== undefined) return { [exportName]: found }
    } catch (error) {
      if (!notInstalled(error)) throw error
      // The plugin directory may hold no node_modules; the caller names other locations.
    }
  }
  throw new Error(missing)
}
