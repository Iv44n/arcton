import type { Body, Context } from '@arcton/contracts'
import { mapResponse } from '../http/response.ts'
import { primeIterable } from '../http/stream.ts'
import { isThenable } from '../utils/is-thenable.ts'

// Turns ctx.response into the real Response before the next layer out runs, so
// post-next() code can still mutate its headers.
export function finalizeBody(
  ctx: Context,
  result: Body | void
): Body | void | Promise<Body | void> {
  const primed = primeIterable(result)
  if (isThenable(primed)) {
    return Promise.resolve(primed).then(ready => {
      ctx.response = mapResponse(ready, ctx.response)
      return ready
    })
  }
  ctx.response = mapResponse(primed, ctx.response)
  return primed
}
