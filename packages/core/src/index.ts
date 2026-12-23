import { bunAdapter } from '@arcton/adapter-bun'
import type {
  Body,
  BodyParser,
  Context,
  ErrorHandler,
  HttpMethod,
  Middleware,
  ProvideFn,
  QueryParams,
  ReservedKeys,
  RouteDetail,
  RouteHandler,
  RouteParams,
  RouteAwareMiddleware,
  RouteRecord,
  RuntimeAdapter,
  RuntimeServer,
  RuntimeWebSocketRoute,
  StandardSchemaV1
} from '@arcton/contracts'
import pkg from '../package.json' with { type: 'json' }
import { defaultErrorResponse, Http, isRequestError } from './errors'
import {
  DEFAULT_MAX_BODY_SIZE,
  enforceBodyLimit,
  normalizeMediaType
} from './middleware/body'
import {
  compilePipeline,
  ERROR_DISPATCH,
  type ErrorDispatch,
  type Step
} from './middleware/pipeline'
import { pathnameOf, parseQuery, queryOf } from './router/match'
import { parse, type Segment } from './router/parse'
import { createRouter } from './router/router'
import {
  createResponseContext,
  mapResponse,
  primeIterable
} from './router/serialize'
import { graftTree, type RouteNode } from './router/tree'
import type { ExtractParams, ValidPath, ValidWsPath } from './router/types'
import {
  createShutdownCoordinator,
  DEFAULT_SHUTDOWN_TIMEOUT_MS
} from './shutdown'
import { toRuntimeWebSocketHandler, type WebSocketHandler } from './websocket'

// Shared across every listen() call in this process, not per-app — see shutdown.ts.
const shutdownCoordinator = createShutdownCoordinator()

// A route's own `maxBodySize`, keyed by the handler the tree stores so it is
// read with the match that already happened — no second lookup per request.
const routeBodyLimits = new WeakMap<RouteHandler, number>()

function assertBodyLimit(value: number, label: string): void {
  if (!(Number.isFinite(value) && value > 0)) {
    throw new Error(
      `${label}: maxBodySize must be a positive, finite number of bytes.`
    )
  }
}

export {
  Http,
  HttpError,
  PayloadTooLargeError,
  ValidationError
} from './errors'
export type {
  WebSocketConnection,
  WebSocketContext,
  WebSocketHandler
} from './websocket'
export type * from '@arcton/contracts'

// Errors thrown by onError() itself, so finalize() doesn't re-handle them.
const handlerFailures = new WeakMap<Context, { error: unknown }>()

// Built once at module load, not per request — an unmatched route needs no
// per-request state, so there's nothing to gain from constructing a fresh
// HttpError for every 404. The fetch handler below reads its status/code/
// message directly to build the Response, the same way a compiled/AOT
// router would resolve a "not found" branch — no throw, so it never depends
// on notFoundSteps propagating an exception through a middleware chain to
// resolve into a response.
const notFoundError = Http.NotFound()

// Single source of truth for what app.all() expands to — every HttpMethod
// Arcton's router knows about, not a distinct "ANY" concept in the tree
// itself (see insertRoute/tree.insert: a plain list of concrete methods).
const ALL_METHODS: readonly HttpMethod[] = [
  'GET',
  'POST',
  'PUT',
  'DELETE',
  'PATCH',
  'HEAD',
  'OPTIONS'
]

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

