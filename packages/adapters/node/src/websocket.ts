import { type IncomingMessage, STATUS_CODES } from 'node:http'
import type { Duplex } from 'node:stream'
import type {
  RuntimeWebSocket,
  RuntimeWebSocketHandler,
  RuntimeWebSocketRoute
} from '@arcton/contracts'
import {
  type RawData,
  WebSocketServer,
  type WebSocket as WsWebSocket
} from 'ws'
import { toWebRequest } from './request.ts'

// Bun.serve's default maxPayloadLength; ws would otherwise accept 100 MiB.
const MAX_WEBSOCKET_PAYLOAD = 16 * 1024 * 1024

// `ws` hands back Buffers + isBinary, not a string for text frames like Bun does.
function toMessage(data: RawData, isBinary: boolean): string | ArrayBuffer {
  const buffer = Array.isArray(data)
    ? Buffer.concat(data)
    : Buffer.isBuffer(data)
      ? data
      : Buffer.from(data)
  if (!isBinary) return buffer.toString('utf8')
  return buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength
  ) as ArrayBuffer
}

// The 'upgrade' event hands over a raw socket, so a rejection is written as
// a plain HTTP/1.1 response by hand.
async function rejectUpgrade(socket: Duplex, response: Response) {
  try {
    const body = Buffer.from(await response.arrayBuffer())
    const reason = response.statusText || STATUS_CODES[response.status] || ''
    const lines = [`HTTP/1.1 ${response.status} ${reason}`]
    for (const [key, value] of response.headers) {
      if (
        /^(set-cookie|content-length|connection|transfer-encoding)$/i.test(key)
      )
        continue
      lines.push(`${key}: ${value}`)
    }
    for (const cookie of response.headers.getSetCookie()) {
      lines.push(`set-cookie: ${cookie}`)
    }
    lines.push(`content-length: ${body.length}`, 'connection: close', '', '')
    socket.end(Buffer.concat([Buffer.from(lines.join('\r\n')), body]))
  } catch {
    socket.destroy()
  }
}

function guard(run: () => void | Promise<void>): void {
  try {
    Promise.resolve(run()).catch(error => console.error(error))
  } catch (error) {
    console.error(error)
  }
}

function toRuntimeWebSocket(ws: WsWebSocket, data: unknown): RuntimeWebSocket {
  return {
    data,
    send: message => {
      ws.send(message)
    },
    close: (code, reason) => ws.close(code, reason)
  }
}

export interface WebSocketUpgrader {
  /** Answers Node's 'upgrade' event for the registered routes. */
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void>
  /** Drops every open connection without a closing handshake. */
  terminateAll(): void
}

export function createWebSocketUpgrader(
  routes: readonly RuntimeWebSocketRoute[],
  fallbackHost: string
): WebSocketUpgrader {
  const handlers = new Map<string, RuntimeWebSocketHandler>(
    routes.map(route => [route.path, route.handler])
  )
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WEBSOCKET_PAYLOAD
  })

  return {
    async upgrade(req, socket, head) {
      // No listener yet would turn a socket error during the async upgrade()
      // into an uncaught exception; ws adds its own once it takes over.
      socket.on('error', () => socket.destroy())

      let request: Request
      try {
        request = toWebRequest(req, fallbackHost)
      } catch {
        socket.destroy()
        return
      }
      const handler = handlers.get(new URL(request.url).pathname)
      if (!handler) {
        socket.destroy()
        return
      }

      let data: unknown
      if (handler.upgrade) {
        try {
          data = await handler.upgrade(request)
        } catch (error) {
          console.error(error)
          await rejectUpgrade(
            socket,
            new Response('Internal Server Error', { status: 500 })
          )
          return
        }
        if (data instanceof Response) {
          await rejectUpgrade(socket, data)
          return
        }
      }

      wss.handleUpgrade(req, socket, head, ws => {
        // ws already closes the connection; an unlistened 'error' would crash the process.
        ws.on('error', () => {})
        const client = toRuntimeWebSocket(ws, data)
        // ws has no 'drain' of its own. Before open(), which may already fill
        // the buffer.
        if (handler.drain) {
          socket.on('drain', () => guard(() => handler.drain?.(client)))
        }
        guard(() => handler.open?.(client))
        ws.on('message', (message, isBinary) =>
          guard(() => handler.message(client, toMessage(message, isBinary)))
        )
        ws.on('close', (code, reason) =>
          guard(() => handler.close?.(client, code, reason.toString()))
        )
      })
    },
    terminateAll() {
      for (const client of wss.clients) client.terminate()
    }
  }
}
