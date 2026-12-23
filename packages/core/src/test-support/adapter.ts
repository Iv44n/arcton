import type {
  RuntimeAdapter,
  RuntimeHandler,
  RuntimeRequestContext
} from '@arcton/contracts'

export const noopContext: RuntimeRequestContext = { upgrade: () => false }

/** An adapter that opens no socket: `fetch` calls the app's handler directly. */
export function createTestAdapter(options: { websocket?: boolean } = {}): {
  adapter: RuntimeAdapter
  fetch: RuntimeHandler
} {
  let captured: RuntimeHandler | undefined
  const adapter: RuntimeAdapter = {
    name: 'test',
    version: '0.0.0',
    capabilities: { websocket: options.websocket ?? true },
    serve(options) {
      captured = options.fetch
      return {
        port: options.port,
        url: new URL(`http://localhost:${options.port}`),
        stop() {}
      }
    }
  }
  const fetch: RuntimeHandler = (request, context) => {
    if (!captured) throw new Error('app.listen() was not called')
    return captured(request, context)
  }
  return { adapter, fetch }
}

export async function call(
  handler: RuntimeHandler,
  request: Request
): Promise<Response> {
  const res = await handler(request, noopContext)
  if (!res) throw new Error('expected a Response, got undefined')
  return res
}