export interface ArctonListenOptions {
  port?: number
  hostname?: string
  adapter?: RuntimeAdapter
  /** Defaults to `process.env.NODE_ENV`, falling back to `'development'`. */
  env?: string
  /** Max request body size in bytes. Defaults to 128MB (Bun.serve's own default). */
  maxBodySize?: number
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
interface RouteMethod<TProvided> {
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

// ── RouteOptions field types ─────────────────────────────────────────────

// params/query fall back to the defaults (ExtractParams<Route>, QueryParams)
// when no schema is given; with one, the schema's Output wins — coerced/
// transformed, never the raw pre-validation value.
type ParamsFor<
  Route extends string,
  PSchema extends StandardSchemaV1 | undefined
> = PSchema extends StandardSchemaV1
  ? StandardSchemaV1.InferOutput<PSchema>
  : ExtractParams<Route>

type QueryFor<QSchema extends StandardSchemaV1 | undefined> =
  QSchema extends StandardSchemaV1
    ? StandardSchemaV1.InferOutput<QSchema>
    : QueryParams

type ContentMap = Record<string, StandardSchemaV1>

// A bare schema (always required; application/json only), `{ schema, optional }`
// to also accept a request with no body at all, or `{ content, optional }` to
// accept exactly the listed media types, each with its own schema.
type BodyOption =
  | StandardSchemaV1
  | { schema: StandardSchemaV1; content?: never; optional?: boolean }
  | { content: ContentMap; schema?: never; optional?: boolean }

// An `optional` key that isn't literally `false` (including a widened
// `boolean`) adds `| undefined`.
type OptionalIf<B, T> = B extends { optional: false }
  ? T
  : 'optional' extends keyof B
    ? T | undefined
    : T

// {} (no `body` key at all) unless a body schema is declared, not a fixed
// field defaulting to undefined — accessing ctx.body without a schema is a
// compile error. Only `content` also adds `contentType`.
type BodyFor<BSchema extends BodyOption | undefined> =
  BSchema extends StandardSchemaV1
    ? { body: StandardSchemaV1.InferOutput<BSchema> }
    : BSchema extends { schema: infer S extends StandardSchemaV1 }
      ? { body: OptionalIf<BSchema, StandardSchemaV1.InferOutput<S>> }
      : BSchema extends { content: infer C extends ContentMap }
        ? {
            body: OptionalIf<
              BSchema,
              { [K in keyof C]: StandardSchemaV1.InferOutput<C[K]> }[keyof C]
            >
            contentType: OptionalIf<BSchema, keyof C & string>
          }
        : {}

/** A bare schema (implicitly `200`), or an explicit status → schema map. */
export type ResponseSchemas =
  StandardSchemaV1 | Record<number, StandardSchemaV1>

// A Standard Schema carries its own marker key; a status → schema map never
// does, which is what tells the two shorthand shapes apart.
function normalizeResponse(
  response: ResponseSchemas | undefined
): Record<number, StandardSchemaV1> | undefined {
  if (!response) return undefined
  return '~standard' in response ? { 200: response } : response
}

function normalizeBody(body: BodyOption | undefined): {
  schema?: StandardSchemaV1
  content?: ContentMap
  optional?: boolean
} {
  if (!body) return {}
  if ('~standard' in body) return { schema: body }
  if (body.content) {
    const entries = Object.entries(body.content).map(
      ([mediaType, schema]) => [normalizeMediaType(mediaType), schema] as const
    )
    if (entries.length === 0) {
      throw new Error('body.content must list at least one media type')
    }
    return { content: Object.fromEntries(entries), optional: body.optional }
  }
  return { schema: body.schema, optional: body.optional }
}

export interface RouteOptions<
  Route extends string,
  TProvided,
  PSchema extends StandardSchemaV1 | undefined = undefined,
  QSchema extends StandardSchemaV1 | undefined = undefined,
  BSchema extends BodyOption | undefined = undefined
> {
  params?: PSchema
  query?: QSchema
  body?: BSchema
  /**
   * What this route responds with, per status code. A bare schema is
   * shorthand for `{ 200: schema }`.
   *
   * Documentation only — unlike `params`/`query`/`body`, nothing validates a
   * response against it at runtime, so it adds no per-request cost and a
   * handler returning something else still responds normally.
   */
  response?: ResponseSchemas
  /** Documentation metadata — see {@link RouteDetail}. */
  detail?: RouteDetail
  /**
   * Max request body size for this route, in bytes — replaces
   * `listen({ maxBodySize })` for it, in either direction: a small cap on a
   * JSON endpoint, a large one on an upload route. A larger body is answered
   * with a `413` before the handler runs. Must be a positive, finite number.
   */
  maxBodySize?: number
  middleware?: Middleware<
    ParamsFor<Route, PSchema>,
    QueryFor<QSchema>,
    BodyFor<BSchema>,
    TProvided
  >[]
  handler: RouteHandler<
    ParamsFor<Route, PSchema>,
    QueryFor<QSchema>,
    BodyFor<BSchema>,
    TProvided
  >
}

// A scope or prefix must be a static path (reusing parse()'s own
// leading-slash/no-"//" validation) — dynamic/wildcard segments would turn
// matchesScope into a second matching system instead of a plain string
// relation between two paths.
function assertStaticPath(value: string, label: string): void {
  const { segments } = parse(value)
  if (segments.some(segment => segment.type !== 'static')) {
    throw new Error(
      `${label} "${value}" must be a static path — dynamic/wildcard segments ` +
        `aren't supported (e.g. app.use('/api', mw), not app.use('/api/:id', mw))`
    )
  }
}

function matchesScope(path: string, scope: string): boolean {
  const base = scope.replace(/\/+$/, '')
  return base === '' || path === base || path.startsWith(`${base}/`)
}

// `undefined` and `'/'` both collapse to `''` — one case downstream instead
// of two.
function normalizePrefix(prefix?: string): string {
  if (!prefix || prefix === '/') return ''
  assertStaticPath(prefix, 'Prefix')
  return prefix
}

// `prefix` is already normalized (never `undefined`, never just `'/'`), so
// the only case to special-case is `path === '/'` itself — otherwise the
// prefix would grow a trailing slash (`/api` + `/` → `/api/`, not `/api`).
function joinPrefix(prefix: string, path: string): string {
  if (!prefix) return path
  return path === '/' ? prefix : `${prefix}${path}`
}

// Keeps each instance's router/steps/parsers/prefix off the public
// ArctonApp<TProvided> surface — a symbol key instead of a WeakMap, so the
// state lives alongside the object it describes.
const INTERNAL = Symbol('arcton.internal')

interface InternalState {
  root: RouteNode
  websocketRoutes: RuntimeWebSocketRoute[]
  records: RouteRecord[]
  /** Largest `maxBodySize` any route declares; a holder so mounts see updates. */
  bodyCeiling: { value: number }
}

// Avoids TypeScript's excess-property check on a symbol-keyed field
// against ArctonApp<{}>, and keeps it out of `for...in`/`Object.keys`.
function attachInternal(app: object, state: InternalState): void {
  Object.defineProperty(app, INTERNAL, { value: state, enumerable: false })
}

// `undefined` for any plain object that isn't an Arcton() instance — lets
// use()'s mount branch tell a module apart from anything else.
function getInternal(value: object): InternalState | undefined {
  return (value as Record<symbol, InternalState | undefined>)[INTERNAL]
}

// What stop() resolves through `await using` — RuntimeServer itself stays as
// is so no adapter has to implement disposal.
export interface ArctonServer extends RuntimeServer {
  [Symbol.asyncDispose](): Promise<void>
}

// Same rule `await` applies to decide whether a value needs unwrapping.
function isThenable(value: unknown): value is PromiseLike<Body | void> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}

// A class, not a literal with accessors: that has no fixed shape under
// `bun compile` and costs ~600 ns per request.
class RequestContext implements Context {
  request: Request
  params: RouteParams
  response: Context['response'] = createResponseContext();
  [ERROR_DISPATCH]: ErrorDispatch | undefined
  #search: string
  #query: QueryParams | undefined = undefined

