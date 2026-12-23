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

// `new URL(target, base)` would read `//x/path` as authority `x`, so only the
// path and query are taken from the request-target.
const AUTHORITY = /^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::\d+)?$/

function toRequestUrl(req: IncomingMessage, fallbackHost: string): URL {
  const host = req.headers.host ?? fallbackHost
  if (!AUTHORITY.test(host)) throw new Error('Invalid Host header')
  const target = req.url ?? '/'
  return new URL(`http://${host}${target.startsWith('/') ? '' : '/'}${target}`)
}

// Request throws on a GET/HEAD with a body. An absent body has to be `null`.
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
