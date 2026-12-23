/**
 * Mistakes the compiler reports, with its own words. `scripts/check-home.ts`
 * compiles each one, and `message` has to be reported at `mark`.
 */
export const mistakes = [
  {
    id: "params",
    code: `app.get('/users/:id', {
  params: z.object({ uid: z.string() }),
  handler: ctx => findUser(ctx.params.uid)
})`,
    line: 2,
    mark: "params",
    message: 'The path has no ":uid" param',
  },
  {
    id: "response",
    code: `app.get('/users/:id', {
  response: z.object({ id: z.string() }),
  handler: ctx => ({ id: Number(ctx.params.id) })
})`,
    line: 1,
    mark: "get",
    message: "Type 'number' is not assignable to type 'string'",
  },
  {
    id: "path",
    code: `app.get('/users/:id/posts/:id', ctx => {
  return ctx.params.id
})`,
    line: 1,
    mark: "'/users/:id/posts/:id'",
    message: 'Route path has a duplicate parameter name "id"',
  },
] as const;

export const mistakesPrelude = `import { Arcton } from '@arcton/core'
import { z } from 'zod'

declare function findUser(id: string): object
const app = Arcton()
`;
