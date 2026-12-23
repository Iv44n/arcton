import type {
  BaseContext,
  Body,
  Context,
  QueryParams,
  RouteParams
} from './http.ts'
import type { RouteRecord } from './route-record.ts'

export type RouteHandler<
  P = RouteParams,
  Q = QueryParams,
  TBody = {},
  TProvided = {}
> = (
  ctx: Context<P, Q, TBody, TProvided>
) => (Body | void) | Promise<Body | void>

// `err` is `unknown`, not `Error` — a thrown value in JS isn't guaranteed to
// be one.
export type ErrorHandler<
  P = RouteParams,
  Q = QueryParams,
  TBody = {},
  TProvided = {}
> = (
  err: unknown,
  ctx: Context<P, Q, TBody, TProvided>
) => (Body | void) | Promise<Body | void>

export type NextFunction = () => Promise<void>

// P/Q: route params/query (route-level middleware, typed by the route it's
// attached to and by any params/query schema on it — global middleware via
// app.use() stays at the defaults, RouteParams/QueryParams, since it runs
// before route-level validation). TBody/TProvided: accumulated context so
// far in the chain (see Context<P, Q, TBody, TProvided>).
//
// Parameter order is load-bearing: P, Q, TBody, TProvided — inserting Q/TBody
// anywhere else would silently rebind any existing 2-arg explicit usage
// (e.g. `Middleware<{id: string}, {user: User}>`) to mean something
// different instead of failing to compile.
export type Middleware<
  P = RouteParams,
  Q = QueryParams,
  TBody = {},
  TProvided = {}
> = (
  ctx: Context<P, Q, TBody, TProvided>,
  next: NextFunction
) => Promise<Body | void> | Body | void

/**
 * A middleware that documents or inspects the app it is registered on. When
 * it is passed to `use()`, the app calls `bindRoutes` with a reader of its
 * route records — read at request time, so every module mounted by then is
 * included. Nothing else about the middleware changes.
 */
export interface RouteAwareMiddleware extends Middleware {
  bindRoutes(routes: () => readonly RouteRecord[]): void
}

// Keys a provide() call is not allowed to add — the base Context fields
// (request/params/query/response), 'body' (owned by route()'s TBody slot,
// see BodyFor<> in index.ts — a provide()d "body" would type as an
// intersection with a route's body schema output but get silently
// overwritten by it at runtime, since 'validate' steps always run after
// 'provide' steps), and anything already provided earlier in the chain.
// Re-providing an existing key would silently collapse its type to an
// intersection of both shapes instead of erroring.
export type ReservedKeys<TProvided> =
  keyof BaseContext | 'body' | 'contentType' | keyof TProvided

// No `next`, no Body semantics — the return value IS the new context slice,
// merged into TProvided by intersection (ArctonApp.provide() adds R, it
// doesn't replace TProvided). provide() always runs before route-level
// validation, so it only ever sees the raw params/query defaults, never a
// route's params/query/body schema output — hence the bare
// RouteParams/QueryParams/{} here, not generics.
export type ProvideFn<TProvided, R extends Record<string, unknown>> = (
  ctx: Context<RouteParams, QueryParams, {}, TProvided>
) => R | Promise<R>

// Registered per exact Content-Type via ArctonApp.parser() — only sees the
// raw Request, not ctx, since parsing has nothing to do with route context.
// `undefined` means "not handled" (keeps looking, ultimately 415) — chosen
// over a truthy check so a legitimately parsed `false`/`0`/`''`/`null`
// still counts as handled.
export type BodyParser = (request: Request) => unknown | Promise<unknown>
