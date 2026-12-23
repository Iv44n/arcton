import { expect, test } from 'bun:test'
import type { Body } from '@arcton/contracts'
import { Arcton } from '../index.ts'
import { call, createTestAdapter } from '../test-support/adapter.ts'

test('mapResponse: null/undefined/void → empty body, status 200', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/undefined', () => undefined)
  app.get('/null', () => null as unknown as Body)
  app.get('/void', () => {})
  app.listen({ port: 0, adapter })

  for (const path of ['/undefined', '/null', '/void']) {
    const res = await call(handler, new Request(`http://localhost${path}`))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('')
  }
})

test('mapResponse: Response result is returned as-is, ctx.response fully ignored', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', ctx => {
    ctx.response.status = 500
    ctx.response.headers.set('X-Should-Not-Appear', 'yes')
    return new Response('escape hatch', {
      status: 201,
      headers: { 'X-Custom': 'ok' }
    })
  })
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/'))
  expect(res.status).toBe(201)
  expect(res.headers.get('X-Custom')).toBe('ok')
  expect(res.headers.get('X-Should-Not-Appear')).toBeNull()
  expect(await res.text()).toBe('escape hatch')
})

test('mapResponse: string without explicit Content-Type → text/plain; charset=UTF-8', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', () => 'hello')
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/'))
  expect(res.headers.get('Content-Type')).toBe('text/plain; charset=UTF-8')
  expect(await res.text()).toBe('hello')
})

test('mapResponse: string with explicit Content-Type is respected', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', ctx => {
    ctx.response.headers.set('Content-Type', 'text/csv')
    return 'a,b,c'
  })
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/'))
  expect(res.headers.get('Content-Type')).toBe('text/csv')
  expect(await res.text()).toBe('a,b,c')
})

test('mapResponse: Blob with .type set → uses blob.type', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', () => new Blob(['hi'], { type: 'image/png' }))
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/'))
  expect(res.headers.get('Content-Type')).toBe('image/png')
})

test('mapResponse: Blob without .type (and no explicit Content-Type) → application/octet-stream', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', () => new Blob(['hi']))
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/'))
  expect(res.headers.get('Content-Type')).toBe('application/octet-stream')
})

test('mapResponse: FormData → multipart/form-data; boundary=..., ignores explicit Content-Type', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', ctx => {
    ctx.response.headers.set('Content-Type', 'application/json')
    const form = new FormData()
    form.set('a', 'b')
    return form
  })
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/'))
  expect(res.headers.get('Content-Type')).toMatch(
    /^multipart\/form-data; boundary=/
  )

  const body = await res.formData()
  expect(body.get('a')).toBe('b')
})

test('mapResponse: URLSearchParams → application/x-www-form-urlencoded;charset=UTF-8', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', () => new URLSearchParams({ a: 'b' }))
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/'))
  expect(res.headers.get('Content-Type')).toBe(
    'application/x-www-form-urlencoded;charset=UTF-8'
  )
  expect(await res.text()).toBe('a=b')
})

test('mapResponse: Uint8Array → application/octet-stream', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', () => new Uint8Array([1, 2, 3]))
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/'))
  expect(res.headers.get('Content-Type')).toBe('application/octet-stream')
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(
    new Uint8Array([1, 2, 3])
  )
})

test('mapResponse: Int32Array (any ArrayBufferView, not just Uint8Array) → application/octet-stream', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', () => new Int32Array([1, 2, 3]))
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/'))
  expect(res.headers.get('Content-Type')).toBe('application/octet-stream')
})

test('mapResponse: object/array → application/json; charset=UTF-8', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/object', () => ({ ok: true }))
  app.get('/array', () => [1, 2, 3])
  app.listen({ port: 0, adapter })

  const objectRes = await call(handler, new Request('http://localhost/object'))
  expect(objectRes.headers.get('Content-Type')).toBe(
    'application/json; charset=UTF-8'
  )
  expect(await objectRes.json()).toEqual({ ok: true })

  const arrayRes = await call(handler, new Request('http://localhost/array'))
  expect(arrayRes.headers.get('Content-Type')).toBe(
    'application/json; charset=UTF-8'
  )
  expect(await arrayRes.json()).toEqual([1, 2, 3])
})

test('mapResponse: a Map/Set throws instead of silently serializing to {}', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/map', () => new Map([['a', 1]]))
  app.get('/set', () => new Set([1]))
  app.listen({ port: 0, adapter })

  await expect(
    call(handler, new Request('http://localhost/map'))
  ).rejects.toThrow(/Object\.fromEntries/)
  await expect(
    call(handler, new Request('http://localhost/set'))
  ).rejects.toThrow(/\[\.\.\.set\]/)
})

test('mapResponse: an unserializable runtime value (e.g. number, no static types) throws', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', () => 42 as unknown as Body)
  app.listen({ port: 0, adapter })

  await expect(call(handler, new Request('http://localhost/'))).rejects.toThrow(
    /number/
  )
})

test('mapResponse: ctx.response.status outside [200, 599] throws a descriptive error', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', ctx => {
    ctx.response.status = 700
    return { ok: true }
  })
  app.listen({ port: 0, adapter })

  await expect(call(handler, new Request('http://localhost/'))).rejects.toThrow(
    /700/
  )
})

test("mapResponse: a non-integer status (e.g. NaN) throws Arcton's own descriptive error", async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', ctx => {
    ctx.response.status = Number.NaN
    return { ok: true }
  })
  app.listen({ port: 0, adapter })

  await expect(call(handler, new Request('http://localhost/'))).rejects.toThrow(
    /Invalid response status NaN/
  )
})

test('mapResponse: ctx.response.headers merge on top of the inferred headers', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', ctx => {
    ctx.response.headers.set('X-Trace', '123')
    return { ok: true }
  })
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/'))
  expect(res.headers.get('Content-Type')).toBe(
    'application/json; charset=UTF-8'
  )
  expect(res.headers.get('X-Trace')).toBe('123')
})

test('mapResponse: status 204 forces a null body — inferred Content-Type dropped, explicit headers pass through', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', ctx => {
    ctx.response.status = 204
    ctx.response.headers.set('X-Explicit', 'yes')
    return { ok: true }
  })
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/'))
  expect(res.status).toBe(204)
  expect(await res.text()).toBe('')
  expect(res.headers.get('Content-Type')).toBeNull()
  expect(res.headers.get('X-Explicit')).toBe('yes')
})

test('mapResponse: status 204 forces a null body — explicit Content-Type survives, unlike the inferred one above', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', ctx => {
    ctx.response.status = 204
    ctx.response.headers.set('Content-Type', 'text/plain; charset=UTF-8')
    return { ok: true }
  })
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/'))
  expect(res.status).toBe(204)
  expect(await res.text()).toBe('')
  expect(res.headers.get('Content-Type')).toBe('text/plain; charset=UTF-8')
})
