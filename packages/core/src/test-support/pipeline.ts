import type { BodyParser, Context, RouteHandler } from '@arcton/contracts'
import { ERROR_DISPATCH, type ErrorDispatch } from '../http/context'
import { compilePipeline } from '../pipeline/compile'
import type { Step } from '../pipeline/step'

export function runPipeline(
  steps: Step[],
  handler: RouteHandler,
  ctx: Context,
  parsers?: ReadonlyMap<string, BodyParser>
) {
  return compilePipeline(steps, handler, parsers)(ctx)
}

export function makeCtx(overrides: Partial<Context> = {}): Context {
  return {
    request: new Request('http://localhost/'),
    params: {},
    query: {},
    response: { headers: new Headers() },
    ...overrides
  }
}

export function bindErrorDispatch(ctx: Context, dispatch: ErrorDispatch): void {
  Object.assign(ctx, { [ERROR_DISPATCH]: dispatch })
}
