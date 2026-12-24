// Type-only tests for `ArctonApp<TProvided>`, `provide()`, route-level
// middleware combined with provided context, and `route()`'s params/query/
// body schema validation. Same convention as router/types.test-d.ts:
// checked purely by `tsc --noEmit`, no runtime assertions, excluded from
// `bun test`'s file matching (`.test-d.ts`, not `.test.ts`).

import { bunAdapter } from '@arcton/adapter-bun'
import {
  Arcton,
  type HttpError,
  type Middleware,
  type QueryParams,
  type StandardSchemaV1,
  ValidationError
} from '../index.ts'

interface User {
  id: string
}
interface Permissions {
  roles: string[]
}

// ── provide(): grows TProvided, destructured flat off ctx ──────────────────

const withAuth = Arcton().provide(async () => ({ user: { id: 'u1' } as User }))

withAuth.get('/me', ({ user }) => {
  user.id satisfies string
})

// A handler registered before provide() doesn't see the provided key.
Arcton().get('/early', ctx => {
  // @ts-expect-error - "user" not provided yet at this point in the chain
  ctx.user
})

// provide() composes — a later one can read what an earlier one added.
const withBoth = withAuth.provide(async ({ user }) => ({
  permissions: { roles: [user.id] } as Permissions
}))

withBoth.get('/admin', ({ user, permissions }) => {
  user.id satisfies string
  permissions.roles satisfies string[]
})

// Re-providing an already-provided key is rejected.
// @ts-expect-error - "user" is already provided by withAuth
withAuth.provide(() => ({ user: 'oops' }))

// Providing a key that collides with a base Context field is rejected.
// @ts-expect-error - "params" collides with the reserved Context field
Arcton().provide(() => ({ params: 'oops' }))

// ── route-level middleware + provide(), combined ────────────────────────────

const routeAuth: Middleware<
  { id: string },
  QueryParams,
  {},
  { user: User }
> = async (ctx, next) => {
  ctx.params.id satisfies string
  ctx.user.id satisfies string
  await next()
}

withBoth.get(
  '/users/:id/profile',
  routeAuth,
  ({ params, user, permissions }) => {
    params.id satisfies string
    user.id satisfies string
    permissions.roles satisfies string[]
  }
)

// Route-level middleware typed for the wrong route's params is rejected.
const wrongParamsMw: Middleware<
  { slug: string },
  QueryParams,
  {},
  { user: User }
> = async (_ctx, next) => {
  await next()
}
// @ts-expect-error - Middleware<{slug: string}, ...> doesn't match "/users/:id"'s {id: string}
withBoth.get('/users/:id', wrongParamsMw, _ctx => {})

// 0-middleware call (backward-compat shape) still works with provided context.
withBoth.get('/users/:id', ({ params, user }) => {
  params.id satisfies string
  user.id satisfies string
})

// ── get/post(path, options): params/query/body schemas, combinable ─────────

function fakeSchema<Input, Output>(
  fn: (v: Input) => Output
): StandardSchemaV1<Input, Output> {
  return {
    '~standard': {
      version: 1,
      vendor: 'fake',
      validate: (v: unknown) => ({ value: fn(v as Input) })
    }
  }
}

const idParams = fakeSchema((v: Record<string, string>) => ({
  id: Number(v.id)
}))
const limitQuery = fakeSchema((v: Record<string, string>) => ({
  limit: v.limit ? Number(v.limit) : undefined
}))
const createUserBody = fakeSchema((v: unknown) => ({
  name: String((v as { name: unknown }).name)
}))

// No schema at all — same as the plain-handler shape, ctx.body doesn't exist.
Arcton().get('/users/:id', {
  handler: ctx => {
    ctx.params.id satisfies string
    ctx.query satisfies Record<string, string>
    // @ts-expect-error - no body schema declared, ctx.body doesn't exist
    ctx.body
  }
})

// params only.
Arcton().get('/users/:id', {
  params: idParams,
  handler: ctx => {
    ctx.params.id satisfies number
    ctx.query satisfies Record<string, string>
  }
})

