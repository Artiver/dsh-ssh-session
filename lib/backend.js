/**
 * Terminal registry backend for one configured host alias.
 *
 * The Host process holds the SSH connection itself, so a session needs no local
 * terminal and works in every sandbox mode.
 * @module dsh-ssh-session/backend
 */
import { openChannelSession } from './channel-session.js'
import { loadEntry } from './hosts.js'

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
    const target = loadEntry(config.hostsFile, alias)
    const reason = `Open a root shell on host "${alias}". Every command sent to that session then runs as root on the host without further approval.`
    await services.approve?.(spec.owner, reason, signal)
    const session = await openChannelSession(config, target, signal)
    services.track?.(session)
    return session
  }
}
