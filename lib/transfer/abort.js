/**
 * Cancellation of a pending exchange with the remote side of a transfer,
 * whichever protocol it speaks.
 * @module dsh-ssh-session/transfer/abort
 */

/**
 * The error to reject with once a signal is cancelled: the signal's own reason
 * when it has one, so that a transfer's deadline names itself in the error.
 * @param signal - optional cancellation.
 * @returns the error to throw for it.
 */
export function abortError(signal) {
  const reason = signal?.reason
  if (reason instanceof Error) return reason
  if (reason !== undefined) return new Error(String(reason))
  const error = new Error('File transfer was aborted')
  error.name = 'AbortError'
  return error
}

/**
 * Wait for a promise, rejecting when the signal aborts first.
 * @param promise - operation to await.
 * @param signal - optional cancellation.
 * @returns the operation's value.
 */
export function raceAbort(promise, signal) {
  if (signal?.aborted) {
    // The operation may already be in flight and reject later; nobody waits for it now.
    promise?.catch?.(() => {})
    throw abortError(signal)
  }
  if (signal === undefined) return promise
  return new Promise((resolve, reject) => {
    const onAbort = () => { finish(); reject(abortError(signal)) }
    const finish = () => { signal.removeEventListener('abort', onAbort) }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => { finish(); resolve(value) },
      (error) => { finish(); reject(error) },
    )
  })
}
