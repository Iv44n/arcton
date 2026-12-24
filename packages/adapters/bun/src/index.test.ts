import { expect, spyOn, test } from 'bun:test'
import { bunAdapter } from './index.ts'

test('bunAdapter serves the fetch handler and exposes url/port', async () => {
  const server = bunAdapter.serve({
    port: 0,
    fetch: () => new Response('ok')
  })

  const res = await fetch(server.url)
  expect(await res.text()).toBe('ok')
  expect(server.port).toBeGreaterThan(0)

  server.stop()
})

test('bunAdapter has no HTTP routing of its own — every request goes straight to fetch', async () => {
  const server = bunAdapter.serve({
    port: 0,
    fetch: request => new Response(`handled ${new URL(request.url).pathname}`)
  })

  const res = await fetch(new URL('/anything', server.url))
  expect(await res.text()).toBe('handled /anything')

  server.stop()
})

test('bunAdapter (adapter-specific) turns an uncaught fetch error into a 500', async () => {
  const server = bunAdapter.serve({
    port: 0,
    fetch: () => {
      throw new Error('boom')
    }
  })

  const res = await fetch(server.url)
  expect(res.status).toBe(500)

  server.stop()
})

test('bunAdapter auto-upgrades a registered websocket route and exchanges messages', async () => {
  const server = bunAdapter.serve({
    port: 0,
    fetch: () => new Response('not found', { status: 404 }),
    websocket: [
      {
        path: '/chat',
        handler: {
          message: (ws, message) => {
            ws.send(`echo:${message}`)
          }
        }
      }
    ]
  })

  const wsUrl = new URL('/chat', server.url)
  wsUrl.protocol = 'ws:'

  const ws = new WebSocket(wsUrl)
  await new Promise<void>(resolve =>
    ws.addEventListener('open', () => resolve())
  )

  const reply = new Promise<string>(resolve => {
    ws.addEventListener('message', event => resolve(event.data as string))
  })
  ws.send('hello')

  expect(await reply).toBe('echo:hello')

  ws.close()
  server.stop()
})

test('bunAdapter gives idleTimeout to Bun in seconds, and leaves its default alone', async () => {
  const serve = spyOn(Bun, 'serve')
  try {
    for (const idleTimeout of [undefined, 0, 1000, 1500, 255_000]) {
      await bunAdapter
        .serve({ port: 0, idleTimeout, fetch: () => new Response('ok') })
        .stop()
    }
    expect(serve.mock.calls.map(([options]) => options.idleTimeout)).toEqual([
      undefined,
      0,
      1,
      2,
      255
    ])
  } finally {
    serve.mockRestore()
  }
})

test('bunAdapter rejects an idleTimeout Bun has no room for', () => {
  expect(() =>
    bunAdapter.serve({
      port: 0,
      idleTimeout: 300_000,
      fetch: () => new Response('ok')
    })
  ).toThrow(/can't wait longer than 255000 ms/)
})
