import type {
  Context,
  ErrorHandler,
  HttpMethod,
  Middleware,
  RouteAwareMiddleware
} from '@arcton/contracts'
import { normalizeMediaType } from '../http/body-parser.ts'
import { mountRegistry } from '../routes/mount.ts'
import { registerRoute } from '../routes/register.ts'
import { createRegistry, type RouteRegistry } from '../routes/registry.ts'
import { assertStaticPath } from '../routes/scope.ts'
import {
  registerWebSocket,
  type WebSocketHandler
} from '../routes/websocket.ts'
import { listen } from '../server/listen.ts'
import { attachRegistry, registryOf } from './internal.ts'
import type { ArctonApp, ArctonConfig } from './types.ts'

const ALL_METHODS: readonly HttpMethod[] = [
  'GET',
  'POST',
  'PUT',
  'DELETE',
  'PATCH',
  'HEAD',
  'OPTIONS'
]

// A route-aware middleware reads the live list, so modules mounted later are
// included.
function addMiddleware(
  registry: RouteRegistry,
  fn: Middleware,
  scope?: string
): void {
  const aware = fn as Partial<RouteAwareMiddleware>
  if (typeof aware.bindRoutes === 'function') {
    aware.bindRoutes(() => registry.records)
  }
  registry.steps.push({ kind: 'use', fn, scope })
}

function use(registry: RouteRegistry, args: unknown[]): void {
  const [first] = args
  if (args.length >= 2) {
    const [scope, middleware] = args as [string, Middleware]
    assertStaticPath(scope, 'Scope')
    addMiddleware(registry, middleware, scope)
    return
  }
  if (typeof first === 'object' && first !== null) {
    const mounted = registryOf(first)
    if (!mounted) {
      throw new Error(
        'use() expects a middleware function, a (scope, middleware) ' +
          'pair, or an Arcton app to mount'
      )
    }
    mountRegistry(registry, mounted)
    return
  }
  addMiddleware(registry, first as Middleware)
}

export function Arcton(config: ArctonConfig = {}): ArctonApp<{}> {
  const registry = createRegistry(config.prefix)

  // The tree stores plain handlers, oblivious to each route's own params and
  // provided context. The casts are sound because a handler only ever gets
  // the params of the path it was inserted under; types.test-d.ts checks the
  // public signatures.
  const route =
    (method: HttpMethod | readonly HttpMethod[]) =>
    (path: string, ...args: unknown[]) => {
      registerRoute(registry, method, path, args)
      return app as unknown as ArctonApp<never>
    }

  const app: ArctonApp<{}> = {
    config,
    get: route('GET'),
    post: route('POST'),
    put: route('PUT'),
    delete: route('DELETE'),
    patch: route('PATCH'),
    head: route('HEAD'),
    options: route('OPTIONS'),
    all: route(ALL_METHODS),
    ws<Data>(path: string, handler: WebSocketHandler<Data>) {
      registerWebSocket(registry, path, handler)
      return app
    },
    use(...args: unknown[]) {
      use(registry, args)
      return app
    },
    provide(fn) {
      registry.steps.push({
        kind: 'provide',
        fn: fn as (ctx: Context) => unknown
      })
      return app as unknown as ArctonApp<never>
    },
    parser(mediaType, parser) {
      registry.parsers.set(normalizeMediaType(mediaType), parser)
      return app
    },
    onError(handler) {
      registry.errorHandler = handler as ErrorHandler
      return app
    },
    listen: options => listen(registry, options)
  }

  attachRegistry(app, registry)
  return app
}
