import { expect, test } from 'bun:test'
import type {
  Body,
  RuntimeAdapter,
  RuntimeHandler,
  RuntimeRequestContext
} from '@arcton/contracts'
import { Arcton } from '../index'
import { createResponseContext, mapResponse } from './serialize'

const noopContext: RuntimeRequestContext = { upgrade: () => false }

function serve(register: (app: ReturnType<typeof Arcton>) => void) {
  let captured: RuntimeHandler | undefined
  const adapter: RuntimeAdapter = {
    name: 'test',
    version: '0.0.0',
    capabilities: { websocket: true },
    serve(options) {
      captured = options.fetch
      return {
        port: options.port,
        url: new URL(`http://localhost:${options.port}`),
        stop() {}
      }
    }
  }
  const app = Arcton()
  register(app)
  app.listen({ port: 0, adapter })
  return async (path: string) => {
    const res = await captured!(
      new Request(`http://localhost${path}`),
      noopContext
    )
    return res as Response
  }
}

async function* chunks(...parts: unknown[]) {
  for (const part of parts) yield part as string
}

// ── lazy headers ─────────────────────────────────────────────────────────

test('createResponseContext: headers are created on first read, once', () => {
  const ctx = createResponseContext()
  const first = ctx.headers
  expect(first).toBeInstanceOf(Headers)
  expect(ctx.headers).toBe(first)
})

test('createResponseContext: headers can be replaced', () => {
  const ctx = createResponseContext()
  const replacement = new Headers({ 'X-A': '1' })
  ctx.headers = replacement
  expect(ctx.headers).toBe(replacement)
  expect(mapResponse('x', ctx).headers.get('X-A')).toBe('1')
})

test('createResponseContext: no Headers exists until read, and mapResponse does not create one', () => {
  const ctx = createResponseContext()
  const res = mapResponse({ a: 1 }, ctx)
  expect(res.headers.get('Content-Type')).toBe(
    'application/json; charset=UTF-8'
  )
  const symbols = Object.getOwnPropertySymbols(ctx)
  expect(symbols).toHaveLength(1)
  expect(Reflect.get(ctx, symbols[0]!)).toBeNull()
})

test('mapResponse: headers the handler set are kept when the getter was used', () => {
  const ctx = createResponseContext()
  ctx.headers.set('X-Custom', 'yes')
  const res = mapResponse('hi', ctx)
  expect(res.headers.get('X-Custom')).toBe('yes')
  expect(res.headers.get('Content-Type')).toBe('text/plain; charset=UTF-8')
})

test('mapResponse: works with a user-assigned plain ResponseContext', () => {
  const res = mapResponse(
    { a: 1 },
    { status: 201, headers: new Headers({ 'X-A': '1' }) }
  )
  expect(res.status).toBe(201)
  expect(res.headers.get('X-A')).toBe('1')
  expect(res.headers.get('Content-Type')).toBe(
    'application/json; charset=UTF-8'
  )
})

test('mapResponse: mutating one response headers does not leak into the next', () => {
  const first = mapResponse('a', createResponseContext())
  first.headers.set('Content-Type', 'x/y')
  first.headers.set('X-Leak', '1')
  const second = mapResponse('b', createResponseContext())
  expect(second.headers.get('Content-Type')).toBe('text/plain; charset=UTF-8')
  expect(second.headers.get('X-Leak')).toBeNull()
})

test('mapResponse: no-body statuses carry no inferred Content-Type on the fast path', () => {
  for (const status of [204, 205, 304]) {
    const ctx = createResponseContext()
    ctx.status = status
    const res = mapResponse('ignored', ctx)
    expect(res.status).toBe(status)
    expect(res.headers.get('Content-Type')).toBeNull()
    expect(res.body).toBeNull()
  }
})

// ── Map / Set / Weak* ────────────────────────────────────────────────────

test('mapResponse: Map, Set, WeakMap and WeakSet throw instead of answering {}', () => {
  expect(() => mapResponse(new Map(), createResponseContext())).toThrow(
    /Object\.fromEntries/
  )
  expect(() => mapResponse(new Set(), createResponseContext())).toThrow(
    /\[\.\.\.set\]/
  )
  expect(() => mapResponse(new WeakMap(), createResponseContext())).toThrow(
    /WeakMap/
  )
  expect(() => mapResponse(new WeakSet(), createResponseContext())).toThrow(
    /WeakSet/
  )
})

