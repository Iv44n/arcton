import type {
  Body,
  Context,
  Middleware,
  StandardSchemaV1
} from '@arcton/contracts'

export type Step =
  | { kind: 'provide'; fn: (ctx: Context) => unknown | Promise<unknown> }
  | { kind: 'use'; fn: Middleware; scope?: string }
  | {
      kind: 'validate'
      params?: StandardSchemaV1
      query?: StandardSchemaV1
      body?: StandardSchemaV1
      bodyContent?: Record<string, StandardSchemaV1>
      bodyOptional?: boolean
    }

/** A compiled stage: this step plus everything downstream of it. */
export type Run = (ctx: Context) => Body | void | Promise<Body | void>
