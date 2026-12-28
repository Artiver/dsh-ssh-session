/**
 * Terminal registry backend for one configured host alias.
 *
 * The Host process holds the SSH connection itself, so a session needs no local
 * terminal and works in every sandbox mode.
 * @module dsh-ssh-session/ssh/backend
 */
import { openChannelSession } from './session.js'
import { loadEntry } from '../hosts.js'

/** Opens each registry session on one configured host alias. */
export class SshBackend {
  /**
   * @param alias - configured host alias.
   * @param config - resolved plugin configuration.
   * @param services - SSH-independent collaborators: approval and session tracking.
   */
  constructor(alias, config, services) {
    this.alias = alias
    this.config = config
    this.services = services
    this.type = `ssh/${alias}`
  }

  /**
   * Create an unpublished session, or reject without leaving anything behind.
   * @param spec - registry spawn request.
   * @returns the session once the remote root shell is ready.
   * @throws Error when the host entry is invalid, approval is refused, or the host cannot be reached.
   */
  async spawn(spec) {
    const signal = spec.signal ?? new AbortController().signal
    signal.throwIfAborted()
    const { alias, config, services } = this
    // Validate before anything is opened, so an unusable entry leaves nothing behind.
    const entry = loadEntry(config.hostsFile, alias)
    // The shell's privileges follow the entry: su switches to the root account only when a root password is configured.
    const shell = entry.useSu ? 'a root shell' : 'the shell of its login account'
    const reason = `Open ${shell} on host "${alias}". Every command sent to that session then runs on the host without further approval.`
    await services.approve?.(spec.owner, reason, signal)
    const confirmHostKey = services.confirmHostKey === undefined
      ? undefined
      : (error, connectSignal) => services.confirmHostKey(spec.owner, alias, error, connectSignal, 'terminal_open')
    const session = await openChannelSession(config, entry, signal, { confirmHostKey })
    services.track?.(session)
    return session
  }
}
