import type { Body, Context } from '@arcton/contracts'
import { mapResponse } from '../http/response.ts'
import { primeIterable } from '../http/stream.ts'
import { isThenable } from '../utils/is-thenable.ts'

// A streamable iterable is advanced to its first result first (see
// primeIterable), so what runs before its first `yield` can still set
// ctx.response, and a throw there fails like a throwing handler. Anything
// else materializes right away, synchronously.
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
