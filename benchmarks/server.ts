// FRAMEWORK=<name> PORT=<port> bun server.ts
// The same seven routes in every framework, each written the way its own
// documentation does.
import { z } from 'zod'

const framework = process.env.FRAMEWORK
const port = Number(process.env.PORT)
const hostname = '127.0.0.1'

const User = z.object({ name: z.string(), age: z.number() })
const hello = () => ({ message: 'Hello, World!' })
const HEADERS = [
  ['x-a', '1'],
  ['x-b', '2'],
  ['x-c', '3']
] as const

const servers: Record<string, () => Promise<void>> = {
  async arcton() {
    const { Arcton } = await import('../packages/core/src/index.ts')
    const app = Arcton()
    app.get('/text', () => 'Hello, World!')
    app.get('/json', hello)
    app.get('/users/:id', ctx => ({ id: ctx.params.id }))
    app.get('/async', async () => hello())
    app.post('/users', { body: User, handler: ctx => ctx.body })
    for (const [name, value] of HEADERS) {
      app.use('/mw', ctx => {
        ctx.response.headers.set(name, value)
      })
      app.use('/mw-async', async ctx => {
        ctx.response.headers.set(name, value)
      })
    }
    app.get('/mw', hello)
    app.get('/mw-async', hello)
    app.listen({ port, hostname })
  },

  // The same, with middleware that waits for the rest: `await next()`.
  async 'arcton-next'() {
    const { Arcton } = await import('../packages/core/src/index.ts')
    const app = Arcton()
    app.get('/text', () => 'Hello, World!')
    for (const [name, value] of HEADERS) {
      app.use('/mw', (ctx, next) => {
        ctx.response.headers.set(name, value)
        return next()
      })
      app.use('/mw-async', async (ctx, next) => {
        ctx.response.headers.set(name, value)
        await next()
      })
    }
    app.get('/mw', hello)
    app.get('/mw-async', hello)
    app.listen({ port, hostname })
  },

  async elysia() {
    const { Elysia } = await import('elysia')
    const sync = new Elysia()
    const waiting = new Elysia()
    for (const [name, value] of HEADERS) {
      sync.onBeforeHandle(({ set }) => {
        set.headers[name] = value
      })
      waiting.onBeforeHandle(async ({ set }) => {
        set.headers[name] = value
      })
    }
    sync.get('/mw', hello)
    waiting.get('/mw-async', hello)
    new Elysia()
      .get('/text', () => 'Hello, World!')
      .get('/json', hello)
      .get('/users/:id', ({ params }) => ({ id: params.id }))
      .get('/async', async () => hello())
      .post('/users', ({ body }) => body, { body: User })
      .use(sync)
      .use(waiting)
      .listen({ port, hostname })
  },

  async hono() {
    const { Hono } = await import('hono')
    const app = new Hono()
    app.get('/text', c => c.text('Hello, World!'))
    app.get('/json', c => c.json(hello()))
    app.get('/users/:id', c => c.json({ id: c.req.param('id') }))
    app.get('/async', async c => c.json(hello()))
    app.post('/users', async c => {
      const result = User.safeParse(await c.req.json())
      return result.success ? c.json(result.data) : c.json(result.error, 400)
    })
    for (const [name, value] of HEADERS) {
      app.use('/mw', (c, next) => {
        c.header(name, value)
        return next()
      })
      app.use('/mw-async', async (c, next) => {
        c.header(name, value)
        await next()
      })
    }
    app.get('/mw', c => c.json(hello()))
    app.get('/mw-async', c => c.json(hello()))
    Bun.serve({ port, hostname, fetch: app.fetch })
  },

  async h3() {
    const { H3, readValidatedBody, serve } = await import('h3')
    const app = new H3()
    for (const [name, value] of HEADERS) {
      app.use('/mw', event => {
        event.res.headers.set(name, value)
      })
      app.use('/mw-async', async event => {
        event.res.headers.set(name, value)
      })
    }
    app
      .get('/text', () => 'Hello, World!')
      .get('/json', hello)
      .get('/users/:id', event => ({ id: event.context.params?.id }))
      .get('/async', async () => hello())
      .post('/users', event => readValidatedBody(event, User))
      .get('/mw', hello)
      .get('/mw-async', hello)
    serve(app, { port, hostname, silent: true })
  },

  async fastify() {
    const { default: Fastify } = await import('fastify')
    const app = Fastify()
    app.get('/text', (_request, reply) => {
      reply.send('Hello, World!')
    })
    app.get('/json', (_request, reply) => {
      reply.send(hello())
    })
    app.get<{ Params: { id: string } }>('/users/:id', (request, reply) => {
      reply.send({ id: request.params.id })
    })
    app.get('/async', async () => hello())
    app.post('/users', async request => User.parse(request.body))
    app.register(async scope => {
      for (const [name, value] of HEADERS) {
        scope.addHook('onRequest', (_request, reply, done) => {
          reply.header(name, value)
          done()
        })
      }
      scope.get('/mw', (_request, reply) => {
        reply.send(hello())
      })
    })
    app.register(async scope => {
      for (const [name, value] of HEADERS) {
        scope.addHook('onRequest', async (_request, reply) => {
          reply.header(name, value)
        })
      }
      scope.get('/mw-async', (_request, reply) => {
        reply.send(hello())
      })
    })
    await app.listen({ port, host: hostname })
  },

  async express() {
    const { default: express } = await import('express')
    const app = express()
    app.get('/text', (_req, res) => {
      res.type('text').send('Hello, World!')
    })
    app.get('/json', (_req, res) => {
      res.json(hello())
    })
    app.get('/users/:id', (req, res) => {
      res.json({ id: req.params.id })
    })
    app.get('/async', async (_req, res) => {
      res.json(hello())
    })
    app.post('/users', express.json(), (req, res) => {
      res.json(User.parse(req.body))
    })
    for (const [name, value] of HEADERS) {
      app.use('/mw', (_req, res, next) => {
        res.set(name, value)
        next()
      })
      app.use('/mw-async', async (_req, res, next) => {
        res.set(name, value)
        next()
      })
    }
    for (const path of ['/mw', '/mw-async']) {
      app.get(path, (_req, res) => {
        res.json(hello())
      })
    }
    app.listen(port, hostname)
  }
}

const start = framework && servers[framework]
if (!start) throw new Error(`Unknown FRAMEWORK "${framework}"`)
await start()
