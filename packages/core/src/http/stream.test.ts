import { expect, test } from 'bun:test'
import { createResponseContext, mapResponse } from './response.ts'

async function* chunks(...parts: unknown[]) {
  for (const part of parts) yield part as string
}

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
