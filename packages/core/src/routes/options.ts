import type {
  Middleware,
  QueryParams,
  RouteDetail,
  RouteHandler,
  RouteRecord,
  StandardSchemaV1
} from '@arcton/contracts'
import { normalizeMediaType } from '../http/body-parser.ts'
import type { ExtractParams } from '../router/types.ts'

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

export type ContentMap = Record<string, StandardSchemaV1>

// A bare schema (always required; application/json only), `{ schema, optional }`
// to also accept a request with no body at all, or `{ content, optional }` to
// accept exactly the listed media types, each with its own schema.
export type BodyOption =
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

/** What a route declares beyond its method and path. */
export type RouteContract = Omit<RouteRecord, 'method' | 'path'>

export interface RouteDefinition {
  middleware: Middleware[]
  handler: RouteHandler
  contract?: RouteContract
  maxBodySize?: number
}

interface UntypedRouteOptions {
  params?: StandardSchemaV1
  query?: StandardSchemaV1
  body?: BodyOption
  response?: ResponseSchemas
  detail?: RouteDetail
  maxBodySize?: number
  middleware?: Middleware[]
  handler: RouteHandler
}

// The `(...middleware, handler)` shape always ends in a function, so a lone
// object can only be a RouteOptions.
function isRouteOptions(value: unknown): value is UntypedRouteOptions {
  return typeof value === 'object' && value !== null
}

/** Normalizes both call shapes of `get()`/`post()`/... into one. */
export function toRouteDefinition(
  args: unknown[],
  label: string
): RouteDefinition {
  if (args.length !== 1 || !isRouteOptions(args[0])) {
    return {
      middleware: args.slice(0, -1) as Middleware[],
      handler: args[args.length - 1] as RouteHandler
    }
  }

  const options = args[0]
  if (typeof options.handler !== 'function') {
    throw new Error(`${label}: RouteOptions requires a "handler" function`)
  }
  const body = normalizeBody(options.body)
  return {
    middleware: options.middleware ?? [],
    handler: options.handler,
    contract: {
      params: options.params,
      query: options.query,
      body: body.schema,
      bodyContent: body.content,
      bodyOptional: body.optional,
      response: normalizeResponse(options.response),
      detail: options.detail
    },
    maxBodySize: options.maxBodySize
  }
}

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
