// Standard Schema (https://standardschema.dev/) — a vendor-neutral interface
// that validation libraries (Zod 3.24+, Valibot, ArkType, ...) implement, so
// route()'s params/query/body accept any of them without Arcton depending on
// one specifically. `types` is a phantom field — never populated at runtime,
// read only through `InferOutput` for type inference at zero runtime cost.
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly '~standard': StandardSchemaV1.Props<Input, Output>
}

export namespace StandardSchemaV1 {
  export interface Props<Input = unknown, Output = Input> {
    readonly version: 1
    readonly vendor: string
    readonly validate: (
      value: unknown
    ) => Result<Output> | Promise<Result<Output>>
    readonly types?: Types<Input, Output> | undefined
  }
  export interface Types<Input = unknown, Output = Input> {
    readonly input: Input
    readonly output: Output
  }
  export type Result<Output> = SuccessResult<Output> | FailureResult
  export interface SuccessResult<Output> {
    readonly value: Output
    readonly issues?: undefined
  }
  export interface FailureResult {
    readonly issues: ReadonlyArray<Issue>
  }
  export interface Issue {
    readonly message: string
    readonly path?: ReadonlyArray<PropertyKey | PathSegment> | undefined
  }
  export interface PathSegment {
    readonly key: PropertyKey
  }
  export type InferOutput<Schema extends StandardSchemaV1> = NonNullable<
    Schema['~standard']['types']
  >['output']
}

// Standard JSON Schema (https://standardschema.dev/json-schema) — a sibling
// spec sharing the same `~standard` key, so a schema that supports it is
// detected by feature, not by vendor: `'jsonSchema' in schema['~standard']`.
// Declared here rather than depending on @standard-schema/spec, same as
// StandardSchemaV1 above. Nothing in the framework reads this; it exists so
// packages built on Arcton (see routesOf in @arcton/core) can derive documentation
// from the very schemas already used for validation.
export interface StandardJSONSchemaV1 {
  readonly '~standard': StandardJSONSchemaV1.Props
}

export namespace StandardJSONSchemaV1 {
  export interface Props {
    readonly jsonSchema: Converter
  }
  // `input` and `output` differ for any schema with a transform — the value
  // accepted by a request is not the value a handler produces. Both may throw
  // when a schema has no JSON Schema representation (e.g. Zod's `z.date()`).
  export interface Converter {
    readonly input: (options: Options) => Record<string, unknown>
    readonly output: (options: Options) => Record<string, unknown>
  }
  export type Target =
    'draft-2020-12' | 'draft-07' | 'openapi-3.0' | ({} & string)
  export interface Options {
    readonly target: Target
    readonly libraryOptions?: Record<string, unknown> | undefined
  }
}
