import type { HttpMethod } from './http.ts'
import type { StandardSchemaV1 } from './standard-schema.ts'

/** Documentation-only metadata carried through to an OpenAPI operation. */
export interface RouteDetail {
  operationId?: string
  summary?: string
  description?: string
  tags?: string[]
  deprecated?: boolean
  /** Leaves the route out of generated documentation; it is still served. */
  hide?: boolean
}

// What a route declared, kept alongside the route tree — the tree itself
// stores composed handlers only, so the schemas would otherwise be
// unrecoverable after registration. The original Standard Schemas are kept,
// not a converted form: what a consumer needs them for (JSON Schema, a client
// generator, a test helper) isn't core's business to decide.
//
// `path` is final — the mounting prefix chain is already applied (see
// mountApp in packages/core/src/index.ts), so a record from a module reads
// the same as one registered on the root app.
export interface RouteRecord {
  method: HttpMethod
  path: string
  params?: StandardSchemaV1
  query?: StandardSchemaV1
  body?: StandardSchemaV1
  /** Media type → schema, when the route lists the media types it accepts. */
  bodyContent?: Record<string, StandardSchemaV1>
  /** The route accepts a request with no body at all. */
  bodyOptional?: boolean
  /** Normalized from `RouteOptions.response`, always keyed by status code. */
  response?: Record<number, StandardSchemaV1>
  detail?: RouteDetail
}
