import type { BodyParser } from '@arcton/contracts'
import { PayloadTooLargeError } from './errors.ts'

export const NO_PARSERS: ReadonlyMap<string, BodyParser> = new Map()

export type ParsedBody =
  | { ok: true; value: unknown }
  | { ok: false; reason: 'unsupported-media-type' | 'invalid-body' }

// Case-insensitive, parameters ignored (RFC 9110 §8.3.1).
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
    // User code: a throw propagates instead of becoming a 400.
    const value = await customParser(request)
    return value === undefined
      ? { ok: false, reason: 'unsupported-media-type' }
      : { ok: true, value }
  }

  const builtin = builtinParserFor(mediaType)
  if (!builtin) return { ok: false, reason: 'unsupported-media-type' }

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
