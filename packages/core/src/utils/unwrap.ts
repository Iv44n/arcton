interface Peek {
  (promise: Promise<unknown>): unknown
  status(promise: Promise<unknown>): 'pending' | 'fulfilled' | 'rejected'
}

const peek = (globalThis as { Bun?: { peek?: Peek } }).Bun?.peek
const status = peek?.status

/**
 * The value of a promise that is already fulfilled, where the runtime can tell:
 * an `async` function that never waited needs no waiting for. Anything else is
 * returned as it is.
 */
export function unwrap<T>(value: T | Promise<T>): T | Promise<T> {
  return status !== undefined &&
    value instanceof Promise &&
    status(value) === 'fulfilled'
    ? (peek!(value) as T)
    : value
}
