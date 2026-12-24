import type { HttpMethod, RouteParams } from './http.ts'

export interface RuntimeWebSocket {
  readonly data: unknown
  send(message: string | ArrayBuffer | ArrayBufferView): void
  close(code?: number, reason?: string): void
}

export interface RuntimeWebSocketHandler {
  /**
   * Runs on the handshake, before the upgrade is accepted. Returning a
   * `Response` rejects it and sends that response; any other value accepts
   * and becomes `ws.data`. Throwing rejects with a 500.
   */
  upgrade?(request: Request): unknown
  message(
    ws: RuntimeWebSocket,
    message: string | ArrayBuffer
  ): void | Promise<void>
  open?(ws: RuntimeWebSocket): void | Promise<void>
  close?(
    ws: RuntimeWebSocket,
    code: number,
    reason: string
  ): void | Promise<void>
  drain?(ws: RuntimeWebSocket): void | Promise<void>
}

export interface RuntimeWebSocketRoute {
  path: string
  handler: RuntimeWebSocketHandler
}

export interface RuntimeUpgradeOptions {
  data?: unknown
  headers?: Record<string, string>
}

export interface RuntimeRequestContext {
  /**
   * Low-level WebSocket upgrade primitive, for code that calls an adapter's
   * `serve()` directly. An Arcton app never needs it: `ws()` routes are
   * upgraded before `fetch` runs. To accept or reject a connection, e.g. by
   * its session, use the route's `upgrade` hook
   * ({@link RuntimeWebSocketHandler.upgrade}).
   *
   * It only upgrades a request whose path is in
   * `RuntimeServeOptions.websocket`. On success, `fetch` must not return a
   * `Response`.
   *
   * @returns `false` if the request wasn't upgraded, which is always the case
   * on Node.js: `fetch` never sees its upgrade requests.
   */
  upgrade(request: Request, options?: RuntimeUpgradeOptions): boolean
}

// A request with no body must have `request.body === null` — that is how a
// route with an optional `body` tells it apart from an empty one.
export type RuntimeHandler = (
  request: Request,
  context: RuntimeRequestContext
) => Response | undefined | Promise<Response | undefined>

/** A route an adapter may match with its server's own router. */
export interface RuntimeRoute {
  method: HttpMethod
  /** Static and `:param` segments only, with no trailing slash. */
  path: string
  handler: (
    request: Request,
    params: RouteParams
  ) => Response | Promise<Response>
}

export interface RuntimeServeOptions {
  /** HTTP request handler. */
  fetch: RuntimeHandler
  /**
   * Shortcuts for requests `fetch` would answer the same way. An adapter may
   * ignore them; one that uses them sends `fetch` everything else, including
   * a request whose params it can't decode exactly like `fetch` does.
   */
  routes?: RuntimeRoute[]
  port: number
  hostname?: string
  /**
   * Largest request body, in bytes, any route accepts. An adapter whose
   * server enforces its own cap (Bun's `maxRequestBodySize`) sets it to this
   * value; Arcton enforces each route's own limit on top.
   */
  maxBodySize?: number
  /**
   * Milliseconds a connection may go without sending or receiving anything,
   * also while a handler is still working, before the server closes it. `0`
   * never closes it; left out, the server's own default applies. WebSockets
   * aren't affected. An adapter throws on a value its server can't honor.
   */
  idleTimeout?: number
  /**
   * WebSocket routes.
   *
   * Requires the underlying runtime to expose a raw socket-upgrade API.
   * Today that's only Bun and Node.js — always check
   * {@link RuntimeAdapter.capabilities}'s `websocket` before registering any.
   */
  websocket?: RuntimeWebSocketRoute[]
}

export interface RuntimeServer {
  readonly port: number
  readonly url: URL
  stop(closeActiveConnections?: boolean): void | Promise<void>
}

export interface RuntimeCapabilities {
  /** Whether the adapter supports `RuntimeServeOptions.websocket` routes. */
  readonly websocket: boolean
  /**
   * Whether the server adds `Content-Type: text/plain;charset=utf-8` by itself
   * to a `Response` built from a string. Arcton then skips setting it.
   */
  readonly infersTextType?: boolean
}

export interface RuntimeAdapter {
  readonly name: string
  /** Version of the underlying runtime (e.g. Bun's `Bun.version`). */
  readonly version: string
  readonly capabilities: RuntimeCapabilities
  serve(options: RuntimeServeOptions): RuntimeServer
}