// query only.
Arcton().get('/users/:id', {
  query: limitQuery,
  handler: ctx => {
    ctx.params.id satisfies string
    ctx.query.limit satisfies number | undefined
  }
})

// body only.
Arcton().post('/users/:id', {
  body: createUserBody,
  handler: ctx => {
    ctx.params.id satisfies string
    ctx.body.name satisfies string
  }
})

// params + query.
Arcton().get('/users/:id', {
  params: idParams,
  query: limitQuery,
  handler: ctx => {
    ctx.params.id satisfies number
    ctx.query.limit satisfies number | undefined
  }
})

// params + body.
Arcton().post('/users/:id', {
  params: idParams,
  body: createUserBody,
  handler: ctx => {
    ctx.params.id satisfies number
    ctx.body.name satisfies string
  }
})

// query + body.
Arcton().post('/users/:id', {
  query: limitQuery,
  body: createUserBody,
  handler: ctx => {
    ctx.query.limit satisfies number | undefined
    ctx.body.name satisfies string
    ctx.params.id satisfies string
  }
})

// params + query + body, plus route-level middleware seeing all three
// validated, plus TProvided from an earlier provide() still intact.
withAuth.post('/users/:id', {
  params: idParams,
  query: limitQuery,
  body: createUserBody,
  middleware: [
    async (ctx, next) => {
      ctx.params.id satisfies number
      ctx.query.limit satisfies number | undefined
      ctx.body.name satisfies string
      ctx.user.id satisfies string
      await next()
    }
  ],
  handler: ({ params, query, body, user }) => {
    params.id satisfies number
    query.limit satisfies number | undefined
    body.name satisfies string
    user.id satisfies string
    return { ok: true }
  }
})

// ── get/post(path, ...): overload disambiguation ────────────────────────────

// A bare handler still matches the plain-handler overload, not RouteOptions.
Arcton().get('/users/:id', ctx => {
  ctx.params.id satisfies string
})

// A RouteOptions with the wrong handler param type is rejected, not widened.
// @ts-expect-error - handler's ctx.params.id must be number (schema output), not string
Arcton().post('/users/:id', {
  params: idParams,
  handler: (_ctx: { params: { id: string } }) => {}
})

// No overload accepts (path, options, extraArg) — mixing the two call shapes.
// @ts-expect-error
Arcton().get('/x', { handler: () => {} }, () => {})

// ── all(): same RouteMethod<TProvided> shape as get/post/etc. ───────────────

// Wildcard params + TProvided both flow through exactly like get()/post().
withAuth.all('/api/auth/*path', ctx => {
  ctx.params.path satisfies string
  ctx.user.id satisfies string
})

// ── body: { schema, optional } — ctx.body may be undefined ─────────────────

// optional: true adds `| undefined`.
Arcton().post('/dismiss', {
  body: { schema: createUserBody, optional: true },
  middleware: [
    (ctx, next) => {
      ctx.body satisfies { name: string } | undefined
      // @ts-expect-error - ctx.body may be undefined
      ctx.body.name
      return next()
    }
  ],
  handler: ({ body }) => {
    body satisfies { name: string } | undefined
    // @ts-expect-error - body may be undefined
    body.name
    if (body) body.name satisfies string
  }
})

// { schema } and optional: false stay required, exactly like a bare schema.
Arcton().post('/a', {
  body: { schema: createUserBody },
  handler: ({ body }) => {
    body.name satisfies string
  }
})
Arcton().post('/b', {
  body: { schema: createUserBody, optional: false },
  handler: ({ body }) => {
    body.name satisfies string
  }
})

// An `optional` typed only as boolean can't be proven absent — stays optional.
declare const maybeOptional: boolean
Arcton().post('/c', {
  body: { schema: createUserBody, optional: maybeOptional },
  handler: ({ body }) => {
    // @ts-expect-error - body may be undefined
    body.name
  }
})

// The object form needs a schema.
Arcton().post('/d', {
  // @ts-expect-error - `schema` is missing
  body: { optional: true },
  handler: () => {}
})

// ── body: { content } — one schema per media type, plus ctx.contentType ────

