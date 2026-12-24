import type { LogLevel } from './levels.ts'

export interface LogRecord {
  level: LogLevel
  time: string
  msg: string
  [key: string]: unknown
}

// `JSON.stringify` for any value a caller may log: it throws on a circular
// reference or a bigint, and turns an `Error` into `{}`. All handled in one
// replacer pass: this is the one stringify call per line the hot path gets.
export function stringify(input: unknown): string {
  // The objects around the current value. Only one of those is circular; the
  // same object in two places isn't.
  const ancestors: unknown[] = []
  return JSON.stringify(input, function (this: unknown, _key, value) {
    if (typeof value === 'bigint') return value.toString()
    if (typeof value !== 'object' || value === null) return value

    while (ancestors.length > 0 && ancestors.at(-1) !== this) ancestors.pop()
    if (ancestors.includes(value)) return '[Circular]'

    if (value instanceof Error) {
      // `name` is inherited from `Error.prototype` ("Error") unless a
      // subclass sets it as its own property — most don't bother, so
      // `constructor.name` is what actually identifies a custom error type
      // like `NotFoundError` in the common case. An explicit override is
      // still respected when present.
      const name = Object.hasOwn(value, 'name')
        ? value.name
        : value.constructor.name
      return { name, message: value.message, stack: value.stack }
    }
    ancestors.push(value)
    return value
  })
}

export function serializeRecord(record: LogRecord): string {
  return stringify(record)
}
