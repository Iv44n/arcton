import type {
  BodyParser,
  ErrorHandler,
  Middleware,
  ProvideFn,
  QueryParams,
  ReservedKeys,
  RouteHandler,
  RouteParams,
  StandardSchemaV1
} from '@arcton/contracts'
import type { ExtractParams, ValidPath, ValidWsPath } from '../router/types.ts'
import type { BodyOption, RouteOptions } from '../routes/options.ts'
import type { WebSocketHandler } from '../routes/websocket.ts'
import type { ArctonListenOptions, ArctonServer } from '../server/listen.ts'

export interface ArctonConfig {
  /**
   * Where this instance's routes live within a mounting app's tree, e.g.
   * `/api`. Applied once, to every route/ws route registered directly on
   * this instance (see `insertRoute`/`ws`) — a `use(scope, mw)` scope still
   * compares against the path as written to `.get()`/etc., not against the
   * prefixed one (see `matchesScope`). Must be a static path, same
   * constraint as a `use()` scope. `'/'` is equivalent to no prefix.
   */
  prefix?: string
}

// `Route` infers as the literal passed for `path`, so `ctx.params` comes
// back typed via `ExtractParams<Route>` (e.g. `{ id: string }`). `TProvided`
// flows through so route-level middleware and the handler see whatever's
// been provided so far, flat on `ctx` (no `ctx.state` namespace).
//
// Two call shapes, disambiguated by the second argument's runtime type
// (see isRouteOptions below): a function starts the middleware+handler
// variadic tuple (trailing handler makes middleware optional); a plain
// object is a RouteOptions — params/query/body schemas (a Standard Schema,
// https://standardschema.dev/) plus middleware/handler, for request
// validation beyond what `ExtractParams<Route>` gives for free.
//
// Shared by all seven HTTP-method shorthands (`get`/`post`/...) — they're
// identical other than the method name itself.
export interface RouteMethod<TProvided> {
  <Route extends string>(
    path: ValidPath<Route>,
    ...args: [
      ...Middleware<ExtractParams<Route>, QueryParams, {}, TProvided>[],
      RouteHandler<ExtractParams<Route>, QueryParams, {}, TProvided>
    ]
  ): ArctonApp<TProvided>
  <
    Route extends string,
    PSchema extends StandardSchemaV1 | undefined = undefined,
    QSchema extends StandardSchemaV1 | undefined = undefined,
    BSchema extends BodyOption | undefined = undefined
  >(
    path: ValidPath<Route>,
    options: RouteOptions<Route, TProvided, PSchema, QSchema, BSchema>
  ): ArctonApp<TProvided>
}

