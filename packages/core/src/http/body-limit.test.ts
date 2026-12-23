import { expect, test } from 'bun:test'
import { enforceBodyLimit } from './body-limit.ts'
import { PayloadTooLargeError } from './errors.ts'

test('enforceBodyLimit: a declared Content-Length within the limit skips the stream wrapper', () => {
  const request = new Request('http://localhost/', {
    method: 'POST',
    headers: { 'content-length': '5' },
    body: 'hello'
  })
  expect(enforceBodyLimit(request, 100)).toBe(request)
})

test('enforceBodyLimit: a body with no Content-Length is wrapped and errors past the limit', async () => {
  const request = new Request('http://localhost/', {
    method: 'POST',
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('x'.repeat(20)))
        controller.close()
      }
    }),
    duplex: 'half'
  } as RequestInit)

  const limited = enforceBodyLimit(request, 10)!
  expect(limited).not.toBe(request)
  await expect(limited.text()).rejects.toBeInstanceOf(PayloadTooLargeError)
})

test('enforceBodyLimit: a declared Content-Length over the limit is null, without reading the body', () => {
  const request = new Request('http://localhost/', {
    method: 'POST',
    headers: { 'content-length': '101' },
    body: 'hello'
  })
  expect(enforceBodyLimit(request, 100)).toBeNull()
  expect(request.bodyUsed).toBe(false)
})
