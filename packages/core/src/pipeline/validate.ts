import type { BodyParser, Context, StandardSchemaV1 } from '@arcton/contracts'
import {
  DEFAULT_BODY_MEDIA_TYPE,
  normalizeMediaType,
  parseBody
} from '../http/body-parser.ts'
import { errorDispatchOf } from '../http/context.ts'
import {
  defaultErrorResponse,
  isRequestError,
  UnsupportedMediaTypeError,
  ValidationError
} from '../http/errors.ts'
import { mapResponse } from '../http/response.ts'
import { isThenable } from '../utils/is-thenable.ts'
import type { Run, Step } from './step.ts'

type ValidateStep = Extract<Step, { kind: 'validate' }>
type Check = (ctx: Context) => void | Promise<void>

export function compileValidate(
  step: ValidateStep,
  customParsers: ReadonlyMap<string, BodyParser>,
  run: Run
): Run {
  const checks: Check[] = []
  if (step.params) {
    checks.push(
      compileCheck(
        step.params,
        ctx => ctx.params,
        (ctx, value) => {
          ctx.params = value as Context['params']
        }
      )
    )
  }
  if (step.query) {
    checks.push(
      compileCheck(
        step.query,
        ctx => ctx.query,
        (ctx, value) => {
          ctx.query = value as Context['query']
        }
      )
    )
  }
  if (step.body || step.bodyContent) {
    checks.push(compileBodyCheck(step, customParsers))
  }

  const validate = (ctx: Context, from: number): void | Promise<void> => {
    for (let i = from; i < checks.length; i++) {
      const pending = checks[i]!(ctx)
      if (!pending) continue
      return i + 1 === checks.length
        ? pending
        : pending.then(() => validate(ctx, i + 1))
    }
  }

  return ctx => {
    let pending: void | Promise<void>
    try {
      pending = validate(ctx, 0)
    } catch (err) {
      return answerRequestError(ctx, err)
    }
    if (!pending) return run(ctx)
    return pending.then(
      () => run(ctx),
      err => answerRequestError(ctx, err)
    )
  }
}

function answerRequestError(ctx: Context, err: unknown): Promise<Response> {
  if (!isRequestError(err)) throw err
  const dispatch = errorDispatchOf(ctx)
  return Promise.resolve(
    dispatch ? dispatch(err, ctx) : defaultErrorResponse(err)
  ).then(response => {
    ctx.response = mapResponse(response, ctx.response)
    return response
  })
}

function outputOf(result: StandardSchemaV1.Result<unknown>): unknown {
  if (result.issues) throw new ValidationError(result.issues)
  return result.value
}

function compileCheck(
  schema: StandardSchemaV1,
  read: (ctx: Context) => unknown,
  write: (ctx: Context, value: unknown) => void
): Check {
  const standard = schema['~standard']
  return ctx => {
    const result = standard.validate(read(ctx))
    if (isThenable(result)) {
      return Promise.resolve(result).then(settled =>
        write(ctx, outputOf(settled))
      )
    }
    write(ctx, outputOf(result))
  }
}

function compileBodyCheck(
  step: ValidateStep,
  customParsers: ReadonlyMap<string, BodyParser>
): Check {
  const byMediaType = step.bodyContent !== undefined
  const standards = new Map(
    Object.entries(
      step.bodyContent ?? { [DEFAULT_BODY_MEDIA_TYPE]: step.body! }
    ).map(([mediaType, schema]) => [mediaType, schema['~standard']])
  )

  return ctx => {
    const target = ctx as { body?: unknown; contentType?: string }
    if (step.bodyOptional && ctx.request.body === null) {
      target.body = undefined
      if (byMediaType) target.contentType = undefined
      return
    }

    const mediaType = normalizeMediaType(
      ctx.request.headers.get('content-type') ?? ''
    )
    const standard = standards.get(mediaType)
    if (!standard) throw new UnsupportedMediaTypeError()

    const store = (result: StandardSchemaV1.Result<unknown>): void => {
      target.body = outputOf(result)
      if (byMediaType) target.contentType = mediaType
    }
    return parseBody(ctx.request, customParsers, mediaType).then(parsed => {
      if (!parsed.ok) {
        throw parsed.reason === 'invalid-body'
          ? new ValidationError([{ message: 'Invalid request body' }])
          : new UnsupportedMediaTypeError()
      }
      const result = standard.validate(parsed.value)
      if (isThenable(result)) return Promise.resolve(result).then(store)
      store(result)
    })
  }
}
