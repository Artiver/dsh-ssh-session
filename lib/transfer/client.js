/**
 * The SSH connection of a transfer, shared by the SCP and SFTP implementations.
 * @module dsh-ssh-session/transfer/client
 */
import { connectEntry, endConnection } from '../ssh/client.js'
import { abortError } from './abort.js'

/**
 * Run one action with a dedicated connection; an abort ends the connection so
 * pending protocol reads and writes cannot outlive the transfer.
 * @param config - resolved plugin configuration.
 * @param entry - validated host entry.
 * @param signal - transfer cancellation.
 * @param action - receives the connected client.
 * @param options - optional connection callbacks, such as confirming a changed host key.
 * @returns the action's result.
 */
export async function withTransferClient(config, entry, signal, action, options = {}) {
  if (signal?.aborted) throw abortError(signal)
  let client
  try {
    client = await connectEntry(config, entry, signal, options)
  } catch (error) {
    if (signal?.aborted) throw abortError(signal)
    throw error
  }
  const onAbort = () => { endConnection(client) }
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    return await action(client)
  } catch (error) {
    if (signal?.aborted) throw abortError(signal)
    throw error
  } finally {
    signal?.removeEventListener('abort', onAbort)
    endConnection(client)
  }
}
