import type {
  RuntimeAdapter,
  RuntimeRequestContext,
  RuntimeRoute,
  RuntimeServeOptions,
  RuntimeServer,
  RuntimeWebSocket,
  RuntimeWebSocketHandler
} from '@arcton/contracts'

interface WsConnectionData {
  handler: RuntimeWebSocketHandler
  data: unknown
  socket?: RuntimeWebSocket
}

function socketOf(ws: Bun.ServerWebSocket<WsConnectionData>): RuntimeWebSocket {
  return (ws.data.socket ??= {
    data: ws.data.data,
    send: message => {
      ws.send(message as Parameters<typeof ws.send>[0])
    },
    close: (code, reason) => ws.close(code, reason)
  })
}

function pathnameOf(request: Request): string {
  return new URL(request.url, 'http://localhost').pathname
}

function toArrayBuffer(message: string | Buffer): string | ArrayBuffer {
  if (typeof message === 'string') return message
  return message.buffer.slice(
    message.byteOffset,
    message.byteOffset + message.byteLength
  ) as ArrayBuffer
}

async function upgradeWebSocket(
  request: Request,
  bunServer: Bun.Server<WsConnectionData>,
  handler: RuntimeWebSocketHandler
): Promise<Response | undefined> {
  let data: unknown
  if (handler.upgrade) {
    try {
      data = await handler.upgrade(request)
    } catch (error) {
      console.error(error)
      return new Response('Internal Server Error', { status: 500 })
    }
    if (data instanceof Response) return data
  }
  return bunServer.upgrade(request, { data: { handler, data } })
    ? undefined
    : new Response('Upgrade failed', { status: 400 })
}

function guard(run: () => void | Promise<void>): void {
  try {
    Promise.resolve(run()).catch(error => console.error(error))
  } catch (error) {
    console.error(error)
  }
}

const bunWebSocketHandler: Bun.WebSocketHandler<WsConnectionData> = {
  message: (ws, message) =>
    guard(() => ws.data.handler.message(socketOf(ws), toArrayBuffer(message))),
  open: ws => guard(() => ws.data.handler.open?.(socketOf(ws))),
  close: (ws, code, reason) =>
    guard(() => ws.data.handler.close?.(socketOf(ws), code, reason)),
  drain: ws => guard(() => ws.data.handler.drain?.(socketOf(ws)))
}

type BunHandler = (request: Bun.BunRequest) => Response | Promise<Response>
type BunRoutes = Record<string, Record<string, BunHandler>>

// Bun decodes params from the raw request target, without the URL parsing
// behind request.url: "..", "a#b" or "%FF" come out different. Anything but
// plain characters goes through fetch.
const PLAIN_PARAM = /^(?!\.{1,2}$)[\w.~-]+$/

function toBunHandler(route: RuntimeRoute, fetch: BunHandler): BunHandler {
  const { handler } = route
  const names = Array.from(route.path.matchAll(/\/:(\w+)/g), match => match[1]!)
  if (names.length === 0) return request => handler(request, {})
  if (names.length === 1) {
    const name = names[0]!
    return request => {
      const value = (request.params as Record<string, string>)[name]!
      if (!PLAIN_PARAM.test(value)) return fetch(request)
      return handler(request, { [name]: value })
    }
  }
  return request => {
    const decoded = request.params as Record<string, string>
    const params: Record<string, string> = {}
    for (const name of names) {
      const value = decoded[name]!
      if (!PLAIN_PARAM.test(value)) return fetch(request)
      params[name] = value
    }
    return handler(request, params)
  }
}

function toBunRoutes(
  routes: readonly RuntimeRoute[],
  fetch: BunHandler
): BunRoutes {
  const byPath: BunRoutes = {}
  for (const route of routes) {
    const methods = (byPath[route.path] ??= {})
    methods[route.method] = toBunHandler(route, fetch)
  }
  // Bun would answer a HEAD with the GET handler.
  for (const methods of Object.values(byPath)) {
    if (methods.GET) methods.HEAD ??= fetch
  }
  return byPath
}

const MAX_IDLE_TIMEOUT_MS = 255_000

function toBunIdleTimeout(ms: number | undefined): number | undefined {
  if (ms === undefined) return undefined
  if (ms > MAX_IDLE_TIMEOUT_MS) {
    throw new Error(
      `Bun can't wait longer than ${MAX_IDLE_TIMEOUT_MS} ms: idleTimeout is ${ms}. Use 0 for no limit.`
    )
  }
  return Math.ceil(ms / 1000)
}

export const bunAdapter: RuntimeAdapter = {
  name: 'bun',
  get version() {
    return Bun.version
  },
  capabilities: { websocket: true, infersTextType: true },
  serve(options: RuntimeServeOptions): RuntimeServer {
    const wsRoutes = new Map<string, RuntimeWebSocketHandler>()
    for (const route of options.websocket ?? []) {
      wsRoutes.set(route.path, route.handler)
    }

    const context: RuntimeRequestContext = {
      upgrade: (req, upgradeOptions) => {
        const handler = wsRoutes.get(pathnameOf(req))
        if (!handler) return false

        return server.upgrade(req, {
          headers: upgradeOptions?.headers,
          data: { handler, data: upgradeOptions?.data }
        })
      }
    }

    const server = Bun.serve<WsConnectionData>({
      port: options.port,
      hostname: options.hostname,
      maxRequestBodySize: options.maxBodySize,
      idleTimeout: toBunIdleTimeout(options.idleTimeout),
      routes: toBunRoutes(
        options.routes ?? [],
        request => options.fetch(request, context) as Response
      ),
      fetch(request, bunServer) {
        const wsHandler = wsRoutes.size > 0 && wsRoutes.get(pathnameOf(request))
        if (wsHandler) return upgradeWebSocket(request, bunServer, wsHandler)
        return options.fetch(request, context)
      },
      websocket: bunWebSocketHandler,
      error(error) {
        console.error(error)
        return new Response('Internal Server Error', { status: 500 })
      }
    })

    return {
      get port() {
        // undefined only applies to Bun's unix-socket mode, which this adapter never uses
        return server.port ?? options.port
      },
      get url() {
        return server.url
      },
      stop(closeActiveConnections) {
        return server.stop(closeActiveConnections)
      }
    }
  }
}
