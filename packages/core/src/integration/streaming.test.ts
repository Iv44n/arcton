import { expect, test } from 'bun:test'
import type { Body } from '@arcton/contracts'
import { Arcton } from '../index.ts'
import { call, createTestAdapter } from '../test-support/adapter.ts'

function serve(register: (app: ReturnType<typeof Arcton>) => void) {
  const { adapter, fetch } = createTestAdapter()
  const app = Arcton()
  register(app)
  app.listen({ port: 0, adapter })
  return (path: string) => call(fetch, new Request(`http://localhost${path}`))
}

async function* chunks(...parts: unknown[]) {
  for (const part of parts) yield part as string
}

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
