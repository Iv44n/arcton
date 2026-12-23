import { isThenable } from '../utils/is-thenable.ts'

const encoder = new TextEncoder()

// Node's fetch only accepts Uint8Array chunks.
function toChunk(value: unknown): Uint8Array | undefined {
  if (typeof value === 'string') return encoder.encode(value)
  if (value instanceof Uint8Array) return value
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
}

function describeChunk(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value !== 'object') return typeof value
  return (value as object).constructor?.name ?? 'object'
}

function isAsyncIterable(value: object): value is AsyncIterable<unknown> {
  return Symbol.asyncIterator in value
}

// A generator object (or any iterator), not an array/Map/Set: those have
// Symbol.iterator too but no next().
function isIterator(value: object): value is Iterator<unknown> {
  return (
    Symbol.iterator in value &&
    typeof (value as { next?: unknown }).next === 'function'
  )
}

// Shared by primeIterable and mapResponse so they can't drift. The `in` checks
// come first to reject a plain object cheaply.
export function isStreamableIterable(
  value: unknown
): value is AsyncIterable<unknown> | Iterator<unknown> {
  if (typeof value !== 'object' || value === null) return false
  if (!(isAsyncIterable(value) || isIterator(value))) return false
  return !(
    value instanceof Response ||
    value instanceof Blob ||
    value instanceof FormData ||
    value instanceof URLSearchParams ||
    value instanceof ReadableStream ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value)
  )
}

function iteratorOf(
  source: AsyncIterable<unknown> | Iterator<unknown>
): Iterator<unknown> | AsyncIterator<unknown> {
  return Symbol.asyncIterator in source
    ? source[Symbol.asyncIterator]()
    : (source as Iterator<unknown>)
}

// Marks the replay iterable below so priming is idempotent: a body that was
// already primed is never advanced a second time (that would drop a chunk).
const PRIMED: unique symbol = Symbol('arcton.primed')

// Priming the same generator again returns its replay instead of advancing it.
const replays = new WeakMap<object, AsyncIterable<unknown>>()

function replay(
  iterator: Iterator<unknown> | AsyncIterator<unknown>,
  first: IteratorResult<unknown>
): AsyncIterable<unknown> {
  let pending: IteratorResult<unknown> | undefined = first
  const replayed: AsyncIterable<unknown> & { [PRIMED]: true } = {
    [PRIMED]: true,
    [Symbol.asyncIterator]() {
      return {
        async next() {
          if (pending !== undefined) {
            const step = pending
            pending = undefined
            return step
          }
          return iterator.next()
        },
        async return(value?: unknown) {
          pending = undefined
          return iterator.return
            ? iterator.return(value)
            : { done: true as const, value }
        }
      }
    }
  }
  return replayed
}

// Advances a streamable body to its first result, so the code before a
// generator's first `yield` can still set ctx.response or throw. Anything else
// comes back untouched.
export function primeIterable<T>(value: T): T | Promise<T> {
  if (!isStreamableIterable(value)) return value
  if ((value as { [PRIMED]?: true })[PRIMED]) return value
  const known = replays.get(value)
  if (known !== undefined) return known as unknown as T
  const iterator = iteratorOf(value)
  // A re-iterable source hands out a fresh iterator per request, so only a
  // single-use one is remembered.
  const singleUse = iterator === (value as unknown)
  const first = iterator.next()
  if (isThenable(first)) {
    return Promise.resolve(first).then(step => {
      const wrapped = replay(iterator, step)
      if (singleUse) replays.set(value, wrapped)
      return wrapped as unknown as T
    })
  }
  const wrapped = replay(iterator, first)
  if (singleUse) replays.set(value, wrapped)
  return wrapped as unknown as T
}

// For a body that is never read, so a generator still runs its `finally`.
export function closeIterable(
  source: AsyncIterable<unknown> | Iterator<unknown>
): void {
  try {
    const closed = iteratorOf(source).return?.()
    if (isThenable(closed)) Promise.resolve(closed).catch(() => {})
  } catch {
    // Nothing to do: the body is being discarded anyway.
  }
}

// A single-use body can be materialized more than once (e.g. by a mounting
// app's pipeline), and a second stream would swallow its first chunk.
const streams = new WeakMap<object, ReadableStream<Uint8Array>>()

export function iterableToStream(
  source: AsyncIterable<unknown> | Iterator<unknown>
): ReadableStream<Uint8Array> {
  const cached = streams.get(source)
  if (cached !== undefined) return cached
  const iterator = iteratorOf(source)
  const stream = buildStream(iterator)
  if (
    (source as { [PRIMED]?: true })[PRIMED] ||
    iterator === (source as unknown)
  ) {
    streams.set(source, stream)
  }
  return stream
}

function buildStream(
  iterator: Iterator<unknown> | AsyncIterator<unknown>
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const step = await iterator.next()
      if (step.done) {
        controller.close()
        return
      }
      const chunk = toChunk(step.value)
      if (chunk === undefined) {
        controller.error(
          new TypeError(
            `Cannot stream a chunk of type "${describeChunk(step.value)}": expected string, ArrayBufferView or ArrayBuffer`
          )
        )
        // The stream is dead; let the generator run its cleanup.
        await iterator.return?.()
        return
      }
      controller.enqueue(chunk)
    },
    async cancel() {
      await iterator.return?.()
    }
  })
}
