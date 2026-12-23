import { isThenable } from '../utils/is-thenable.ts'

const encoder = new TextEncoder()

// Every chunk must reach the runtime as a Uint8Array: Node's fetch rejects
// anything else ("Received non-Uint8Array chunk") while Bun accepts strings,
// so normalizing here makes both behave the same.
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

// Exactly what mapResponse streams: an async iterable or an iterator that is
// not one of the body types handled before it (ReadableStream is itself
// async-iterable; Map/Set/arrays/typed arrays/URLSearchParams have no next()).
// primeIterable and mapResponse both go through this, so they cannot drift.
// The `in` checks come first so a plain object is rejected cheaply.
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

// original iterable -> its replay: priming the same source object again (a
// middleware re-returning the generator it got from the handler) must hand
// back the replay, not advance the already-started iterator a second time.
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

// Advances a streamable body to its first result before it is materialized,
// so the code in front of a generator's first `yield` (header/status writes,
// auth, a throw) runs while ctx.response is still being built. The returned
// iterable replays that first result, then continues with the same iterator;
// its return() reaches the generator so cancel() still runs `finally`.
// Anything that is not streamable comes back untouched — no allocation, no
// Promise. A sync iterator primes synchronously; an async one yields a Promise.
// A throw from next() is thrown (sync) or rejected (async), exactly like a
// throwing handler.
export function primeIterable<T>(value: T): T | Promise<T> {
  if (!isStreamableIterable(value)) return value
  if ((value as { [PRIMED]?: true })[PRIMED]) return value
  const known = replays.get(value)
  if (known !== undefined) return known as unknown as T
  const iterator = iteratorOf(value)
  // A re-iterable source (iterator !== value) hands out a fresh iterator per
  // request, so its replay belongs to this request alone and is never stored
  // under the shared source. Only a single-use iterator (a generator object)
  // is remembered, so re-priming that same object cannot advance it twice.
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

// For a body that will never be read (no-body status, invalid status): close
// the iterator so a primed generator runs its `finally`. return() on a
// generator that never started doesn't run its body.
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

// Pull-based: one next() per pull, so a slow client backpressures the
// handler. cancel() calls return() so a generator's `finally` runs when the
// client goes away (SSE cleanup).
//
// One stream per single-use body: a body can be materialized more than once
// (an inner pipeline, then a mounting app's pipeline, or a middleware
// returning the same body after next()). A fresh stream each time would pull
// the shared iterator at construction and swallow its first chunk, so the
// same body reuses its stream, as a returned ReadableStream naturally does.
// Only bodies tied to one request are cached: a primed replay or an object
// that is its own iterator. A re-iterable source shared across requests
// (a module-level `{ async *[Symbol.asyncIterator]() }`) gets a fresh
// iterator, and so a fresh stream, every time.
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
