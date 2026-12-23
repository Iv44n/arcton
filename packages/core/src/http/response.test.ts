import { expect, test } from 'bun:test'
import { createResponseContext, mapResponse } from './response.ts'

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
