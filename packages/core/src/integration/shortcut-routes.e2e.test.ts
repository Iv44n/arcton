import { expect, test } from 'bun:test'
import { connect } from 'node:net'
import { bunAdapter } from '@arcton/adapter-bun'
import type { RuntimeAdapter } from '@arcton/contracts'
import { Arcton } from '../index.ts'

// Same server, matching every request in Arcton's own router.
const fetchOnlyAdapter: RuntimeAdapter = {
  ...bunAdapter,
  version: Bun.version,
  serve: ({ routes: _, ...options }) => bunAdapter.serve(options)
}

type Route = [method: 'get' | 'post' | 'put' | 'head' | 'all', path: string]

function serve(routes: Route[], adapter: RuntimeAdapter, ws?: string) {
  const app = Arcton()
  for (const [method, path] of routes) {
    app[method](path, ctx => {
      ctx.response.headers.set('x-route', `${method} ${path}`)
      return { params: ctx.params, query: ctx.query }
    })
  }
  if (ws) app.ws(ws, { message() {} })
  const { log } = console
  console.log = () => {}
  try {
    return app.listen({ port: 0, adapter, gracefulShutdown: false })
  } finally {
    console.log = log
  }
}

// A raw socket: fetch() would normalize the request target.
function send(port: number, method: string, target: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1')
    let received = ''
    socket.on('data', data => (received += data))
    socket.on('error', reject)
    socket.on('close', () => resolve(received.replace(/^date:.*\r\n/im, '')))
    socket.write(
      `${method} ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`
    )
  })
}

async function expectSameAnswers(
  routes: Route[],
  requests: [method: string, target: string][],
  ws?: string
) {
  const shortcuts = serve(routes, bunAdapter, ws)
  const fetchOnly = serve(routes, fetchOnlyAdapter, ws)
  try {
    await Promise.all(
      requests.map(async ([method, target]) => {
        const [actual, expected] = await Promise.all([
          send(shortcuts.port, method, target),
          send(fetchOnly.port, method, target)
        ])
        const label = `${method} ${target} on ${JSON.stringify(routes)}\n`
        expect(label + actual).toBe(label + expected)
      })
    )
  } finally {
    await Promise.all([shortcuts.stop(true), fetchOnly.stop(true)])
  }
}

test('unusual targets get the same answer as in the router', async () => {
  const targets = [
    '/users/42',
    '/users/42/',
    '//users//42',
    '/users/',
    '/users/a%20b',
    '/users/a%2Fb',
    '/users/%zz',
    '/users/%FF',
    '/users/%C3%A9',
    '/users/..',
    '/users/%2e%2e',
    '/users/.',
    '/users/a\\b',
    '/users/42#x',
    '/users/42?a=1&b=%20',
    '/users/42?',
    '/users/%41',
    '/us%65rs/42',
    '/users/../users/7',
    '/users/me',
    '/users/42/posts/..',
    '/users/42/posts/9?q=/users/me',
    'http://other/users/42',
    '/?x',
    '/'
  ]
  await expectSameAnswers(
    [
      ['get', '/'],
      ['get', '/users/:id'],
      ['post', '/users/me'],
      ['get', '/users/:id/posts/:post']
    ],
    targets.flatMap(target =>
      ['GET', 'HEAD', 'DELETE'].map((m): [string, string] => [m, target])
    )
  )
})

test('a route that overlaps a WebSocket path leaves it to fetch', async () => {
  await expectSameAnswers(
    [['get', '/:room']],
    [
      ['GET', '/chat'],
      ['GET', '/other']
    ],
    '/chat'
  )
})

test('random route tables resolve the same way', async () => {
  let seed = 20_261_223
  const random = (max: number) => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0
    return (seed >>> 8) % max
  }
  const pick = <T>(values: readonly T[]): T => values[random(values.length)]!
  const methods = ['get', 'get', 'post', 'put', 'head', 'all'] as const
  const tables = Number(process.env.ARCTON_FUZZ_TABLES ?? 25)

  for (let table = 0; table < tables; table++) {
    const routes: Route[] = []
    const probe = Arcton()
    for (let i = 0; i < 9; i++) {
      const depth = 1 + random(3)
      const segments = Array.from({ length: depth }, (_, level) =>
        pick(['a', 'b', 'c', `:p${level}`, `:p${level}`])
      )
      if (random(6) === 0) segments.push('*rest')
      const route: Route = [pick(methods), `/${segments.join('/')}`]
      try {
        probe[route[0]](route[1], () => 'x')
        routes.push(route)
      } catch {
        // A duplicate: not a valid table.
      }
    }
    const requests = Array.from({ length: 40 }, (): [string, string] => [
      pick(['GET', 'GET', 'POST', 'PUT', 'HEAD', 'OPTIONS']),
      `/${Array.from({ length: 1 + random(4) }, () => pick(['a', 'b', 'c', 'd', '%61', '..'])).join('/')}`
    ])
    await expectSameAnswers(routes, requests)
  }
}, 60_000)

test('a route added after listen() still takes precedence', async () => {
  const app = Arcton().get('/users/:id', () => 'dynamic')
  const { log } = console
  console.log = () => {}
  const server = app.listen({ port: 0, gracefulShutdown: false })
  console.log = log
  try {
    const url = new URL('/users/me', server.url)
    expect(await (await fetch(url)).text()).toBe('dynamic')
    app.get('/users/me', () => 'static')
    expect(await (await fetch(url)).text()).toBe('static')
  } finally {
    await server.stop(true)
  }
})
