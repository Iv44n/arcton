export type HttpMethod =
  'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'HEAD' | 'OPTIONS'

export type RouteParams = Record<string, string>
export type QueryParams = Record<string, string>

export interface ResponseContext {
  status?: number
  headers: Headers
}

export interface BaseContext<P = RouteParams, Q = QueryParams> {
  request: Request
  params: P
  query: Q
  response: ResponseContext
}

// TBody accumulates flat onto Context via intersection, same as TProvided —
// {} (no `body` key at all) unless a route declares a body schema (see
// ArctonApp.route() in packages/core/src/index.ts). TProvided accumulates
// the same way, grown exclusively through ArctonApp.provide() (see
// Middleware types below); consumed by destructuring, e.g.
// `({ user }) => user.id`.
//
// P/Q have no `extends RouteParams`/`extends QueryParams` bound (only a
// default) — a schema with coercion (e.g. Zod's `z.coerce.number()`) can
// produce a params/query shape with non-string values, which wouldn't
// satisfy that bound.
export type Context<
  P = RouteParams,
  Q = QueryParams,
  TBody = {},
  TProvided = {}
> = BaseContext<P, Q> & TBody & TProvided

// What a streamed iterable may yield. Strings are sent as UTF-8, other views
// and ArrayBuffers as their bytes; any other chunk errors the stream.
export type BodyChunk = string | ArrayBufferView | ArrayBuffer

export type Body =
  | object
  | string
  | ArrayBufferView // Uint8Array, TypedArrays, DataView, Buffer (Node)
  | ArrayBuffer
  | Blob
  | FormData
  | URLSearchParams
  | ReadableStream
  | AsyncIterable<BodyChunk> // async generator, Node Readable — streamed
  | Iterator<BodyChunk> // sync generator object — streamed
  | Response // escape hatch
