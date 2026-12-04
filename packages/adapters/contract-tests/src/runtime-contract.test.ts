// Runs the same assertions against every RuntimeAdapter, so a behavioral
// divergence between adapters (like the double-stop() crash this repo once
// had, Node-only) gets caught by CI instead of by someone reading two
// separate test files and noticing they don't quite match.
//
// A genuine, intentional difference between adapters is still asserted
// explicitly (see "KNOWN ADAPTER DIFFERENCE" below) — the point isn't to
// force identical behavior everywhere, it's to make every divergence a
// conscious, visible decision instead of an accident.

import { connect } from 'node:net'
import { expect, test } from 'bun:test'
import { bunAdapter } from '@arcton/adapter-bun'
import { nodeAdapter } from '@arcton/adapter-node'
import type { RuntimeAdapter, RuntimeWebSocket } from '@arcton/contracts'

const adapters: { name: string; adapter: RuntimeAdapter }[] = [
  { name: 'bun', adapter: bunAdapter },
  { name: 'node', adapter: nodeAdapter }
]

const upgradeHeaders = {
  connection: 'Upgrade',
  upgrade: 'websocket',
  'sec-websocket-version': '13',
  'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ=='
}

for (const { name, adapter } of adapters) {
  test(`${name}: serves the fetch handler, exposes a populated url/port`, async () => {
    const server = adapter.serve({
      port: 0,
      fetch: request => new Response(`hello ${new URL(request.url).pathname}`)
    })

    expect(server.port).toBeGreaterThan(0)
    expect(server.url).toBeInstanceOf(URL)

    const res = await fetch(new URL('/x', server.url))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('hello /x')

    await server.stop()
  })

  test(`${name}: a request with no body reaches fetch with body === null, one with a body does not`, async () => {
    const server = adapter.serve({
      port: 0,
      fetch: async request =>
        Response.json({
          absent: request.body === null,
          text: request.body === null ? null : await request.text()
        })
    })

    const read = async (init: RequestInit) =>
      (await fetch(server.url, { method: 'POST', ...init })).json()

    expect(await read({})).toEqual({ absent: true, text: null })
    expect(await read({ body: '' })).toEqual({ absent: true, text: null })
    expect(await read({ body: '{}' })).toEqual({ absent: false, text: '{}' })
    expect(
      await read({
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('chunked'))
            controller.close()
          }
        }),
        duplex: 'half'
      } as RequestInit)
    ).toEqual({ absent: false, text: 'chunked' })

    await server.stop()
  })

  test(`${name}: a streamed Uint8Array body emitted over time arrives complete and in order`, async () => {
    const encoder = new TextEncoder()
    const parts = ['one,', 'two,', 'three,', 'four']
    const server = adapter.serve({
      port: 0,
      fetch: () =>
        new Response(
          new ReadableStream<Uint8Array>({
            async start(controller) {
              for (const part of parts) {
                controller.enqueue(encoder.encode(part))
                await new Promise(resolve => setTimeout(resolve, 5))
              }
              controller.close()
            }
          })
        )
    })

    const res = await fetch(server.url)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(parts.join(''))

    await server.stop()
  })

  test(`${name}: an uncaught exception from fetch becomes a 500, not a crash`, async () => {
    const server = adapter.serve({
      port: 0,
      fetch: () => {
        throw new Error('contract-test boom')
      }
    })

    const res = await fetch(server.url)
    expect(res.status).toBe(500)

    await server.stop()
  })

  test(`${name}: a client aborting mid-stream is not logged as an error, the source is cancelled and the server keeps serving`, async () => {
    const logged: unknown[] = []
    const original = console.error
    console.error = (...args: unknown[]) => void logged.push(args)

    let cancelled!: () => void
    const cancelledPromise = new Promise<void>(resolve => (cancelled = resolve))
    const server = adapter.serve({
      port: 0,
      fetch: request => {
        if (new URL(request.url).pathname === '/alive')
          return new Response('alive')
        let timer: ReturnType<typeof setInterval>
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              timer = setInterval(
                () => controller.enqueue(new TextEncoder().encode('tick\n')),
                10
              )
            },
            cancel() {
              clearInterval(timer)
              cancelled()
            }
          })
        )
      }
    })

    try {
      const controller = new AbortController()
      const res = await fetch(new URL('/sse', server.url), {
        signal: controller.signal
      })
      const reader = res.body!.getReader()
      expect((await reader.read()).done).toBe(false)
      controller.abort()
      await reader.read().catch(() => {})

      await cancelledPromise
      // Give a (wrongly) rejected handler time to log.
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(logged).toEqual([])
      expect(await (await fetch(new URL('/alive', server.url))).text()).toBe(
        'alive'
      )
    } finally {
      console.error = original
      await server.stop(true)
    }
  })

  test(`${name}: a source that errors mid-stream aborts the body — the client does not get a clean complete body`, async () => {
    const server = adapter.serve({
      port: 0,
      fetch: request => {
        if (new URL(request.url).pathname === '/alive')
          return new Response('alive')
        let sent = false
        return new Response(
          new ReadableStream<Uint8Array>({
            async pull(controller) {
              if (!sent) {
                sent = true
                controller.enqueue(new TextEncoder().encode('first'))
                return
              }
              await new Promise(resolve => setTimeout(resolve, 20))
              throw new Error('source boom')
            }
          })
        )
      }
    })

    try {
      const res = await fetch(new URL('/broken', server.url))
      expect(res.status).toBe(200)
      // The headers are already out, so the failure can only show as an
      // aborted body: the read rejects instead of ending with done: true.
      await expect(res.text()).rejects.toThrow()

      expect(await (await fetch(new URL('/alive', server.url))).text()).toBe(
        'alive'
      )
    } finally {
      await server.stop(true)
    }
  })

  test(`${name}: stop() is idempotent — sequential double-stop resolves both times`, async () => {
    const server = adapter.serve({ port: 0, fetch: () => new Response('ok') })

    await server.stop()
    await expect(server.stop()).resolves.toBeUndefined()
  })

  test(`${name}: stop() is idempotent — concurrent double-stop resolves both times`, async () => {
    const server = adapter.serve({ port: 0, fetch: () => new Response('ok') })

    await expect(Promise.all([server.stop(), server.stop()])).resolves.toEqual([
      undefined,
      undefined
    ])
  })

  test(`${name}: a registered ws route auto-upgrades and exchanges messages`, async () => {
    const server = adapter.serve({
      port: 0,
      fetch: () => new Response('not found', { status: 404 }),
      websocket: [
        {
          path: '/chat',
          handler: {
            message: (ws, message) => ws.send(`echo:${message}`)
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
    ws.send('hi')
    expect(await reply).toBe('echo:hi')

    ws.close()
    await server.stop()
  })

  test(`${name}: a ws message over 16 MiB closes the socket without reaching message()`, async () => {
    let received = 0
    const server = adapter.serve({
      port: 0,
      fetch: () => new Response('not found', { status: 404 }),
      websocket: [
        {
          path: '/chat',
          handler: {
            message: () => {
              received++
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

    const closed = new Promise<number>(resolve =>
      ws.addEventListener('close', event => resolve(event.code))
    )
    ws.send(new Uint8Array(16 * 1024 * 1024 + 1))
    await closed
    expect(received).toBe(0)

    await server.stop()
  })

  test(`${name}: a ws handler that throws or rejects is logged and the server keeps serving`, async () => {
    const logged: unknown[] = []
    const original = console.error
    console.error = (error: unknown) => void logged.push(error)

    const server = adapter.serve({
      port: 0,
      fetch: () => new Response('alive'),
      websocket: [
        {
          path: '/chat',
          handler: {
            open: async () => {
              throw new Error('open failed')
            },
            message: (ws, message) => {
              if (message === 'sync') throw new Error('sync failed')
              if (message === 'async')
                return Promise.reject(new Error('async failed'))
              ws.send(`echo:${message}`)
            }
          }
        }
      ]
    })

    try {
      const wsUrl = new URL('/chat', server.url)
      wsUrl.protocol = 'ws:'
      const ws = new WebSocket(wsUrl)
      await new Promise<void>(resolve =>
        ws.addEventListener('open', () => resolve())
      )

      const reply = new Promise<string>(resolve => {
        ws.addEventListener('message', event => resolve(event.data as string))
      })
      ws.send('sync')
      ws.send('async')
      ws.send('ping')
      expect(await reply).toBe('echo:ping')

      ws.close()
      expect(await (await fetch(server.url)).text()).toBe('alive')
      expect(logged.map(error => (error as Error).message).sort()).toEqual([
        'async failed',
        'open failed',
        'sync failed'
      ])
    } finally {
      console.error = original
      await server.stop(true)
    }
  })

  test(`${name}: a malformed ws frame closes that connection and the server keeps serving`, async () => {
    const server = adapter.serve({
      port: 0,
      fetch: () => new Response('alive'),
      websocket: [{ path: '/chat', handler: { message: () => {} } }]
    })

    const closed = await new Promise<boolean>(resolve => {
      const socket = connect(server.port, '127.0.0.1', () => {
        socket.write(
          'GET /chat HTTP/1.1\r\nHost: localhost\r\n' +
            Object.entries(upgradeHeaders)
              .map(([key, value]) => `${key}: ${value}\r\n`)
              .join('') +
            '\r\n'
        )
      })
      socket.once('data', () => {
        const mask = [1, 2, 3, 4]
        const invalidUtf8 = [0xff, 0xfe].map((byte, i) => byte ^ mask[i % 4]!)
        socket.write(Uint8Array.from([0x81, 0x82, ...mask, ...invalidUtf8]))
      })
      socket.on('error', () => {})
      socket.on('close', () => resolve(true))
    })

    expect(closed).toBe(true)
    expect(await (await fetch(server.url)).text()).toBe('alive')

    await server.stop(true)
  })

  test(`${name}: every callback of a connection receives the same ws object`, async () => {
    const seen: RuntimeWebSocket[] = []
    const closed = Promise.withResolvers<void>()

    const server = adapter.serve({
      port: 0,
      fetch: () => new Response('not found', { status: 404 }),
      websocket: [
        {
          path: '/chat',
          handler: {
            open: ws => {
              seen.push(ws)
            },
            message: ws => {
              seen.push(ws)
              ws.send('ok')
            },
            close: ws => {
              seen.push(ws)
              closed.resolve()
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
    const reply = new Promise<void>(resolve => {
      ws.addEventListener('message', () => resolve())
    })
    ws.send('first')
    await reply
    ws.close()
    await closed.promise

    expect(seen).toHaveLength(3)
    expect(new Set(seen).size).toBe(1)

    await server.stop()
  })

  test(`${name}: RuntimeWebSocket.data is undefined for a statically-registered ws route`, async () => {
    let observedData: unknown = 'not-observed'

    const server = adapter.serve({
      port: 0,
      fetch: () => new Response('not found', { status: 404 }),
      websocket: [
        {
          path: '/chat',
          handler: {
            open: ws => {
              observedData = ws.data
            },
            message: () => {}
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

    expect(observedData).toBeUndefined()

    ws.close()
    await server.stop()
  })

  test(`${name}: stop(true) after a stop() still draining closes the open connections`, async () => {
    const server = adapter.serve({
      port: 0,
      fetch: () => new Response('ok'),
      websocket: [{ path: '/chat', handler: { message: () => {} } }]
    })

    const wsUrl = new URL('/chat', server.url)
    wsUrl.protocol = 'ws:'
    const ws = new WebSocket(wsUrl)
    await new Promise<void>(resolve =>
      ws.addEventListener('open', () => resolve())
    )

    const graceful = server.stop(false)
    await new Promise(resolve => setTimeout(resolve, 50))
    const forced = server.stop(true)

    const result = await Promise.race([
      Promise.all([graceful, forced]).then(() => 'stopped'),
      new Promise(resolve => setTimeout(() => resolve('hung'), 2000))
    ])
    expect(result).toBe('stopped')
  })

  test(`${name}: upgrade() runs on the handshake and its return value is ws.data`, async () => {
    let seenAuth = null as string | null
    let observedData: unknown
    const server = adapter.serve({
      port: 0,
      fetch: () => new Response('not found', { status: 404 }),
      websocket: [
        {
          path: '/chat',
          handler: {
            upgrade: request => {
              seenAuth = request.headers.get('authorization')
              return { user: 'u1' }
            },
            open: ws => {
              observedData = ws.data
            },
            message: () => {}
          }
        }
      ]
    })

    const wsUrl = new URL('/chat', server.url)
    wsUrl.protocol = 'ws:'
    const ws = new WebSocket(wsUrl, {
      headers: { authorization: 'Bearer t' }
    } as unknown as string[])
    await new Promise<void>(resolve =>
      ws.addEventListener('open', () => resolve())
    )

    expect(seenAuth).toBe('Bearer t')
    expect(observedData).toEqual({ user: 'u1' })

    ws.close()
    await server.stop()
  })

  test(`${name}: a Response from upgrade() rejects the handshake with that status`, async () => {
    let opened = false
    const server = adapter.serve({
      port: 0,
      fetch: () => new Response('not found', { status: 404 }),
      websocket: [
        {
          path: '/chat',
          handler: {
            upgrade: () =>
              new Response('no', {
                status: 401,
                headers: { 'x-reason': 'auth' }
              }),
            open: () => {
              opened = true
            },
            message: () => {}
          }
        }
      ]
    })

    const res = await fetch(new URL('/chat', server.url), {
      headers: upgradeHeaders
    })
    expect(res.status).toBe(401)
    expect(res.headers.get('x-reason')).toBe('auth')
    expect(await res.text()).toBe('no')
    expect(opened).toBe(false)

    await server.stop()
  })

  test(`${name}: upgrade() throwing rejects the handshake with a 500`, async () => {
    const original = console.error
    console.error = () => {}
    const server = adapter.serve({
      port: 0,
      fetch: () => new Response('not found', { status: 404 }),
      websocket: [
        {
          path: '/chat',
          handler: {
            upgrade: () => {
              throw new Error('boom')
            },
            message: () => {}
          }
        }
      ]
    })

    const res = await fetch(new URL('/chat', server.url), {
      headers: upgradeHeaders
    })
    console.error = original
    expect(res.status).toBe(500)

    await server.stop()
  })
}

// ── KNOWN ADAPTER DIFFERENCE ─────────────────────────────────────────────
//
// RuntimeRequestContext.upgrade() — the ad-hoc, conditional-upgrade
// primitive passed to `fetch` — behaves differently per adapter. Bun can
// actually complete the upgrade for a path with a registered ws route; the
// Node adapter's implementation is a hardcoded `() => false` stub, because
// Node routes upgrade requests through the 'upgrade' server event, not
// through the request handler at all. Asserted explicitly, in both
// directions, so a future change to either adapter has to update this test
// on purpose instead of silently changing the contract.

test('KNOWN ADAPTER DIFFERENCE: context.upgrade() succeeds on Bun for a registered ws route', async () => {
  const server = bunAdapter.serve({
    port: 0,
    fetch: (request, context) => {
      const upgraded = context.upgrade(request)
      return upgraded
        ? undefined
        : new Response('upgrade failed', { status: 400 })
    },
    websocket: [{ path: '/chat', handler: { message: () => {} } }]
  })

  const wsUrl = new URL('/chat', server.url)
  wsUrl.protocol = 'ws:'
  const ws = new WebSocket(wsUrl)
  const opened = new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve())
    ws.addEventListener('error', () => reject(new Error('ws failed to open')))
  })

  await expect(opened).resolves.toBeUndefined()

  ws.close()
  await server.stop()
})

test('KNOWN ADAPTER DIFFERENCE: context.upgrade() always returns false on Node, even for a registered ws route', async () => {
  const server = nodeAdapter.serve({
    port: 0,
    fetch: (request, context) => {
      const upgraded = context.upgrade(request)
      return new Response(JSON.stringify({ upgraded }), {
        headers: { 'content-type': 'application/json' }
      })
    },
    websocket: [{ path: '/chat', handler: { message: () => {} } }]
  })

  const res = await fetch(new URL('/chat', server.url))
  expect(await res.json()).toEqual({ upgraded: false })

  await server.stop()
})

// ── KNOWN ADAPTER DIFFERENCE ─────────────────────────────────────────────
//
// When a response body's own source stream errors after headers went out,
// both adapters abort the response (the client's read rejects, see above).
// They differ only in who reports it: the Node adapter owns the write loop
// and logs the failure with console.error, while Bun.serve handles the
// errored body natively and never reaches the adapter's code, so nothing
// goes through console.error there. Making Bun log would mean wrapping every
// response body just for a log line, so the difference is asserted instead.

for (const { name, adapter, logs } of [
  { name: 'bun', adapter: bunAdapter, logs: false },
  { name: 'node', adapter: nodeAdapter, logs: true }
]) {
  test(`KNOWN ADAPTER DIFFERENCE: a mid-stream source error ${logs ? 'is' : 'is not'} reported through console.error on ${name}`, async () => {
    const logged: unknown[] = []
    const original = console.error
    console.error = (...args: unknown[]) => void logged.push(args)
    const server = adapter.serve({
      port: 0,
      fetch: () => {
        let sent = false
        return new Response(
          new ReadableStream<Uint8Array>({
            async pull(controller) {
              if (!sent) {
                sent = true
                controller.enqueue(new TextEncoder().encode('first'))
                return
              }
              await new Promise(resolve => setTimeout(resolve, 20))
              throw new Error('source boom')
            }
          })
        )
      }
    })

    try {
      await expect((await fetch(server.url)).text()).rejects.toThrow()
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(logged.length > 0).toBe(logs)
    } finally {
      console.error = original
      await server.stop(true)
    }
  })
}