test('mapResponse: arrays, plain objects and Dates still serialize as JSON', async () => {
  expect(await mapResponse([1, 2], createResponseContext()).json()).toEqual([
    1, 2
  ])
  expect(await mapResponse({ a: 1 }, createResponseContext()).json()).toEqual({
    a: 1
  })
  const date = new Date(0)
  expect(await mapResponse(date, createResponseContext()).json()).toBe(
    date.toISOString()
  )
})

// ── streamed iterables ───────────────────────────────────────────────────

test('mapResponse: an async generator is streamed with an octet-stream type', async () => {
  const res = mapResponse(chunks('a', 'b', 'c'), createResponseContext())
  expect(res.headers.get('Content-Type')).toBe('application/octet-stream')
  expect(await res.text()).toBe('abc')
})

test('mapResponse: a sync generator is streamed', async () => {
  function* gen() {
    yield 'x'
    yield 'y'
  }
  const res = mapResponse(gen(), createResponseContext())
  expect(await res.text()).toBe('xy')
})

test('mapResponse: mixed chunk types are normalized to bytes', async () => {
  const bytes = new Uint8Array([65, 66])
  const view = new DataView(new Uint8Array([67, 68, 69]).buffer, 1, 1)
  const buffer = new Uint8Array([70]).buffer
  const res = mapResponse(
    chunks('é', bytes, view, buffer),
    createResponseContext()
  )
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(
    new Uint8Array([0xc3, 0xa9, 65, 66, 68, 70])
  )
})

test('mapResponse: an invalid chunk errors the stream with a TypeError and cleans up', async () => {
  let cleaned = false
  async function* gen() {
    try {
      yield 'ok'
      yield 42 as unknown as string
      yield 'never'
    } finally {
      cleaned = true
    }
  }
  const res = mapResponse(gen(), createResponseContext())
  const reader = res.body!.getReader()
  expect((await reader.read()).value).toEqual(new TextEncoder().encode('ok'))
  await expect(reader.read()).rejects.toThrow(/"number"/)
  expect(cleaned).toBe(true)
})

test('mapResponse: cancelling the body runs the generator finally', async () => {
  let cleaned = false
  async function* gen() {
    try {
      while (true) yield 'tick'
    } finally {
      cleaned = true
    }
  }
  const res = mapResponse(gen(), createResponseContext())
  const reader = res.body!.getReader()
  await reader.read()
  await reader.cancel()
  expect(cleaned).toBe(true)
})

test('mapResponse: pulls one chunk at a time (backpressure)', async () => {
  let produced = 0
  async function* gen() {
    while (true) {
      produced++
      yield 'x'
    }
  }
  const res = mapResponse(gen(), createResponseContext())
  const reader = res.body!.getReader()
  await reader.read()
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(produced).toBeLessThan(5)
  await reader.cancel()
})

test('mapResponse: a handler-set Content-Type wins for a streamed iterable', async () => {
  const ctx = createResponseContext()
  ctx.headers.set('Content-Type', 'text/event-stream')
  const res = mapResponse(chunks('data: 1\n\n'), ctx)
  expect(res.headers.get('Content-Type')).toBe('text/event-stream')
  expect(await res.text()).toBe('data: 1\n\n')
})

test('mapResponse: a no-body status never starts the iterator', () => {
  let started = false
  async function* gen() {
    started = true
    yield 'x'
  }
  const ctx = createResponseContext()
  ctx.status = 204
  const res = mapResponse(gen(), ctx)
  expect(res.body).toBeNull()
  expect(started).toBe(false)
})

// ── end to end ───────────────────────────────────────────────────────────

test('Arcton: an async generator handler streams its chunks', async () => {
  const request = serve(app => {
    app.get('/s', () => chunks('a', 'b') as Body)
  })
  const res = await request('/s')
  expect(res.status).toBe(200)
  expect(await res.text()).toBe('ab')
})

test('Arcton: a sync generator handler streams, with a handler-set type', async () => {
  const request = serve(app => {
    app.get('/s', ctx => {
      ctx.response.headers.set('Content-Type', 'text/event-stream')
      return (function* () {
        yield 'data: 1\n\n'
        yield 'data: 2\n\n'
      })()
    })
  })
  const res = await request('/s')
  expect(res.headers.get('Content-Type')).toBe('text/event-stream')
  expect(await res.text()).toBe('data: 1\n\ndata: 2\n\n')
})

test('Arcton: returning a Map is an error, not an empty object', async () => {
  const request = serve(app => {
    app.get('/m', () => new Map([['a', 1]]))
  })
  await expect(request('/m')).rejects.toThrow(/Object\.fromEntries/)
})
