import type {
  RuntimeAdapter,
  RuntimeRequestContext,
  RuntimeServeOptions,
  RuntimeServer,
  RuntimeWebSocket,
  RuntimeWebSocketHandler
} from '@arcton/contracts'

interface WsConnectionData {
  handler: RuntimeWebSocketHandler
  data: unknown
}

function toRuntimeWebSocket(
  ws: Bun.ServerWebSocket<WsConnectionData>
): RuntimeWebSocket {
  return {
    data: ws.data.data,
    send: message => {
      ws.send(message as Parameters<typeof ws.send>[0])
    },
    close: (code, reason) => ws.close(code, reason)
  }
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
    guard(() =>
      ws.data.handler.message(toRuntimeWebSocket(ws), toArrayBuffer(message))
    ),
  open: ws => guard(() => ws.data.handler.open?.(toRuntimeWebSocket(ws))),
  close: (ws, code, reason) =>
    guard(() => ws.data.handler.close?.(toRuntimeWebSocket(ws), code, reason)),
  drain: ws => guard(() => ws.data.handler.drain?.(toRuntimeWebSocket(ws)))
}

export const bunAdapter: RuntimeAdapter = {
  name: 'bun',
  get version() {
    return Bun.version
  },
  capabilities: { websocket: true },
  serve(options: RuntimeServeOptions): RuntimeServer {
    const wsRoutes = new Map<string, RuntimeWebSocketHandler>()
    for (const route of options.websocket ?? []) {
      wsRoutes.set(route.path, route.handler)
    }

    const handleRequest = (
      request: Request,
      bunServer: Bun.Server<WsConnectionData>
    ) => {
      const context: RuntimeRequestContext = {
        upgrade: (req, upgradeOptions) => {
          const handler = wsRoutes.get(
            new URL(req.url, 'http://localhost').pathname
          )
          if (!handler) return false

          return bunServer.upgrade(req, {
            headers: upgradeOptions?.headers,
            data: { handler, data: upgradeOptions?.data }
          })
        }
      }

      if (wsRoutes.size === 0) {
        return options.fetch(request, context)
      }

      // A fixed base guards against a relative request.url — Bun's own
      // requests are always absolute, but this keeps the adapter as
      // defensive about it as the router's own URL parsing.
      const pathname = new URL(request.url, 'http://localhost').pathname
      const wsHandler = wsRoutes.get(pathname)
      if (wsHandler) return upgradeWebSocket(request, bunServer, wsHandler)

      return options.fetch(request, context)
    }

    const server =
      wsRoutes.size > 0
        ? Bun.serve<WsConnectionData>({
            port: options.port,
            hostname: options.hostname,
            maxRequestBodySize: options.maxBodySize,
            fetch: handleRequest,
            websocket: bunWebSocketHandler,
            error(error) {
              console.error(error)
              return new Response('Internal Server Error', { status: 500 })
            }
          })
        : Bun.serve({
            port: options.port,
            hostname: options.hostname,
            maxRequestBodySize: options.maxBodySize,
            fetch: handleRequest as (
              request: Request
            ) => Response | Promise<Response>,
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
