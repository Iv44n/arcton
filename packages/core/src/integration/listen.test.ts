import { expect, test } from 'bun:test'
import { Arcton } from '../index.ts'
import { call, createTestAdapter } from '../test-support/adapter.ts'

// ── ws() capability check — deferred to listen() ────────────────────────

test('ws() no longer throws immediately on a websocket-incapable adapter — checked at listen() instead', () => {
  const app = Arcton()
  expect(() => app.ws('/chat', { message() {} })).not.toThrow()
})

test('listen() throws if there are ws routes and the adapter does not support websocket', () => {
  const app = Arcton()
  app.ws('/chat', { message() {} })
  expect(() =>
    app.listen({
      port: 0,
      adapter: createTestAdapter({ websocket: false }).adapter
    })
  ).toThrow(/does not support WebSocket/)
})

test('listen() does not throw for a websocket-incapable adapter when there are no ws routes at all', () => {
  const app = Arcton()
  app.get('/', () => ({ ok: true }))
  expect(() =>
    app.listen({
      port: 0,
      adapter: createTestAdapter({ websocket: false }).adapter
    })
  ).not.toThrow()
})

test("listen() catches a ws route that reached this app only through a mounted module, checked against this app's own adapter", () => {
  const chat = Arcton({ prefix: '/chat' })
  chat.ws('/room', { message() {} })

  const app = Arcton({ prefix: '/api' })
  app.use(chat)

  expect(() =>
    app.listen({
      port: 0,
      adapter: createTestAdapter({ websocket: false }).adapter
    })
  ).toThrow(/does not support WebSocket/)
})

// Signal-listener lifecycle itself is covered in shutdown.test.ts.

test('gracefulShutdown: false is accepted and the server still listens/stops normally', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/health', () => ({ status: 'ok' }))
  const server = app.listen({ port: 0, adapter, gracefulShutdown: false })

  const res = await call(handler, new Request('http://localhost/health'))
  expect(await res.json()).toEqual({ status: 'ok' })

  expect(() => server.stop()).not.toThrow()
})

test('shutdownTimeout rejects non-positive or non-finite values', () => {
  const { adapter } = createTestAdapter()

  for (const shutdownTimeout of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() =>
      Arcton().listen({ port: 0, adapter, shutdownTimeout })
    ).toThrow(/shutdownTimeout must be a positive, finite number/)
  }
})

test('shutdownTimeout accepts a positive finite value', () => {
  const { adapter } = createTestAdapter()

  expect(() =>
    Arcton().listen({ port: 0, adapter, shutdownTimeout: 5000 })
  ).not.toThrow()
})

test('idleTimeout rejects a value that looks like seconds, or no number at all', () => {
  const { adapter } = createTestAdapter()

  for (const idleTimeout of [30, 999, -1, Number.NaN, Infinity]) {
    expect(() => Arcton().listen({ port: 0, adapter, idleTimeout })).toThrow(
      /idleTimeout is in milliseconds/
    )
  }
})

test('idleTimeout reaches the adapter, and is left out by default', () => {
  const seen: unknown[] = []
  const { adapter } = createTestAdapter()
  const recording = {
    ...adapter,
    serve(options: Parameters<typeof adapter.serve>[0]) {
      seen.push(options.idleTimeout)
      return adapter.serve(options)
    }
  }
  for (const idleTimeout of [undefined, 0, 60_000]) {
    Arcton().listen({
      port: 0,
      adapter: recording,
      idleTimeout,
      gracefulShutdown: false
    })
  }
  expect(seen).toEqual([undefined, 0, 60_000])
})
