import type { BodyParser } from '@arcton/contracts'
import { PayloadTooLargeError } from '../errors'

export const NO_PARSERS: ReadonlyMap<string, BodyParser> = new Map()

// Matches Bun.serve's own default — the Node adapter otherwise buffers a
// request body with no limit at all.
export const DEFAULT_MAX_BODY_SIZE = 128 * 1024 * 1024

// null means the declared body is over the limit: rejected without reading
// any of it. The HTTP parser frames a body by its Content-Length, so one
// within the limit can't deliver more and needs no further check.
export function enforceBodyLimit(
  request: Request,
  maxBytes: number
): Request | null {
  const header = request.headers.get('content-length')
  const declared = header === null ? NaN : Number(header)
  if (Number.isFinite(declared) && declared > maxBytes) return null
  if (header !== null && /^\d+$/.test(header)) return request
  return limitBodySize(request, maxBytes)
}

// Counts bytes as a chunked/streamed body (no Content-Length) arrives,
// aborting once the running total exceeds the limit.
function limitBodySize(request: Request, maxBytes: number): Request {
  if (!request.body) return request

  let total = 0
  const limited = request.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.byteLength
        if (total > maxBytes) {
          controller.error(new PayloadTooLargeError(maxBytes))
          return
        }
        controller.enqueue(chunk)
      }
    })
  )

  return new Request(request, { body: limited, duplex: 'half' } as RequestInit)
}

// Reads and parses a request body according to Content-Type — separate from
// validation on purpose: Standard Schema validates a value already in
// memory, it has no notion of HTTP or Content-Type. This is the only piece
// that knows about either.
export type ParsedBody =
  | { ok: true; value: unknown }
  | { ok: false; reason: 'unsupported-media-type' | 'invalid-body' }

// Media types are case-insensitive (RFC 9110 §8.3.1) and may carry
// parameters ("; charset=...", "; boundary=...") that don't affect which
// parser applies — both custom registration keys and incoming Content-Type
// headers go through this before ever being compared.
export function normalizeMediaType(contentType: string): string {
  const semicolon = contentType.indexOf(';')
  return (semicolon === -1 ? contentType : contentType.slice(0, semicolon))
    .trim()
    .toLowerCase()
}

// The only media type a route accepts when it declares a bare `body` schema —
// anything else has to be listed in `body.content`.
export const DEFAULT_BODY_MEDIA_TYPE = 'application/json'

const JSON_MEDIA_TYPE = /^application\/(?:.+\+)?json$/

// application/x-www-form-urlencoded and multipart/form-data both resolve to
// FormData — Request.formData() already decodes either per the Fetch spec,
// so there's no reason to hand-roll a separate URLSearchParams path for the
// former.
const BUILTIN_PARSERS: Record<string, BodyParser> = {
  'text/plain': request => request.text(),
  'application/x-www-form-urlencoded': request => request.formData(),
  'multipart/form-data': request => request.formData(),
  'application/octet-stream': request => request.arrayBuffer()
}

function builtinParserFor(mediaType: string): BodyParser | undefined {
  if (JSON_MEDIA_TYPE.test(mediaType)) return request => request.json()
  return BUILTIN_PARSERS[mediaType]
}

export async function parseBody(
  request: Request,
  customParsers: ReadonlyMap<string, BodyParser> = NO_PARSERS,
  mediaType = normalizeMediaType(request.headers.get('content-type') ?? '')
): Promise<ParsedBody> {
  const customParser = customParsers.get(mediaType)
  if (customParser) {
    // A custom parser is user code — a throw propagates uncaught, same as
    // a handler or provide() throwing, instead of being swallowed into a
    // generic 400.
    const value = await customParser(request)
    return value === undefined
      ? { ok: false, reason: 'unsupported-media-type' }
      : { ok: true, value }
  }

  const builtin = builtinParserFor(mediaType)
  if (!builtin) return { ok: false, reason: 'unsupported-media-type' }

  // The built-in parsers throw on malformed input (e.g. request.json()'s
  // SyntaxError on bad JSON) — caught here so the caller gets a typed
  // failure instead of a rejected promise surfacing as an undifferentiated
  // 500.
  try {
    const value = await builtin(request)
    return value === undefined
      ? { ok: false, reason: 'unsupported-media-type' }
      : { ok: true, value }
  } catch (err) {
    if (err instanceof PayloadTooLargeError) throw err
    return { ok: false, reason: 'invalid-body' }
  }
}
