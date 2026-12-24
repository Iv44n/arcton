import type { ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

// Set-Cookie can't be comma-joined like other repeated headers, so it's handled separately.
function writeWebHeaders(headers: Headers, res: ServerResponse): void {
  for (const [key, value] of headers) {
    if (key === 'set-cookie') continue
    res.setHeader(key, value)
  }
  const cookies = headers.getSetCookie()
  if (cookies.length > 0) res.setHeader('Set-Cookie', cookies)
}

export async function sendWebResponse(
  response: Response,
  res: ServerResponse
): Promise<void> {
  // The client left, or idleTimeout closed the connection, before the handler
  // answered.
  if (res.destroyed) {
    await response.body?.cancel()
    return
  }

  res.statusCode = response.status
  writeWebHeaders(response.headers, res)

  if (response.body === null) {
    res.end()
    return
  }

  try {
    // On a client disconnect pipeline() destroys the Readable, which cancels
    // the web stream so the source can clean up.
    await pipeline(Readable.fromWeb(response.body), res)
  } catch (error) {
    // The client going away mid-response is not a server error. A failure of
    // the body itself rejects with that failure instead.
    if (isPrematureClose(error)) return
    throw error
  }
}

function isPrematureClose(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'ERR_STREAM_PREMATURE_CLOSE'
  )
}
