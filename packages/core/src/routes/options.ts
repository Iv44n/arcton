import type {
  Body,
  BodyChunk,
  Context,
  Middleware,
  QueryParams,
  RouteDetail,
  RouteHandler,
  RouteRecord,
  StandardSchemaV1
} from '@arcton/contracts'
import { normalizeMediaType } from '../http/body-parser.ts'
import type { ExtractParams, RouteParamNames } from '../router/types.ts'

type ParamsFor<
  Route extends string,
  PSchema extends StandardSchemaV1 | undefined
> = PSchema extends StandardSchemaV1
  ? StandardSchemaV1.InferOutput<PSchema>
  : ExtractParams<Route>

type InputOf<S extends StandardSchemaV1> = NonNullable<
  S['~standard']['types']
>['input']

// What the schema requires and the path can't provide: always a 400. Untyped
// inputs and paths widened to `string` can't be checked.
type MissingParams<Route extends string, Input> = string extends
  Route | keyof Input
  ? never
  : Exclude<
      {
        [K in keyof Input]-?: {} extends Pick<Input, K> ? never : K
      }[keyof Input],
      RouteParamNames<Route>
    >

/** `unknown` for a schema that fits the path, else a message to show. */
type FitsPath<
  Route extends string,
  PSchema extends StandardSchemaV1 | undefined
> = PSchema extends StandardSchemaV1
  ? [MissingParams<Route, InputOf<PSchema>>] extends [never]
    ? unknown
    : `The path has no ":${MissingParams<Route, InputOf<PSchema>> & string}" param`
  : unknown

type QueryFor<QSchema extends StandardSchemaV1 | undefined> =
  QSchema extends StandardSchemaV1
    ? StandardSchemaV1.InferOutput<QSchema>
    : QueryParams

export type ContentMap = Record<string, StandardSchemaV1>

// A bare schema is required and JSON only; `content` accepts exactly the media
// types it lists.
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

// No `body` key without a schema, so reading it is a compile error.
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

// Bodies a schema can't describe: they are sent as they are.
type OpaqueBody = Response | ReadableStream | Blob | AsyncIterable<BodyChunk>

// A schema for `undefined` also takes a handler that returns nothing.
type SchemaBody<T> = unknown extends T
  ? Body | void
  : T extends undefined
    ? T | void
    : T extends Body | void
      ? T
      : never

// `{ 404: schema }` alone documents an error, and says nothing of the rest.
type DeclaresSuccess<RSchema> = `${keyof RSchema & number}` extends infer Status
  ? Extract<Status, `2${string}`> extends never
    ? false
    : true
  : never

type ResultFor<RSchema extends ResponseSchemas | undefined> =
  RSchema extends StandardSchemaV1
    ? SchemaBody<StandardSchemaV1.InferOutput<RSchema>> | OpaqueBody
    : RSchema extends Record<number, infer S extends StandardSchemaV1>
      ? DeclaresSuccess<RSchema> extends false
        ? Body | void
        : SchemaBody<StandardSchemaV1.InferOutput<S>> | OpaqueBody
      : Body | void

export interface RouteOptions<
  Route extends string,
  TProvided,
  PSchema extends StandardSchemaV1 | undefined = undefined,
  QSchema extends StandardSchemaV1 | undefined = undefined,
  BSchema extends BodyOption | undefined = undefined,
  RSchema extends ResponseSchemas | undefined = undefined
> {
  params?: PSchema & FitsPath<Route, PSchema>
  query?: QSchema
  body?: BSchema
  /**
   * What this route responds with, per status code. A bare schema is
   * shorthand for `{ 200: schema }`.
   *
   * Checked by the compiler, not at runtime, so it costs nothing per request:
   * once a 2xx status is declared, the handler has to return what one of the
   * schemas describes (or a `Response`, a stream or a `Blob`). Declare a status
   * with no body with a schema for `undefined`.
   */
  response?: RSchema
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
  handler: (
    ctx: Context<
      ParamsFor<Route, PSchema>,
      QueryFor<QSchema>,
      BodyFor<BSchema>,
      TProvided
    >
  ) => ResultFor<RSchema> | Promise<ResultFor<RSchema>>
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
