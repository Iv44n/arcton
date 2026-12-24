import type { Context, QueryParams, RouteParams } from '@arcton/contracts'
import { createResponseContext } from './response.ts'
import { parseQuery, queryOf } from './url.ts'

export type ErrorDispatch = (err: unknown, ctx: Context) => Promise<Response>

// The app's onError() dispatch rides on ctx under a symbol key — no
// per-request WeakMap entry or closure.
export const ERROR_DISPATCH: unique symbol = Symbol('arcton.errorDispatch')

export function errorDispatchOf(ctx: Context): ErrorDispatch | undefined {
  return (ctx as { [ERROR_DISPATCH]?: ErrorDispatch })[ERROR_DISPATCH]
}

export type ErrorHeaders = (headers: Headers) => void

// What a middleware wants on the response to an error, which it can't reach
// after next() because that rejects. Symbol.for: @arcton/cors sets it without
// depending on core.
const ERROR_HEADERS = Symbol.for('arcton.errorHeaders')

export function errorHeadersOf(ctx: Context): ErrorHeaders | undefined {
  return (ctx as { [ERROR_HEADERS]?: ErrorHeaders })[ERROR_HEADERS]
}

// A class, not a literal with accessors: that has no fixed shape under
// `bun compile` and costs ~600 ns per request.
export class RequestContext implements Context {
  request: Request
  params: RouteParams
  response: Context['response'] = createResponseContext();
  [ERROR_DISPATCH]: ErrorDispatch | undefined
  #source: Request
  #query: QueryParams | undefined = undefined

  constructor(
    request: Request,
    params: RouteParams,
    dispatch: ErrorDispatch | undefined
  ) {
    this.request = request
    this.params = params
    this[ERROR_DISPATCH] = dispatch
    this.#source = request
  }

  // Parsed on first read; a 'validate' step replaces it with its output.
  get query(): QueryParams {
    return (this.#query ??= parseQuery(queryOf(this.#source.url)))
  }
  set query(next: QueryParams) {
    this.#query = next
  }
}
