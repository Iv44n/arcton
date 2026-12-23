import { PayloadTooLargeError } from './errors.ts'

// Matches Bun.serve's own default — the Node adapter otherwise buffers a
// request body with no limit at all.
export const DEFAULT_MAX_BODY_SIZE = 128 * 1024 * 1024

// null means the declared body is over the limit: rejected without reading
// any of it. The HTTP parser frames a body by its Content-Length, so one
// within the limit can't deliver more and needs no further check.
export function enforceBodyLimit(
  request: Request,
  maxBytes: number
): Request | null {
  const header = request.headers.get('content-length')
  const declared = header === null ? NaN : Number(header)
  if (Number.isFinite(declared) && declared > maxBytes) return null
  if (header !== null && /^\d+$/.test(header)) return request
  return limitBodySize(request, maxBytes)
}

// Counts bytes as a chunked/streamed body (no Content-Length) arrives,
// aborting once the running total exceeds the limit.
function limitBodySize(request: Request, maxBytes: number): Request {
  if (!request.body) return request

  let total = 0
  const limited = request.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.byteLength
        if (total > maxBytes) {
          controller.error(new PayloadTooLargeError(maxBytes))
          return
        }
        controller.enqueue(chunk)
      }
    })
  )

  return new Request(request, { body: limited, duplex: 'half' } as RequestInit)
}

export function assertBodyLimit(value: number, label: string): void {
  if (!(Number.isFinite(value) && value > 0)) {
    throw new Error(
      `${label}: maxBodySize must be a positive, finite number of bytes.`
    )
  }
}
