import { createServer } from 'node:http'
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

export const nodeAdapter: RuntimeAdapter = {
  name: 'node',
  // Bare, no leading "v" — matches Bun.version's format.
  get version() {
    return process.version.slice(1)
  },
  capabilities: { websocket: true },
  serve(options: RuntimeServeOptions): RuntimeServer {
    const fallbackHost = `localhost:${options.port}`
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

    server.on('upgrade', webSockets.upgrade)
    server.listen(options.port, options.hostname)

    // Memoized on the first call — `server.close()` rejects with
    // ERR_SERVER_NOT_RUNNING if the server is already closed, and an
    // unhandled rejection from a second, uncaught `stop()` call crashes the
    // whole Node process (default `--unhandled-rejections=throw` since
    // Node 15). Returning the same settled promise to every caller makes a
    // repeated `stop()` a safe no-op instead, matching the Bun adapter.
    let stopped: Promise<void> | undefined

    return {
      get port() {
        const address = server.address()
        return typeof address === 'object' && address
          ? address.port
          : options.port
      },
      get url() {
        const address = server.address()
        const port =
          typeof address === 'object' && address ? address.port : options.port
        return new URL(`http://${options.hostname ?? 'localhost'}:${port}/`)
      },
      // Forcing is not memoized: a graceful stop() that is still draining
      // must be escalable, or the shutdown timeout's forced stop(true) would
      // return the pending promise without closing anything.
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
