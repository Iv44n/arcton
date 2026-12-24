import { createServer } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import type {
  RuntimeAdapter,
  RuntimeRequestContext,
  RuntimeServeOptions,
  RuntimeServer
} from '@arcton/contracts'
import { toWebRequest } from './request.ts'
import { sendWebResponse } from './response.ts'
import { createWebSocketUpgrader } from './websocket.ts'

// Node routes Upgrade requests to 'upgrade', never to 'request'.
const REQUEST_CONTEXT: RuntimeRequestContext = { upgrade: () => false }

// With a hostname, Node binds a tick later (it resolves it first), so the port
// it picks for 0 isn't known when serve() returns. Without one it binds at once.
function freePort(): number {
  const probe = createTcpServer().listen(0)
  const address = probe.address()
  probe.close()
  return typeof address === 'object' && address ? address.port : 0
}

export const nodeAdapter: RuntimeAdapter = {
  name: 'node',
  // Bare, no leading "v" — matches Bun.version's format.
  get version() {
    return process.version.slice(1)
  },
  capabilities: { websocket: true },
  serve(options: RuntimeServeOptions): RuntimeServer {
    const requestedPort =
      options.port === 0 && options.hostname !== undefined
        ? freePort()
        : options.port
    const fallbackHost = `localhost:${requestedPort}`
    const webSockets = createWebSocketUpgrader(
      options.websocket ?? [],
      fallbackHost
    )

    const server = createServer(async (req, res) => {
      try {
        const request = toWebRequest(req, fallbackHost)
        const response = await options.fetch(request, REQUEST_CONTEXT)
        if (!response) {
          res.statusCode = 404
          res.end()
          return
        }
        await sendWebResponse(response, res)
      } catch (error) {
        console.error(error)
        if (res.headersSent) {
          // Too late for a 500: abort so the client sees a truncated
          // response instead of a clean end.
          res.destroy()
          return
        }
        res.statusCode = 500
        res.end('Internal Server Error')
      }
    })

    if (options.idleTimeout !== undefined) {
      server.setTimeout(options.idleTimeout)
    }
    server.on('upgrade', webSockets.upgrade)
    server.listen(requestedPort, options.hostname)

    // Memoized: a second server.close() rejects with ERR_SERVER_NOT_RUNNING.
    let stopped: Promise<void> | undefined

    return {
      get port() {
        const address = server.address()
        return typeof address === 'object' && address
          ? address.port
          : requestedPort
      },
      get url() {
        const address = server.address()
        const port =
          typeof address === 'object' && address ? address.port : requestedPort
        return new URL(`http://${options.hostname ?? 'localhost'}:${port}/`)
      },
      // Forcing isn't memoized, so a stop() still draining can be escalated.
      stop(closeActiveConnections) {
        if (closeActiveConnections) {
          webSockets.terminateAll()
          server.closeAllConnections()
        }
        stopped ??= new Promise<void>((resolve, reject) => {
          server.close(error => (error ? reject(error) : resolve()))
        })
        return stopped
      }
    }
  }
}
