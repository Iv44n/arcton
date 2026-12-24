import { afterEach, expect, spyOn, test } from 'bun:test'
import type { StandardSchemaV1 } from '@arcton/contracts'
import { Arcton, type ArctonApp, Http, HttpError } from '@arcton/core'
import { cors } from './cors.ts'

const ORIGIN = 'https://app.example'
let stop: (() => Promise<void>) | undefined

afterEach(async () => {
  await stop?.()
  stop = undefined
})

async function get(
  app: ArctonApp,
  path = '/',
  init: RequestInit = {}
): Promise<Response> {
  const server = app.listen({ port: 0, gracefulShutdown: false })
  stop = async () => server.stop(true)
  return fetch(new URL(path, server.url), {
    redirect: 'manual',
    ...init,
    headers: { origin: ORIGIN, ...(init.headers as Record<string, string>) }
  })
}

function failing(options?: Parameters<typeof cors>[0]) {
  const app = Arcton()
  app.use(cors(options))
  app.get('/', () => {
    throw Http.NotFound('no such order')
  })
  return app
}

test('a value returned by onError() carries the CORS headers', async () => {
  const app = failing({
    origin: ORIGIN,
    credentials: true,
    exposedHeaders: ['x-id']
  })
  app.onError((err, ctx) => {
    ctx.response.status = (err as HttpError).status
    return { message: (err as HttpError).message }
  })

  const res = await get(app)
  expect(res.status).toBe(404)
  expect(await res.json()).toEqual({ message: 'no such order' })
  expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN)
  expect(res.headers.get('access-control-allow-credentials')).toBe('true')
  expect(res.headers.get('access-control-expose-headers')).toBe('x-id')
  expect(res.headers.get('vary')).toBe('Origin')
})

test('a Response returned by onError() carries them too, and keeps its own', async () => {
  const app = failing()
  app.onError(() => Response.json({}, { status: 409, headers: { 'x-a': '1' } }))

  const res = await get(app)
  expect(res.status).toBe(409)
  expect(res.headers.get('x-a')).toBe('1')
  expect(res.headers.get('access-control-allow-origin')).toBe('*')
})

test('a Response with immutable headers is not a problem', async () => {
  const app = failing()
  app.onError(() => Response.redirect('https://app.example/login'))

  const res = await get(app)
  expect(res.status).toBe(302)
  expect(res.headers.get('location')).toBe('https://app.example/login')
  expect(res.headers.get('access-control-allow-origin')).toBe('*')
})

test('an error nobody handles is logged and answers 500 with the CORS headers', async () => {
  const logged = spyOn(console, 'error').mockImplementation(() => {})
  try {
    const res = await get(failing())
    expect(res.status).toBe(500)
    expect(await res.text()).toBe('Internal Server Error')
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(logged).toHaveBeenCalledTimes(1)
    expect(logged.mock.calls[0]![0]).toBeInstanceOf(HttpError)
  } finally {
    logged.mockRestore()
  }
})

test('an onError() that throws also ends in a 500 with the CORS headers', async () => {
  const logged = spyOn(console, 'error').mockImplementation(() => {})
  try {
    const app = failing()
    app.onError(() => {
      throw new Error('handler broke')
    })
    const res = await get(app)
    expect(res.status).toBe(500)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(logged).toHaveBeenCalledTimes(1)
  } finally {
    logged.mockRestore()
  }
})

test('an error thrown after next() keeps the CORS headers, once', async () => {
  const app = Arcton()
  app.use(async (_ctx, next) => {
    await next()
    throw Http.Forbidden()
  })
  app.use(cors({ origin: [ORIGIN] }))
  app.get('/', () => 'ok')
  app.onError(err => Response.json({}, { status: (err as HttpError).status }))

  const res = await get(app)
  expect(res.status).toBe(403)
  expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN)
  expect(res.headers.get('vary')).toBe('Origin')
})

test('a rejected body keeps its own status with the CORS headers', async () => {
  const schema: StandardSchemaV1 = {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: () => ({ issues: [{ message: 'no' }] })
    }
  }
  const app = Arcton()
  app.use(cors())
  app.post('/', { body: schema, handler: () => 'ok' })

  const res = await get(app, '/', {
    method: 'POST',
    body: 'a,b',
    headers: { 'content-type': 'text/csv' }
  })
  expect(res.status).toBe(415)
  expect(res.headers.get('access-control-allow-origin')).toBe('*')
})

test('a disallowed origin gets no CORS headers on an error either', async () => {
  const app = failing({ origin: 'https://other.example' })
  app.onError(() => ({ message: 'nope' }))

  const res = await get(app)
  expect(res.status).toBe(500)
  expect(res.headers.has('access-control-allow-origin')).toBe(false)
})
