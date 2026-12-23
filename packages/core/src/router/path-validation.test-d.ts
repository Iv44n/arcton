// Type-only tests for compile-time route path validation (PathProblem /
// ValidPath / ValidWsPath). Same convention as types.test-d.ts: checked by
// `tsc --noEmit`; a stray `@ts-expect-error` on a line that compiles is
// itself an error, which is what makes each case a real assertion.

import { Arcton } from '../index.ts'

const app = Arcton()
const handler = () => {}
const mw = async () => {}

// ── Valid paths still compile, and params stay inferred ─────────────────────

app.get('/', handler)
app.get('/users/', handler)
app.get('/users/:id', ({ params }) => {
  params.id satisfies string
})
app.get('/a/:a/b/:b', ({ params }) => {
  params.a satisfies string
  params.b satisfies string
})
app.get('/files/*path', ({ params }) => {
  params.path satisfies string
})
app.get('/files/*path/', handler)
app.get('/users/:id', mw, handler)
app.get('/users/:id', { handler })
app.all('/api/auth/*path', handler)

// A non-literal string can't be checked statically; runtime still validates.
declare const dynamicPath: string
app.get(dynamicPath, handler)
app.post(dynamicPath, mw, handler)
app.put(dynamicPath, { handler })
app.all(dynamicPath, handler)

// ── Leading "/" ─────────────────────────────────────────────────────────────

// @ts-expect-error - must start with "/"
app.get('users', handler)
// @ts-expect-error - must start with "/"
app.get('users', mw, handler)
// @ts-expect-error - must start with "/"
app.get('users', { handler })
// @ts-expect-error - must start with "/"
app.all('users', handler)
// @ts-expect-error - empty path has no leading "/"
app.get('', handler)

// ── No empty segments ───────────────────────────────────────────────────────

// @ts-expect-error - "//" is an empty segment
app.get('/a//b', handler)
// @ts-expect-error - "//" is an empty segment
app.get('/a//b', mw, handler)
// @ts-expect-error - "//" is an empty segment
app.get('/a//b', { handler })
// @ts-expect-error - "//" is an empty segment
app.all('//', handler)

// ── No duplicate param names ────────────────────────────────────────────────

// @ts-expect-error - ":id" twice
app.get('/a/:id/b/:id', handler)
// @ts-expect-error - ":id" twice
app.get('/a/:id/b/:id', mw, handler)
// @ts-expect-error - ":id" twice
app.post('/a/:id/b/:id', { handler })
// @ts-expect-error - ":id" twice
app.all('/a/:id/b/:id', handler)
// @ts-expect-error - a wildcard name counts too
app.get('/a/:rest/*rest', handler)

// ── Wildcard must be last ───────────────────────────────────────────────────

// @ts-expect-error - wildcard isn't the last segment
app.get('/files/*path/more', handler)
// @ts-expect-error - wildcard isn't the last segment
app.get('/files/*path/more', mw, handler)
// @ts-expect-error - wildcard isn't the last segment
app.get('/files/*path/more', { handler })
// @ts-expect-error - wildcard isn't the last segment
app.all('/files/*path/more', handler)
