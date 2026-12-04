// Maps a handler's return value to a Response.
//
// The narrowing order below is load-bearing: every instanceof/isView
// check runs before the generic `typeof === "object"` branch, because
// Response, Blob, Uint8Array, ArrayBuffer, DataView, FormData,
// URLSearchParams and ReadableStream are all objects — if any of them fell
// through to the JSON branch, JSON.stringify would silently produce garbage
// (e.g. `{"0":1,"1":2}` for a Uint8Array, `{}` for an ArrayBuffer).
// Map/Set/WeakMap/WeakSet are rejected and async iterables / generator
// objects are streamed (isStreamableIterable), both ahead of the JSON
// fallback, for the same reason: JSON.stringify turns them into `{}`. ReadableStream is
// checked before them because it is itself async-iterable.

import type { Body, ResponseContext } from '@arcton/contracts'

const NO_BODY_STATUSES = new Set([204, 205, 304])

// Slot behind the lazy `headers` accessor: null until the Headers object is
// first read (or assigned), then the Headers. mapResponse reads the slot
// instead of `headers` so it can tell "never touched" without creating one.
// A ResponseContext from anywhere else (a user's `{ headers }`, resolveError's)
// has no slot at all, which is why "never created" is `=== null`, not falsy.
const HEADERS_SLOT: unique symbol = Symbol('arcton.headers')

type LazyResponseContext = ResponseContext & {
  [HEADERS_SLOT]?: Headers | null
}

// The initial ctx.response for every request. A plain object — headers is
// an accessor so the common handler that never touches ctx.response.headers
// doesn't pay for a Headers object. All keys are in the literal so the
// object's shape stays stable.
export function createResponseContext(): ResponseContext {
  const response: LazyResponseContext = {
    status: undefined,
    [HEADERS_SLOT]: null,
    get headers(): Headers {
      return (this[HEADERS_SLOT] ??= new Headers())
    },
    set headers(value: Headers) {
      this[HEADERS_SLOT] = value
    }
  }
  return response
}

// Prebuilt init headers for the no-handler-headers fast path. Response
// copies its init headers, so one shared instance per inferred type is safe
// as long as nothing here ever mutates it.
const TEXT_TYPE = 'text/plain; charset=UTF-8'
const JSON_TYPE = 'application/json; charset=UTF-8'
const OCTET_TYPE = 'application/octet-stream'
const TEXT_HEADERS = new Headers({ 'Content-Type': TEXT_TYPE })
const JSON_HEADERS = new Headers({ 'Content-Type': JSON_TYPE })
const OCTET_HEADERS = new Headers({ 'Content-Type': OCTET_TYPE })

function sharedHeadersFor(
  contentType: string
): Headers | Record<string, string> {
  switch (contentType) {
    case TEXT_TYPE:
      return TEXT_HEADERS
    case JSON_TYPE:
      return JSON_HEADERS
    case OCTET_TYPE:
      return OCTET_HEADERS
    default:
      // A Blob's own type: arbitrary, so not worth caching.
      return { 'Content-Type': contentType }
  }
}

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

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  )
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
function closeIterable(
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

function iterableToStream(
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

function rejectCollection(result: object): void {
  let hint: string | undefined
  if (result instanceof Map) hint = 'Map (use Object.fromEntries(map))'
  else if (result instanceof Set) hint = 'Set (use [...set])'
  else if (result instanceof WeakMap) hint = 'WeakMap (it cannot be enumerated)'
  else if (result instanceof WeakSet) hint = 'WeakSet (it cannot be enumerated)'
  if (hint) {
    throw new Error(
      `Cannot serialize handler result of type ${hint} to a Response body; convert it to a plain object or array first`
    )
  }
}

export function mapResponse(
  result: Body | void,
  responseContext: ResponseContext
): Response {
  // Escape hatch: returned as-is, ctx.response (status AND headers) is
  // entirely ignored — there is no merge, no status validation.
  if (result instanceof Response) {
    return result
  }

  const status = responseContext.status ?? 200
  if (!Number.isInteger(status) || status < 200 || status > 599) {
    if (isStreamableIterable(result)) closeIterable(result)
    throw new Error(
      `Invalid response status ${status}: must be an integer between 200 and 599`
    )
  }
  const noBody = NO_BODY_STATUSES.has(status)

  let body: Bun.BodyInit | null
  let inferredContentType: string | undefined
  let isFormData = false

  if (result === null || result === undefined) {
    body = null
  } else if (typeof result === 'string') {
    body = result
    inferredContentType = TEXT_TYPE
  } else if (result instanceof Blob) {
    body = result
    inferredContentType = result.type || OCTET_TYPE
  } else if (result instanceof FormData) {
    body = result
    isFormData = true
  } else if (result instanceof URLSearchParams) {
    body = result
  } else if (ArrayBuffer.isView(result)) {
    body = result as Bun.BodyInit
    inferredContentType = OCTET_TYPE
  } else if (result instanceof ArrayBuffer) {
    body = result
    inferredContentType = OCTET_TYPE
  } else if (result instanceof ReadableStream) {
    body = result
    inferredContentType = OCTET_TYPE
  } else if (isStreamableIterable(result)) {
    // A no-body status never reads the iterator: close it (a primed
    // generator then runs its `finally`; an unstarted one just completes).
    if (noBody) {
      closeIterable(result)
      body = null
    } else {
      body = iterableToStream(result)
    }
    inferredContentType = OCTET_TYPE
  } else if (typeof result === 'object') {
    rejectCollection(result)
    body = JSON.stringify(result)
    inferredContentType = JSON_TYPE
  } else {
    throw new Error(
      `Cannot serialize handler result of type "${typeof result}" to a Response body`
    )
  }

  // Fast path: the handler never read ctx.response.headers, so there is
  // nothing to merge — hand Response a shared, prebuilt Headers (it copies
  // them) instead of building one per request.
  if (
    !isFormData &&
    (responseContext as LazyResponseContext)[HEADERS_SLOT] === null
  ) {
    if (noBody) return new Response(null, { status })
    if (inferredContentType === undefined) return new Response(body, { status })
    return new Response(body, {
      status,
      headers: sharedHeadersFor(inferredContentType)
    })
  }

  // Explicit-ness is judged against the headers the handler actually set,
  // before any inferred Content-Type below is merged in on top of the clone.
  const hadExplicitContentType = responseContext.headers.has('Content-Type')
  const headers = new Headers(responseContext.headers)

  if (isFormData) {
    // fetch generates its own `multipart/form-data; boundary=...`; an
    // explicit Content-Type would prevent that and break the body, so it's
    // dropped on purpose even if the handler set one. Footgun declared.
    headers.delete('Content-Type')
  } else if (inferredContentType && !headers.has('Content-Type')) {
    headers.set('Content-Type', inferredContentType)
  }

  if (noBody) {
    body = null
    // Explicit headers the handler set (e.g. Content-Length: 0) pass through
    // untouched; an inferred Content-Type is discarded — no sense announcing
    // a type for a body that no longer exists.
    if (!hadExplicitContentType) headers.delete('Content-Type')
  }

  return new Response(body, { status, headers })
}