const noteBody = fakeSchema((v: unknown) => String(v))

Arcton().post('/hook', {
  body: {
    content: { 'application/json': createUserBody, 'text/plain': noteBody }
  },
  middleware: [
    ({ body, contentType }, next) => {
      body satisfies { name: string } | string
      contentType satisfies 'application/json' | 'text/plain'
      return next()
    }
  ],
  handler: ({ body, contentType }) => {
    body satisfies { name: string } | string
    contentType satisfies 'application/json' | 'text/plain'
    // @ts-expect-error - body may be a string
    body.name
    // @ts-expect-error - only the declared media types are possible
    contentType satisfies 'application/xml'
  }
})

// optional adds `| undefined` to both.
Arcton().post('/hook-optional', {
  body: { content: { 'text/plain': noteBody }, optional: true },
  handler: ({ body, contentType }) => {
    body satisfies string | undefined
    // @ts-expect-error - body may be undefined
    body.length
    // @ts-expect-error - contentType may be undefined
    contentType.length
  }
})

// Only `content` exposes ctx.contentType — the other forms don't.
Arcton().post('/legacy', {
  body: createUserBody,
  handler: ctx => {
    // @ts-expect-error - a bare schema has no ctx.contentType
    ctx.contentType
  }
})
Arcton().post('/legacy-object', {
  body: { schema: createUserBody, optional: true },
  handler: ctx => {
    // @ts-expect-error - { schema } has no ctx.contentType
    ctx.contentType
  }
})

// `schema` and `content` are alternatives, never both.
Arcton().post('/both', {
  // @ts-expect-error - use either `schema` or `content`
  body: { schema: createUserBody, content: { 'text/plain': noteBody } },
  handler: () => {}
})

// contentType is reserved on Context, like body.
// @ts-expect-error - "contentType" collides with the reserved Context field
Arcton().provide(() => ({ contentType: 'oops' }))

// ── onError(): TProvided flows through, err is unknown ──────────────────────

withAuth.onError((err, ctx) => {
  err satisfies unknown
  ctx.user.id satisfies string
})

// A ValidationError narrows to its issues, still typed as Standard Schema's.
Arcton().onError(err => {
  if (err instanceof ValidationError) {
    err.issues satisfies ReadonlyArray<StandardSchemaV1.Issue>
    err.status satisfies number
    err satisfies HttpError
  }
})

withAuth
  .onError(() => {})
  .get('/after-on-error', ({ user }) => {
    user.id satisfies string
  })

// ── ArctonConfig / ArctonListenOptions ──────────────────────────────────────

// `port` moved to ArctonListenOptions — ArctonConfig no longer accepts it.
// @ts-expect-error - "port" is not a key of ArctonConfig anymore
Arcton({ port: 3000 })

// adapter/env now belong to listen(), alongside port/hostname.
Arcton().listen({ adapter: bunAdapter, env: 'development' })

// ── ws(): path must be static (adapters match the exact pathname) ──────────

declare const dynamicWsPath: string
Arcton().ws('/', { message: () => {} })
Arcton().ws('/chat', { message: () => {} })
Arcton().ws('/chat/', { message: () => {} })
Arcton().ws(dynamicWsPath, { message: () => {} })
// @ts-expect-error - dynamic segments never match
Arcton().ws('/chat/:room', { message: () => {} })
// @ts-expect-error - wildcard segments never match
Arcton().ws('/files/*path', { message: () => {} })
// @ts-expect-error - must start with "/"
Arcton().ws('chat', { message: () => {} })
// @ts-expect-error - empty segment
Arcton().ws('/a//b', { message: () => {} })

// ── ws(): ws.data is inferred from what upgrade() returns ──────────────────

Arcton().ws('/room', {
  upgrade: () => ({ user: { id: 'u1' } as User }),
  open: ws => {
    ws.data.user.id satisfies string
  },
  message: (ws, message) => {
    ws.data.user satisfies User
    message satisfies string | ArrayBuffer
  }
})

