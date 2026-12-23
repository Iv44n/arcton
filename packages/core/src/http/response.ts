import type { Body, ResponseContext } from '@arcton/contracts'
import {
  closeIterable,
  isStreamableIterable,
  iterableToStream
} from './stream.ts'

const NO_BODY_STATUSES = new Set([204, 205, 304])

// `null` until `headers` is first read, so mapResponse can tell it was never
// touched. A plain ResponseContext has no slot at all.
const HEADERS_SLOT: unique symbol = Symbol('arcton.headers')

// The initial ctx.response for every request: headers is an accessor so the
// common handler that never touches it doesn't pay for a Headers object.
class LazyResponseContext implements ResponseContext {
  status: number | undefined = undefined;
  [HEADERS_SLOT]: Headers | null = null

  get headers(): Headers {
    return (this[HEADERS_SLOT] ??= new Headers())
  }
  set headers(value: Headers) {
    this[HEADERS_SLOT] = value
  }
}

export function createResponseContext(): ResponseContext {
  return new LazyResponseContext()
}

// Response copies its init headers, so these are shared; never mutate them.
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

  // The handler never touched the headers: nothing to merge.
  if (
    !isFormData &&
    (responseContext as Partial<LazyResponseContext>)[HEADERS_SLOT] === null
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
    // fetch adds its own multipart boundary; an explicit type would break it.
    headers.delete('Content-Type')
  } else if (inferredContentType && !headers.has('Content-Type')) {
    headers.set('Content-Type', inferredContentType)
  }

  if (noBody) {
    body = null
    if (!hadExplicitContentType) headers.delete('Content-Type')
  }

  return new Response(body, { status, headers })
}