export interface ArctonApp<TProvided = {}> {
  config: ArctonConfig
  get: RouteMethod<TProvided>
  post: RouteMethod<TProvided>
  put: RouteMethod<TProvided>
  delete: RouteMethod<TProvided>
  patch: RouteMethod<TProvided>
  head: RouteMethod<TProvided>
  options: RouteMethod<TProvided>
  /**
   * Registers a route matched by every HTTP method Arcton supports — the
   * same seven as `get`/`post`/etc., not a wildcard for arbitrary/non-
   * standard verbs. Useful for delegating a whole path (or wildcard
   * subtree) to an external Request/Response handler, e.g. mounting a
   * library like better-auth: `app.all('/api/auth/*path', ctx =>
   * auth.handler(ctx.request))`. Registering `all()` and then a specific
   * method on the same path (in either order) throws the same "Duplicate
   * route" error as registering that method twice.
   */
  all: RouteMethod<TProvided>
  /**
   * Registers a WebSocket route. Bypasses the HTTP pipeline —
   * `use()`/`provide()`/validation/`onError()` never run for it. Gate the
   * connection in `upgrade` instead: it runs on the handshake, before the
   * socket is accepted. Return a value to accept (it becomes `ws.data`,
   * typed), or throw an `Http.*` error / return a `Response` to reject with
   * that status. `origins` rejects a browser handshake from any other
   * origin with a 403 (a request with no `Origin` header isn't a browser).
   *
   * Put `upgrade` first in the object so `ws.data` is inferred from it.
   *
   * The path must be static (no `:param`/`*wildcard` segments): adapters
   * match ws routes by exact pathname. Read dynamic bits (a room id, say)
   * from the request URL's query inside `upgrade` instead.
   */
  ws<Data = undefined, Route extends string = string>(
    path: ValidWsPath<Route>,
    handler: WebSocketHandler<Data>
  ): ArctonApp<TProvided>
  /**
   * Global middleware — composes behavior. Doesn't grow `TProvided`; see
   * `provide()`. With a leading `scope` path (must be static — no `:param`/
   * `*wildcard` segments), only selected into routes whose own path is under
   * that scope (`scope` itself, or `${scope}/...`) at the time each route is
   * registered — same snapshot-at-registration-time semantics as unscoped
   * `use()`, just filtered by path first.
   */
  use(
    middleware: Middleware<RouteParams, QueryParams, {}, TProvided>
  ): ArctonApp<TProvided>
  use(
    scope: string,
    middleware: Middleware<RouteParams, QueryParams, {}, TProvided>
  ): ArctonApp<TProvided>
  /**
   * Mounts a module — another `Arcton()` instance — under this app's own
   * `prefix`. Grafts its already-built route tree (and ws routes) into this
   * app's tree, wrapped once with this app's own `use()`/`provide()` steps
   * registered so far — same snapshot-at-registration-time semantics as
   * everything else. Accepts an `ArctonApp<M>` for any `M` — this app's own
   * `TProvided` is unaffected, and the module's handlers aren't retyped
   * against whatever this app goes on to `provide()`.
   */
  use<M>(app: ArctonApp<M>): ArctonApp<TProvided>
  /**
   * Composes typed context — adds `R` flat onto `ctx` for every
   * middleware/handler registered after this call. Rejects re-providing a
   * key that's already on `TProvided` or on the base `Context` fields
   * (`request`/`params`/`query`/`response`) or a key already provided.
   */
  provide<
    R extends Partial<Record<ReservedKeys<TProvided>, never>> &
      Record<string, unknown>
  >(
    fn: ProvideFn<TProvided, R>
  ): ArctonApp<TProvided & R>
  /**
   * Registers a body parser for an exact Content-Type (parameters like
   * "; charset=..." are ignored), overriding a built-in for the same type
   * if there is one. Not a pipeline step — a flat `mediaType → parser`
   * table with no ordering/snapshot semantics; registering the same
   * mediaType again just replaces the previous parser. Only consulted for
   * a route with a `body` schema (see `route()`'s `body` option).
   */
  parser(mediaType: string, parser: BodyParser): ArctonApp<TProvided>
  /**
   * Registers a handler for an otherwise-uncaught error — anything thrown by
   * a provider, a middleware, a body parser or the handler, plus the errors
   * Arcton raises itself while reading the request: a `ValidationError` for a
   * failed `params`/`query`/`body` schema (or an unparsable body), and a 415
   * `HttpError` for an unsupported body Content-Type. Without one, an
   * uncaught error propagates to the runtime adapter exactly as before (a
   * bare 500), and those request errors answer with their default 400/415 —
   * this is opt-in, not a replacement for try/catch middleware.
   *
   * Returning a body (or a `Response`) handles the error. Returning nothing
   * declines it, falling back to that same default.
   *
   * Only a single handler at a time (a later call replaces an earlier one),
   * and only the instance whose `listen()` you call is ever consulted — one
   * set on a module mounted with `use()` has no effect. For a boundary
   * scoped to part of your app, wrap `next()` in try/catch inside a scoped
   * `use(scope, middleware)` instead.
   *
   * `ctx.response.status` defaults to `500` if the handler doesn't set one
   * itself (`400`/`415` for the request errors above). If the handler itself
   * throws, that error propagates uncaught, the same as with no handler
   * registered at all.
   */
  onError(
    handler: ErrorHandler<RouteParams, QueryParams, {}, TProvided>
  ): ArctonApp<TProvided>
  listen(options?: ArctonListenOptions): ArctonServer
}
