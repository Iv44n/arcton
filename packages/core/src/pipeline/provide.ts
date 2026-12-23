import type { Context } from '@arcton/contracts'
import { isThenable } from '../utils/is-thenable.ts'
import { unwrap } from '../utils/unwrap.ts'
import type { Run } from './step.ts'

export function compileProvide(
  fn: (ctx: Context) => unknown | Promise<unknown>,
  run: Run
): Run {
  return ctx => {
    const provided = unwrap(fn(ctx))
    if (isThenable(provided)) {
      return Promise.resolve(provided).then(resolved => {
        Object.assign(ctx, resolved)
        return run(ctx)
      })
    }
    Object.assign(ctx, provided)
    return run(ctx)
  }
}
