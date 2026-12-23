import type { IncomingMessage } from 'node:http'
import { Readable } from 'node:stream'

function toWebHeaders(raw: IncomingMessage['headers']): Headers {
  const headers = new Headers()
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      for (const v of value) headers.append(key, v)
    } else {
      headers.append(key, value)
    }
  }
  return headers
}

function announcesBody(req: IncomingMessage): boolean {
  return (
    req.headers['transfer-encoding'] !== undefined ||
    Number(req.headers['content-length']) > 0
  )
}

// Only path and query are taken from the request-target — resolving it
// against a base with `new URL(target, base)` would read `//x/path` as
// authority `x` and drop the first segment.
const AUTHORITY = /^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::\d+)?$/

function toRequestUrl(req: IncomingMessage, fallbackHost: string): URL {
  const host = req.headers.host ?? fallbackHost
  if (!AUTHORITY.test(host)) throw new Error('Invalid Host header')
  const target = req.url ?? '/'
  return new URL(`http://${host}${target.startsWith('/') ? '' : '/'}${target}`)
}

// GET/HEAD can't carry a body — the Request constructor throws if one is
// passed. Any other method only gets one if the request announces it, so an
// absent body is `null` here just as it is on Bun.
export function toWebRequest(
  req: IncomingMessage,
  fallbackHost: string
): Request {
  const url = toRequestUrl(req, fallbackHost)
  const method = req.method ?? 'GET'
  const hasBody = method !== 'GET' && method !== 'HEAD' && announcesBody(req)

  return new Request(url.toString(), {
    method,
    headers: toWebHeaders(req.headers),
    ...(hasBody
      ? { body: Readable.toWeb(req) as ReadableStream, duplex: 'half' }
      : {})
  } as RequestInit)
}
