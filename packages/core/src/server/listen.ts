import { bunAdapter } from '@arcton/adapter-bun'
import type { RuntimeAdapter, RuntimeServer } from '@arcton/contracts'
import pkg from '../../package.json' with { type: 'json' }
import { assertBodyLimit, DEFAULT_MAX_BODY_SIZE } from '../http/body-limit.ts'
import type { RouteRegistry } from '../routes/registry.ts'
import { createDispatcher } from './dispatch.ts'
import {
  createShutdownCoordinator,
  DEFAULT_SHUTDOWN_TIMEOUT_MS
} from './shutdown.ts'

export interface ArctonListenOptions {
  port?: number
  hostname?: string
  adapter?: RuntimeAdapter
  /** Defaults to `process.env.NODE_ENV`, falling back to `'development'`. */
  env?: string
  /** Max request body size in bytes. Defaults to 128MB (Bun.serve's own default). */
  maxBodySize?: number
  /**
   * Max time (ms) a connection may go without sending or receiving anything
   * before it is closed, including while a handler is still working. `0`
   * never closes it. Otherwise at least 1000; Bun accepts up to 255000.
   *
   * Defaults to the runtime's own: 10 seconds on Bun, no limit on Node.js.
   */
  idleTimeout?: number
  /**
   * Drains in-flight requests on SIGTERM/SIGINT before exiting, process-wide.
   * On signal, it stops accepting new connections, waits (up to
   * `shutdownTimeout`), then calls `process.exit()` — ending the whole
   * process, not just this server. Set to `false` when the host application
   * manages process signals itself.
   *
   * @default true
   */
  gracefulShutdown?: boolean
  /**
   * Max time (ms) to wait for in-flight requests before forcing the close.
   * Ignored when `gracefulShutdown` is `false`.
   * @default 10_000
   */
  shutdownTimeout?: number
}

// What stop() resolves through `await using` — RuntimeServer itself stays as
// is so no adapter has to implement disposal.
export interface ArctonServer extends RuntimeServer {
  [Symbol.asyncDispose](): Promise<void>
}

// One per process, shared by every listen() call.
const shutdownCoordinator = createShutdownCoordinator()

function assertListenOptions(
  { idleTimeout, maxBodySize, shutdownTimeout }: ArctonListenOptions,
  registry: RouteRegistry,
  adapter: RuntimeAdapter
): void {
  if (maxBodySize !== undefined) assertBodyLimit(maxBodySize, 'listen()')
  if (registry.websocketRoutes.length > 0 && !adapter.capabilities.websocket) {
    throw new Error(
      `Runtime "${adapter.name}" does not support WebSocket routes.`
    )
  }
  // The minimum catches a value meant as seconds, the unit Bun.serve takes.
  if (
    idleTimeout !== undefined &&
    idleTimeout !== 0 &&
    !(Number.isFinite(idleTimeout) && idleTimeout >= 1000)
  ) {
    throw new Error(
      `idleTimeout is in milliseconds: it must be 0 (no limit) or at least 1000, got ${idleTimeout}.`
    )
  }
  if (
    shutdownTimeout !== undefined &&
    !(Number.isFinite(shutdownTimeout) && shutdownTimeout > 0)
  ) {
    throw new Error(
      'shutdownTimeout must be a positive, finite number of milliseconds.'
    )
  }
}

export function listen(
  registry: RouteRegistry,
  options: ArctonListenOptions = {}
): ArctonServer {
  const adapter = options.adapter ?? bunAdapter
  // Destructured so `bun build` doesn't inline it.
  const { NODE_ENV } = process.env
  const environment = options.env ?? NODE_ENV ?? 'development'
  const maxBodySize = options.maxBodySize ?? DEFAULT_MAX_BODY_SIZE
  assertListenOptions(options, registry, adapter)

  const dispatcher = createDispatcher(
    registry,
    maxBodySize,
    adapter.capabilities.infersTextType
  )
  const server = adapter.serve({
    port: options.port ?? 3000,
    hostname: options.hostname,
    websocket: registry.websocketRoutes,
    // The server-level cap has to admit the largest body any route accepts.
    maxBodySize: Math.max(maxBodySize, registry.largestBodyLimit),
    idleTimeout: options.idleTimeout,
    fetch: dispatcher.fetch,
    routes: dispatcher.routes
  })

  console.log(`  Arcton       v${pkg.version}`)
  console.log(`  Runtime      ${adapter.name} v${adapter.version}`)
  console.log(`  Environment  ${environment}`)
  console.log(`  Listening    ${server.url}`)
  console.log()

  const untrack =
    options.gracefulShutdown === false
      ? undefined
      : shutdownCoordinator.track(
          server,
          options.shutdownTimeout ?? DEFAULT_SHUTDOWN_TIMEOUT_MS
        )

  const stop = (closeActiveConnections?: boolean) => {
    untrack?.()
    return server.stop(closeActiveConnections)
  }

  return {
    get port() {
      return server.port
    },
    get url() {
      return server.url
    },
    stop,
    async [Symbol.asyncDispose]() {
      await stop()
    }
  }
}