  constructor(
    request: Request,
    params: RouteParams,
    search: string,
    dispatch: ErrorDispatch | undefined
  ) {
    this.request = request
    this.params = params
    this[ERROR_DISPATCH] = dispatch
    this.#search = search
  }

  // Parsed on first read; a 'validate' step replaces it with its output.
  get query(): QueryParams {
    return (this.#query ??= parseQuery(this.#search))
  }
  set query(next: QueryParams) {
    this.#query = next
  }
}

const notFoundHandler: RouteHandler = ctx => {
  ctx.response.status = notFoundError.status
  return (
    notFoundError.body ?? {
      code: notFoundError.code,
      message: notFoundError.message
    }
  )
}

export function Arcton(config: ArctonConfig = {}): ArctonApp<{}> {
  const prefix = normalizePrefix(config.prefix)
  const prefixSegments: Segment[] = prefix ? parse(prefix).segments : []
  const router = createRouter()
  const websocketRoutes: RuntimeWebSocketRoute[] = []
  const steps: Step[] = []
  const bodyCeiling = { value: 0 }
  // What each route declared, kept because the tree stores only composed
  // handlers. Append-only, in registration order; read through routesOf().
  const records: RouteRecord[] = []
  // Not a pipeline step, so no snapshot semantics — see parser()'s doc
  // comment on ArctonApp. Read live at parse time, not per-route.
  const parsers = new Map<string, BodyParser>()
  // Not part of InternalState — a module's own onError() (if any) is never
  // read by mountApp/graftTree, only by the fetch this closure's own
  // listen() builds. See onError()'s doc comment on ArctonApp.
  let errorHandler: ErrorHandler | undefined

  // errorHandler is read per request: onError() may be called after listen().
  function createContext(
    request: Request,
    params: RouteParams,
    search: string
  ): Context {
    return new RequestContext(
      request,
      params,
      search,
      errorHandler ? dispatchError : undefined
    )
  }

  // `handler` typechecks per call site as `RouteHandler<ExtractParams<Route>,
  // TProvided>`, but the tree stores plain `RouteHandler`s and matches by
  // string, oblivious to which route or provided-context shape a handler
  // came from. The cast below is sound because `router.insert`'s own `path`
  // is what makes `match()` hand that handler back `params` shaped exactly
  // like `ExtractParams<Route>` — TS can't see that coupling through the
  // generics, so it's verified instead by the type tests in
  // router/types.test-d.ts and index.test-d.ts.
  //
  // Registration-order semantics: `steps` is snapshotted *here*, at
  // registration time — not read live from the shared array at request
  // time. A route only ever runs the use()/provide() calls that happened
  // before it was registered; anything registered after has no effect on
  // it. Route-level middleware (if any) is appended after the snapshot, so
  // it always runs innermost, closest to the handler.
  //
  // A scoped 'use' step (see matchesScope) is selected into the snapshot
  // right here, based on this route's own path — not resolved later at
  // match/request time. The router never learns a step had a scope at all.
  //
  // `validation` is undefined for the plain-handler call shape, so no
  // 'validate' step gets added.
  function insertRoute<Route extends string>(
    method: HttpMethod | readonly HttpMethod[],
    path: Route,
    routeMiddleware: Middleware[],
    handler: RouteHandler,
    contract?: Omit<RouteRecord, 'method' | 'path'>,
    maxBodySize?: number
  ): ArctonApp<never> {
    // Only params/query/body become a pipeline step — `response`/`detail`
    // describe the route without affecting how a request runs.
    const validateStep: Step[] =
      contract &&
      (contract.params ||
        contract.query ||
        contract.body ||
        contract.bodyContent)
        ? [
            {
              kind: 'validate',
              params: contract.params,
              query: contract.query,
              body: contract.body,
              bodyContent: contract.bodyContent,
              bodyOptional: contract.bodyOptional
            }
          ]
        : []

    const routeSteps: Step[] = [
      ...steps.filter(
        step =>
          step.kind !== 'use' ||
          step.scope === undefined ||
          matchesScope(path, step.scope)
      ),
      ...validateStep,
      ...routeMiddleware.map((fn): Step => ({ kind: 'use', fn }))
    ]

    const composed = compilePipeline(routeSteps, handler, parsers)

    // Applied only here — scope matching above still works against `path`
    // as written to `.get()`, unprefixed (see ArctonConfig.prefix).
    const finalPath = joinPrefix(prefix, path)
    if (maxBodySize !== undefined) {
      assertBodyLimit(maxBodySize, `${finalPath}`)
    }
    router.insert(method, finalPath, composed)
    if (maxBodySize !== undefined) {
      routeBodyLimits.set(composed, maxBodySize)
      bodyCeiling.value = Math.max(bodyCeiling.value, maxBodySize)
    }

    // After insert, so a rejected registration (duplicate route, conflicting
    // parameter name) leaves no record behind. app.all() registers seven
    // methods and so produces seven records — OpenAPI has no "any method"
    // concept, and neither does the tree.
    for (const m of Array.isArray(method) ? method : [method as HttpMethod]) {
      records.push({ method: m, path: finalPath, ...contract })
    }

    return app as unknown as ArctonApp<never>
  }

  // Hands a route-aware middleware (see RouteAwareMiddleware) the live record
  // list, so it reads the final set — modules grafted later included.
  function bindRoutes(mw: Middleware): void {
    const aware = mw as Partial<RouteAwareMiddleware>
    if (typeof aware.bindRoutes === 'function') {
      aware.bindRoutes(() => records)
    }
  }

  // A scoped 'use' step is dropped here, not carried over: the
  // pipeline never looks at `step.scope` (only insertRoute's own per-route filter
  // does), and a mounted module is grafted whole, with no single path of
  // its own to test a scope against — same reasoning as listen()'s
  // notFoundSteps for 404/405.
  function mountApp(subInternal: InternalState): void {
    const parentSteps = steps.filter(
      step => step.kind !== 'use' || step.scope === undefined
    )
    const wrap = (handler: RouteHandler): RouteHandler => {
      if (parentSteps.length === 0) return handler
      const wrapped = compilePipeline(parentSteps, handler, parsers)
      const limit = routeBodyLimits.get(handler)
      if (limit !== undefined) routeBodyLimits.set(wrapped, limit)
      return wrapped
    }
    bodyCeiling.value = Math.max(
      bodyCeiling.value,
      subInternal.bodyCeiling.value
    )

    graftTree(router.root, subInternal.root, prefixSegments, wrap)

    // A parent's scoped middleware never reaches a mounted module's routes
    // (see above) — silent for the one caller most likely to rely on it, an
    // auth scope over a module's prefix.
    for (const step of steps) {
      if (step.kind !== 'use' || step.scope === undefined) continue
      const scope = step.scope
      const covered = subInternal.records.some(record =>
        matchesScope(record.path, scope)
      )
      if (covered) {
        console.warn(
          `Arcton: use('${scope}', ...) does not apply to the routes of the ` +
            `module mounted here — register it on the module instead.`
        )
      }
    }

    // Mirrors the graft: a module's record already carries the module's own
    // prefix, so only this app's prefix is added. Copied, not referenced —
    // the module stays independently mountable, and routes registered on it
    // after this point don't appear here, same as its tree.
    for (const record of subInternal.records) {
      records.push({ ...record, path: joinPrefix(prefix, record.path) })
    }

    for (const route of subInternal.websocketRoutes) {
      websocketRoutes.push({
        path: joinPrefix(prefix, route.path),
        handler: route.handler
      })
    }
  }

  // onError() first, then the default for Arcton's own request errors;
  // anything else rethrows to the adapter.
  async function resolveError(ctx: Context, err: unknown): Promise<Response> {
    if (errorHandler) {
      const before = ctx.response
      // A generator body is primed first, so what runs before its first
      // `yield` can still set ctx.response (and a throw there rejects like
      // any onError() failure).
      const body = await primeIterable(await errorHandler(err, ctx))
      if (body !== undefined) {
        // A Response already materialized for this request belongs to a
        // handler that finished before the error — a middleware throwing
        // after next() must not let that response out. Only a Response
        // onError() itself put there is kept; otherwise the error body is
        // built from a fresh context.
        if (ctx.response instanceof Response && ctx.response !== before) {
          return ctx.response
        }
        const responseContext =
          ctx.response instanceof Response
            ? { headers: new Headers() }
            : ctx.response
        // Only backfilled if nothing set a status already — before the throw
        // or in the handler itself.
        if (responseContext.status === undefined) {
          responseContext.status = isRequestError(err) ? err.status : 500
        }
        return mapResponse(body, responseContext)
      }
    }
    if (isRequestError(err)) return defaultErrorResponse(err)
    throw err
  }

  // Lets the 'validate' step resolve request errors in place, so enclosing
  // middleware still sees a response instead of a rejected next(). Defined
  // once per app; the pipeline passes the ctx back in.
  async function dispatchError(err: unknown, ctx: Context): Promise<Response> {
    try {
      return await resolveError(ctx, err)
    } catch (failure) {
      handlerFailures.set(ctx, { error: failure })
      throw failure
    }
  }

  // A streamable body is primed (see primeIterable) before it is mapped; the
  // pipeline already did that for routes with steps, whose ctx.response is a
  // Response by now. A sync body stays sync.
  function toResponse(
    ctx: Context,
    body: Body | void
  ): Response | Promise<Response> {
    if (ctx.response instanceof Response) return ctx.response
    const primed = primeIterable(body)
    if (isThenable(primed)) {
      return Promise.resolve(primed).then(ready =>
        mapResponse(ready, ctx.response)
      )
    }
    return mapResponse(primed, ctx.response)
  }

  async function settle(
    ctx: Context,
    pending: PromiseLike<Body | void>
  ): Promise<Response> {
    try {
      return await toResponse(ctx, await pending)
    } catch (err) {
      if (handlerFailures.get(ctx)?.error === err) throw err
      return resolveError(ctx, err)
    }
  }

  // Shared by both the matched-route and 404/405 branches of fetch() below.
  // A synchronous handler yields its Response synchronously — no promise per
  // request; only a thenable body goes through settle(). resolveError runs
  // outside any try — a throw from it escapes (as a rejection) rather than
  // being fed back in as a second error.
  function finalize(
    ctx: Context,
    produce: () => ReturnType<RouteHandler>
  ): Response | Promise<Response> {
    try {
      const body = produce()
      if (isThenable(body)) return settle(ctx, body)
      const response = toResponse(ctx, body)
      if (isThenable(response)) return settle(ctx, response)
      return response
    } catch (err) {
      if (handlerFailures.get(ctx)?.error === err) return Promise.reject(err)
      return resolveError(ctx, err)
    }
  }

  // A RouteOptions object is the only 1-argument call shape that isn't a
  // bare handler — the variadic middleware+handler tuple always ends in a
  // function, so `typeof args[0] === 'function'` is enough to tell the two
  // call shapes apart at runtime.
  function isRouteOptions(value: unknown): value is {
    params?: StandardSchemaV1
    query?: StandardSchemaV1
    body?: BodyOption
    response?: ResponseSchemas
    detail?: RouteDetail
    maxBodySize?: number
    middleware?: Middleware[]
    handler: RouteHandler
  } {
    return typeof value === 'object' && value !== null
  }

  function registerRoute<Route extends string>(
    method: HttpMethod | readonly HttpMethod[],
    path: Route,
    args: unknown[]
  ): ArctonApp<never> {
    if (args.length === 1 && isRouteOptions(args[0])) {
      const {
        params,
        query,
        body,
        response,
        detail,
        maxBodySize,
        middleware,
        handler
      } = args[0]
      if (typeof handler !== 'function') {
        const label = Array.isArray(method) ? 'ALL' : method
        throw new Error(
          `${label} "${path}": RouteOptions requires a "handler" function`
        )
      }
      const bodyOption = normalizeBody(body)
      return insertRoute(
        method,
        path,
        middleware ?? [],
        handler,
        {
          params,
          query,
          body: bodyOption.schema,
          bodyContent: bodyOption.content,
          bodyOptional: bodyOption.optional,
          response: normalizeResponse(response),
          detail
        },
        maxBodySize
      )
    }

    const handler = args[args.length - 1] as RouteHandler
    const routeMiddleware = args.slice(0, -1) as Middleware[]
    return insertRoute(method, path, routeMiddleware, handler)
  }

  const route =
    (method: HttpMethod | readonly HttpMethod[]) =>
    (path: string, ...args: unknown[]) =>
      registerRoute(method, path, args)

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
      // Adapters match ws routes by exact pathname, so a `:param`/`*wildcard`
      // path would register fine and then never accept a connection —
      // fail loudly here instead. A trailing slash is normalized away (the
      // adapters only see the registered string, and HTTP routes treat
      // "/chat/" and "/chat" alike), so `/chat/` serves requests for `/chat`.
      // (parse() also enforces the leading "/" and no "//".)
      if (parse(path).segments.some(segment => segment.type !== 'static')) {
        throw new Error(
          `WebSocket path "${path}" must be static — ":param" and ` +
            '"*wildcard" segments are never matched, since ws routes match ' +
            'the exact pathname. Read a dynamic part from the request URL ' +
            'or query in `upgrade` instead (e.g. app.ws("/chat", ...) + ' +
            '"/chat?room=1")'
        )
      }
      const normalized =
        path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path
      websocketRoutes.push({
        path: joinPrefix(prefix, normalized),
        handler: toRuntimeWebSocketHandler(handler)
      })
      return app
    },
    use(...args: unknown[]) {
      if (
        args.length === 1 &&
        typeof args[0] === 'object' &&
        args[0] !== null
      ) {
        const subInternal = getInternal(args[0])
        if (!subInternal) {
          throw new Error(
            'use() expects a middleware function, a (scope, middleware) ' +
              'pair, or an Arcton app to mount'
          )
        }
        mountApp(subInternal)
        return app
      }

      if (args.length >= 2) {
        const [scope, mw] = args as [string, Middleware]
        assertStaticPath(scope, 'Scope')
        bindRoutes(mw)
        steps.push({ kind: 'use', fn: mw, scope })
      } else {
        const mw = args[0] as Middleware
        bindRoutes(mw)
        steps.push({ kind: 'use', fn: mw })
      }
      return app
    },
    provide(fn) {
      steps.push({ kind: 'provide', fn: fn as (ctx: Context) => unknown })
      return app as unknown as ArctonApp<never>
    },
    parser(mediaType, parser) {
      parsers.set(normalizeMediaType(mediaType), parser)
      return app
    },
    onError(handler) {
      errorHandler = handler as ErrorHandler
      return app
    },
    listen(options = {}) {
      const adapter = options.adapter ?? bunAdapter
      const { NODE_ENV } = process.env
      const environment = options.env ?? NODE_ENV ?? 'development'
      const maxBodySize = options.maxBodySize ?? DEFAULT_MAX_BODY_SIZE
      if (options.maxBodySize !== undefined) {
        assertBodyLimit(options.maxBodySize, 'listen()')
      }

      // Checked here, not at ws()/mount time — this is the earliest point
      // the final set of ws routes (including any merged in via mountApp)
      // and the actual serving adapter are both known.
      if (websocketRoutes.length > 0 && !adapter.capabilities.websocket) {
        throw new Error(
          `Runtime "${adapter.name}" does not support WebSocket routes.`
        )
      }

      if (
        options.shutdownTimeout !== undefined &&
        !(
          Number.isFinite(options.shutdownTimeout) &&
          options.shutdownTimeout > 0
        )
      ) {
        throw new Error(
          'shutdownTimeout must be a positive, finite number of milliseconds.'
        )
      }

      // 404/405 has no matched route, so no per-route snapshot to attach
      // to — there's nothing for scoped use()/route middleware to be
      // "before or after". Only unscoped use() steps apply, and they apply
      // regardless of their order relative to any route registration
      // (unlike a route's own snapshot). Computed once here, not re-read
      // from `steps` per request — `.listen()` is the one point after which
      // nothing else is expected to register more global middleware.
      const notFoundSteps = steps.filter(
        (step): step is Step & { kind: 'use' } =>
          step.kind === 'use' && step.scope === undefined
      )
      const respondNotFound = compilePipeline(notFoundSteps, notFoundHandler)

      const server = adapter.serve({
        port: options.port ?? 3000,
        hostname: options.hostname,
        websocket: websocketRoutes,
        // The adapter's own server-level cap must admit the largest body any
        // route accepts — and refuses anything above it before it reaches us.
        maxBodySize: Math.max(maxBodySize, bodyCeiling.value),
        fetch(request) {
          // Never throws synchronously: an adapter expects a Response or a
          // rejected promise.
          try {
            return handle(request)
          } catch (err) {
            return Promise.reject(err)
          }
        }
      })

      function handle(request: Request): Response | Promise<Response> {
        const method = request.method as HttpMethod
        // request.url is always a serialized absolute URL, so the pathname
        // and query are sliced out of it rather than parsing a second URL.
        const url = request.url
        const result = router.matchPathname(method, pathnameOf(url))

        // On Bun, reading request.body builds a stream (~1.4 µs, and a slower
        // json()) and reading request.headers builds a Headers object. So a
        // method that normally has a body goes by its Content-Length, and any
        // other one only reads the headers if there is a body.
        // Matched first so the route's own limit applies; an unmatched
        // request (404/405) gets the global one.
        if (
          method === 'POST' ||
          method === 'PUT' ||
          method === 'PATCH' ||
          request.body !== null
        ) {
          const limit =
            ('handler' in result && routeBodyLimits.get(result.handler)) ||
            maxBodySize
          const limited = enforceBodyLimit(request, limit)
          if (limited === null) return new Response(null, { status: 413 })
          request = limited
        }

        if ('notFound' in result || 'methodNotAllowed' in result) {
          const fallback =
            'notFound' in result
              ? respondNotFound
              : compilePipeline(
                  notFoundSteps,
                  () =>
                    new Response(null, {
                      status: 405,
                      headers: { Allow: result.allowed.join(', ') }
                    })
                )

          const ctx = createContext(request, {}, queryOf(url))
          return finalize(ctx, () => fallback(ctx))
        }

        const ctx = createContext(request, result.params, queryOf(url))

        // result.handler already has its global-steps snapshot (as of
        // its own registration) and any route-level middleware baked in.
        // It materializes ctx.response into a real Response internally
        // (see compilePipeline) whenever it has middleware/provide/validate
        // steps; the fast path (no steps at all) never touches it, so
        // it's built here instead.
        return finalize(ctx, () => result.handler(ctx))
      }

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

      const stopServer = (closeActiveConnections?: boolean) => {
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
        stop: stopServer,
        async [Symbol.asyncDispose]() {
          await stopServer()
        }
      }
    }
  }

  attachInternal(app, {
    root: router.root,
    websocketRoutes,
    records,
    bodyCeiling
  })

  return app
}

/**
 * Every route registered on `app`, in registration order, with the schemas
 * and metadata each one declared and its final (prefixed) path. Routes
 * mounted from a module are included; `ws()` routes are not, having no
 * contract to describe.
 *
 * The read-only view of what would otherwise be private state — enough for
 * `@arcton/openapi` and anything else that documents or inspects an app,
 * without exposing the router or the pipeline.
 */
export function routesOf<T>(app: ArctonApp<T>): readonly RouteRecord[] {
  const internal = getInternal(app)
  if (!internal) {
    throw new Error('routesOf() expects an Arcton app')
  }
  return internal.records
}
