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

// The type parameter order is public: P, Q, TBody, TProvided.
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

// Re-providing a key would collapse its type to an intersection, and a
// route's validated `body` would overwrite a provided one.
export type ReservedKeys<TProvided> =
  keyof BaseContext | 'body' | 'contentType' | keyof TProvided

// Runs before route validation, so it only sees the raw params/query.
export type ProvideFn<TProvided, R extends Record<string, unknown>> = (
  ctx: Context<RouteParams, QueryParams, {}, TProvided>
) => R | Promise<R>

// `undefined` means "not handled" and ends in a 415.
export type BodyParser = (request: Request) => unknown | Promise<unknown>
