import type { Body, ResponseContext } from '@arcton/contracts'
import {
  createResponseHeaders,
  recordedHeaders,
  toNativeHeaders
} from './response-headers.ts'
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
    return (this[HEADERS_SLOT] ??= createResponseHeaders())
  }
  set headers(value: Headers) {
    this[HEADERS_SLOT] = value
  }
}

export function createResponseContext(): ResponseContext {
  return new LazyResponseContext()
}

// Response copies its init headers, so these are shared; never mutate them.
const TEXT_TYPE = 'text/plain;charset=utf-8'
const JSON_TYPE = 'application/json;charset=utf-8'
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

// Bun gives Response.json() this same type, and builds it faster than a string
// body with its own headers.
const JSON_IS_TYPED =
  Response.json(null).headers.get('Content-Type') === JSON_TYPE

function isPlainObject(value: unknown): value is object {
  if (typeof value !== 'object' || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === Array.prototype
}

// `null`: the handler never touched them.
function headersOf(responseContext: ResponseContext): Headers | null {
  const lazy = (responseContext as Partial<LazyResponseContext>)[HEADERS_SLOT]
  return lazy === undefined ? responseContext.headers : lazy
}

function jsonResponse(result: object, headers: Headers | null): Response {
  if (headers === null) return Response.json(result)
  const recorded = recordedHeaders(headers)
  // They win over the default type, and are copied.
  if (!recorded)
    return Response.json(result, { headers: toNativeHeaders(headers) })
  const response = Response.json(result)
  recorded.applyTo(response.headers)
  return response
}

/** Whether the handler left both the status and the headers alone. */
export function isUntouched(responseContext: ResponseContext): boolean {
  return (
    (responseContext as Partial<LazyResponseContext>)[HEADERS_SLOT] === null &&
    responseContext.status === undefined
  )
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

/**
 * The response to a plain object or array with no status set, the usual one:
 * nothing in it needs the checks and the priming the rest goes through.
 */
export function plainJsonResponse(
  result: Body | void,
  responseContext: ResponseContext
): Response | undefined {
  if (
    JSON_IS_TYPED &&
    responseContext.status === undefined &&
    isPlainObject(result) &&
    !isStreamableIterable(result)
  ) {
    return jsonResponse(result, headersOf(responseContext))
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
  const headers = headersOf(responseContext)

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

  const recorded = headers === null ? undefined : recordedHeaders(headers)
  // Nothing to merge, or only what can be set on the final Response.
  if (!isFormData && (headers === null || recorded !== undefined)) {
    const response =
      noBody || inferredContentType === undefined
        ? new Response(noBody ? null : body, { status })
        : new Response(body, {
            status,
            headers: sharedHeadersFor(inferredContentType)
          })
    recorded?.applyTo(response.headers)
    return response
  }

  const native = headers === null ? new Headers() : toNativeHeaders(headers)
  if (noBody) body = null
  if (isFormData) {
    // fetch adds its own multipart boundary; an explicit type would break it.
    const withoutType = new Headers(native)
    withoutType.delete('Content-Type')
    return new Response(body, { status, headers: withoutType })
  }

  // Response copies its init headers, so the handler's own are never mutated.
  const response = new Response(body, { status, headers: native })
  if (inferredContentType && !noBody && !native.has('Content-Type')) {
    response.headers.set('Content-Type', inferredContentType)
  }
  return response
}