// A branch that rejects with a Response doesn't widen ws.data.
Arcton().ws('/room', {
  upgrade: async ({ request }) => {
    if (!request.headers.has('authorization')) {
      return new Response('no', { status: 401 })
    }
    return { token: 'x' }
  },
  message: ws => {
    ws.data.token satisfies string
  }
})

// Without upgrade(), ws.data is undefined.
Arcton().ws('/room', {
  message: ws => {
    ws.data satisfies undefined
  }
})

// The type parameter can be given explicitly.
Arcton().ws<{ room: string }>('/room', {
  message: ws => {
    ws.data.room satisfies string
  }
})

// detail.hide is a boolean.
Arcton().get('/internal', { detail: { hide: true }, handler: () => 'ok' })
// @ts-expect-error hide takes a boolean
Arcton().get('/internal', { detail: { hide: 'yes' }, handler: () => 'ok' })

// ── response: the handler has to return what is declared ────────────────────

const userResponse = fakeSchema((v: unknown) => v as { id: string })
const missing = fakeSchema((v: unknown) => v as { message: string })
const empty = fakeSchema((v: unknown) => v as undefined)

Arcton().get('/user', { response: userResponse, handler: () => ({ id: 'a' }) })
Arcton().get('/user', {
  response: userResponse,
  handler: async () => ({ id: 'a' })
})
// @ts-expect-error - id is a string
Arcton().get('/user', {
  response: userResponse,
  handler: () => ({ id: 1 })
})
// @ts-expect-error - id is a string
Arcton().get('/user', {
  response: userResponse,
  handler: async () => ({ id: 1 })
})
// @ts-expect-error - forgot to return
Arcton().get('/user', {
  response: userResponse,
  handler: () => {}
})

// Any of the declared statuses, and what no schema describes.
Arcton().get('/user/:id', {
  response: { 200: userResponse, 404: missing },
  handler: ({ params, response }) => {
    if (params.id === '0') {
      response.status = 404
      return { message: 'no such user' }
    }
    if (params.id === '1') return new Response('raw')
    return { id: params.id }
  }
})
// @ts-expect-error - neither of the two
Arcton().get('/user/:id', {
  response: { 200: userResponse, 404: missing },
  handler: () => ({ error: 'x' })
})
Arcton().delete('/user/:id', {
  response: { 200: userResponse, 204: empty },
  handler: ({ params, response }) => {
    if (params.id === '0') return { id: '0' }
    response.status = 204
  }
})

// A status with no body, alone: returning nothing is what it describes.
Arcton().delete('/user/:id', {
  response: { 204: empty },
  handler: ({ response }) => {
    response.status = 204
  }
})
// @ts-expect-error - 204 has no body
Arcton().delete('/user/:id', {
  response: { 204: empty },
  handler: () => ({ deleted: true })
})

// Only an error is declared: the usual response is still anything.
Arcton().get('/user/:id', {
  response: { 404: missing },
  handler: () => ({ anything: true })
})

// The other schemas are still inferred next to it, provided context included.
withAuth.post('/users/:id', {
  params: idParams,
  body: createUserBody,
  response: userResponse,
  handler: ({ params, body, user }) => {
    params.id satisfies number
    body.name satisfies string
    return { id: user.id }
  }
})

// ── params: the schema has to fit the path ─────────────────────────────────

const uidParams = fakeSchema((v: { uid: string }) => ({ uid: Number(v.uid) }))
const optionalParams = fakeSchema((v: { id: string; tab?: string }) => v)

Arcton().get('/users/:uid', {
  params: uidParams,
  handler: ({ params }) => {
    params.uid satisfies number
  }
})
Arcton().get('/users/:id', { params: optionalParams, handler: () => 'ok' })
Arcton().get('/users/:id', {
  // @ts-expect-error - the path has no ":uid" param
  params: uidParams,
  handler: () => 'ok'
})

declare const widePath: string
Arcton().get(widePath, { params: uidParams, handler: () => 'ok' })

// ── use(): without `next`, returning nothing continues ─────────────────────

withAuth.use(({ user, response }) => {
  response.headers.set('x-user', user.id)
})
withAuth.use('/admin', async ({ user }) => {
  if (user.id !== 'root') return new Response(null, { status: 403 })
})
