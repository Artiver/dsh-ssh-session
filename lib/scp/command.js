/**
 * The fixed remote `scp` commands and the quoting of their path arguments.
 *
 * The Host runs `scp -f <path>` to read one file and `scp -t -d <parent>` to
 * write one; each command is assembled here and nowhere else. Every argument
 * is one single-quoted POSIX shell word built from a path that
 * `transfer/path.js` already parsed, and a relative path gets a `./` prefix so
 * it can never be read as an option.
 * @module dsh-ssh-session/scp/command
 */

/**
 * Quote one path argument for a POSIX shell.
 * @param value - already validated path text.
 * @returns a single-quoted shell word.
 */
export function quotePosix(value) {
  if (value.includes('\0')) throw new Error('a shell argument must not contain NUL')
  return `'${value.replaceAll("'", "'\\''")}'`
}

/**
 * The path passed to a remote `scp` command for a parsed path.
 * Relative paths get a `./` prefix so they can never be read as an option.
 * @param parsed - result of parseRemotePath.
 * @returns the unquoted command argument.
 */
function commandPath(parsed) {
  if (parsed.kind === 'absolute') return parsed.normalized
  if (parsed.normalized === '.') return '.'
  return `./${parsed.normalized}`
}

/**
 * The remote source-mode command: `scp -f <path>`.
 * @param parsed - parsed remote source path.
 * @returns the fixed command template with the quoted path.
 */
export function scpSourceCommand(parsed) {
  return `scp -f ${quotePosix(commandPath(parsed))}`
}

/**
 * The remote sink-mode command: `scp -t -d <parent>`. The caller sends the base
 * name in the protocol file header, so the sink writes exactly the requested path.
 * @param parsed - parsed remote destination path.
 * @returns the fixed command template with the quoted parent directory.
 */
export function scpSinkCommand(parsed) {
  const parent = parsed.kind === 'absolute'
    ? parsed.parent
    : parsed.parent === '.' ? '.' : `./${parsed.parent}`
  return `scp -t -d ${quotePosix(parent)}`
}
