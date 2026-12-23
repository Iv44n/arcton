/** The same rule `await` uses to decide whether to wait on a value. */
export function isThenable<T>(
  value: T | PromiseLike<T>
): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}
