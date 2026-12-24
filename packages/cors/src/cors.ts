import type { Middleware } from '@arcton/contracts'

export type CorsOrigin =
  '*' | string | string[] | ((origin: string, request: Request) => boolean)

export interface CorsOptions {
  origin?: CorsOrigin
  methods?: string[]
  allowedHeaders?: string[]
  exposedHeaders?: string[]
  credentials?: boolean
  maxAge?: number
  preflight?: boolean
}

function isOriginAllowed(
  origin: CorsOrigin,
  requestOrigin: string,
  request: Request
): boolean {
  if (origin === '*') return true
  if (typeof origin === 'string') return origin === requestOrigin
  if (Array.isArray(origin)) return origin.includes(requestOrigin)
  return origin(requestOrigin, request)
}

// Access-Control-Allow-Origin can't be "*" for every request whose Origin
// varies (an array or a function) without breaking caching — Vary: Origin
// tells a cache the response depends on the request's Origin, not just its
// URL. Not needed for the "*" case: that response never varies by origin.
function applyOriginHeaders(
  headers: Headers,
  origin: CorsOrigin,
  requestOrigin: string
): void {
  if (origin === '*') {
    headers.set('Access-Control-Allow-Origin', '*')
    return
  }
  headers.set('Access-Control-Allow-Origin', requestOrigin)
  if (!/(^|,)\s*origin\s*(,|$)/i.test(headers.get('Vary') ?? '')) {
    headers.append('Vary', 'Origin')
  }
}

// Read by @arcton/core when the request ends in an error: next() rejects then,
// so there is no response here to add headers to.
const ERROR_HEADERS = Symbol.for('arcton.errorHeaders')

export function cors(options: CorsOptions = {}): Middleware {
  const origin = options.origin ?? '*'
  const credentials = options.credentials ?? false
  const preflight = options.preflight ?? true
  const allowMethods = options.methods?.join(', ')
  const allowHeaders = options.allowedHeaders?.join(', ')
  const exposeHeaders = options.exposedHeaders?.length
    ? options.exposedHeaders.join(', ')
    : undefined
  const maxAge =
    options.maxAge === undefined ? undefined : String(options.maxAge)

  // A credentialed response can't use the wildcard — the browser rejects
  // it. Checked once here, at setup, not per-request.
  if (origin === '*' && credentials) {
    throw new TypeError(
      'CORS: credentials cannot be enabled when origin is "*"'
    )
  }

  return async (ctx, next) => {
    const requestOrigin = ctx.request.headers.get('origin')
    if (requestOrigin === null) return next() // not a CORS request at all

    const allowed = isOriginAllowed(origin, requestOrigin, ctx.request)

    // Access-Control-Request-Method is what makes an OPTIONS request an
    // actual CORS preflight, not just a plain OPTIONS a route might handle
    // itself (e.g. app.options(path, handler)) — only that gets intercepted.
    const isPreflight =
      preflight &&
      ctx.request.method === 'OPTIONS' &&
      ctx.request.headers.has('access-control-request-method')

    if (isPreflight) {
      // Origin rejected: no CORS headers, so the browser blocks the actual
      // request client-side — not Arcton's job to report why.
      if (!allowed) return new Response(null, { status: 204 })

      const headers = new Headers()
      applyOriginHeaders(headers, origin, requestOrigin)
      headers.set(
        'Access-Control-Allow-Methods',
        allowMethods ??
          ctx.request.headers.get('access-control-request-method') ??
          ''
      )
      const requestedHeaders =
        allowHeaders ??
        ctx.request.headers.get('access-control-request-headers')
      if (requestedHeaders) {
        headers.set('Access-Control-Allow-Headers', requestedHeaders)
      }
      if (credentials) headers.set('Access-Control-Allow-Credentials', 'true')
      if (maxAge !== undefined) headers.set('Access-Control-Max-Age', maxAge)

      return new Response(null, { status: 204, headers })
    }

    if (!allowed) return next()

    const apply = (headers: Headers) => {
      applyOriginHeaders(headers, origin, requestOrigin)
      if (credentials) headers.set('Access-Control-Allow-Credentials', 'true')
      if (exposeHeaders) {
        headers.set('Access-Control-Expose-Headers', exposeHeaders)
      }
    }
    // The outermost cors() wins, as it does on any other response.
    ;(ctx as { [ERROR_HEADERS]?: typeof apply })[ERROR_HEADERS] ??= apply

    await next()

    apply(ctx.response.headers)
  }
}
