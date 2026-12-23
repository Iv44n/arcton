import type { StandardSchemaV1 } from '@arcton/contracts'

/** A schema whose output is `fn(value)`; a throw becomes a single issue. */
export function fakeSchema<Input, Output>(
  fn: (v: Input) => Output
): StandardSchemaV1<Input, Output> {
  return {
    '~standard': {
      version: 1,
      vendor: 'fake',
      validate: (value: unknown) => {
        try {
          return { value: fn(value as Input) }
        } catch (err) {
          return { issues: [{ message: (err as Error).message }] }
        }
      }
    }
  }
}

export function rejectingSchema(
  issues: ReadonlyArray<StandardSchemaV1.Issue> = [{ message: 'nope' }]
): StandardSchemaV1 {
  return {
    '~standard': { version: 1, vendor: 'fake', validate: () => ({ issues }) }
  }
}
