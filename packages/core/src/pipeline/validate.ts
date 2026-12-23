import type { BodyParser, Context, StandardSchemaV1 } from '@arcton/contracts'
import {
  DEFAULT_BODY_MEDIA_TYPE,
  normalizeMediaType,
  type ParsedBody,
  parseBody
} from '../http/body-parser.ts'
import { errorDispatchOf } from '../http/context.ts'
import {
  defaultErrorResponse,
  isRequestError,
  PayloadTooLargeError,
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
  const body =
    step.body || step.bodyContent
      ? compileBody(step, customParsers, run)
      : undefined
  // The body comes last, and goes on to `run` by itself.
  const proceed = body ?? run

  const validate = (ctx: Context, from: number): void | Promise<void> => {
    for (let i = from; i < checks.length; i++) {
      const pending = checks[i]!(ctx)
      if (!pending) continue
      return i + 1 === checks.length
        ? pending
        : pending.then(() => validate(ctx, i + 1))
    }
  }

  if (checks.length === 0) return proceed

  return ctx => {
    let pending: void | Promise<void>
    try {
      pending = validate(ctx, 0)
    } catch (err) {
      return answerRequestError(ctx, err)
    }
    if (!pending) return proceed(ctx)
    return pending.then(
      () => proceed(ctx),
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

type StandardProps = StandardSchemaV1['~standard']

function compileBody(
  step: ValidateStep,
  customParsers: ReadonlyMap<string, BodyParser>,
  run: Run
): Run {
  const byMediaType = step.bodyContent !== undefined
  const standards = new Map<string, StandardProps>(
    Object.entries(
      step.bodyContent ?? { [DEFAULT_BODY_MEDIA_TYPE]: step.body! }
    ).map(([mediaType, schema]) => [mediaType, schema['~standard']])
  )
  const jsonStandard = standards.get(DEFAULT_BODY_MEDIA_TYPE)

  function store(
    ctx: Context,
    mediaType: string,
    result: StandardSchemaV1.Result<unknown>
  ): void {
    const target = ctx as { body?: unknown; contentType?: string }
    target.body = outputOf(result)
    if (byMediaType) target.contentType = mediaType
  }

  // One callback from the parsed value to the handler: a promise per stage
  // would cost more than the stages.
  function accept(
    ctx: Context,
    mediaType: string,
    standard: StandardProps,
    value: unknown
  ): ReturnType<Run> {
    try {
      const result = standard.validate(value)
      if (isThenable(result)) {
        return Promise.resolve(result)
          .then(settled => store(ctx, mediaType, settled))
          .then(
            () => run(ctx),
            err => answerRequestError(ctx, err)
          )
      }
      store(ctx, mediaType, result)
    } catch (err) {
      return answerRequestError(ctx, err)
    }
    return run(ctx)
  }

  function acceptParsed(
    ctx: Context,
    mediaType: string,
    standard: StandardProps,
    parsed: ParsedBody
  ): ReturnType<Run> {
    if (parsed.ok) return accept(ctx, mediaType, standard, parsed.value)
    return answerRequestError(
      ctx,
      parsed.reason === 'invalid-body'
        ? invalidBody()
        : new UnsupportedMediaTypeError()
    )
  }

  return ctx => {
    const { request } = ctx
    if (step.bodyOptional && request.body === null) {
      const target = ctx as { body?: unknown; contentType?: string }
      target.body = undefined
      if (byMediaType) target.contentType = undefined
      return run(ctx)
    }

    const contentType = request.headers.get('content-type') ?? ''
    if (
      contentType === DEFAULT_BODY_MEDIA_TYPE &&
      jsonStandard !== undefined &&
      customParsers.size === 0
    ) {
      return request.json().then(
        value => accept(ctx, contentType, jsonStandard, value),
        err =>
          answerRequestError(
            ctx,
            err instanceof PayloadTooLargeError ? err : invalidBody()
          )
      )
    }

    const mediaType = normalizeMediaType(contentType)
    const standard = standards.get(mediaType)
    if (!standard) {
      return answerRequestError(ctx, new UnsupportedMediaTypeError())
    }
    return parseBody(request, customParsers, mediaType).then(
      parsed => acceptParsed(ctx, mediaType, standard, parsed),
      err => answerRequestError(ctx, err)
    )
  }
}

function invalidBody(): ValidationError {
  return new ValidationError([{ message: 'Invalid request body' }])
}
