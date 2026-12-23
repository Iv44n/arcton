import { expect, test } from 'bun:test'
import { createResponseHeaders, recordedHeaders } from './response-headers.ts'

function filled(): Headers {
  const headers = createResponseHeaders()
  headers.set('X-One', '1')
  headers.set('x-two', ' 2 ')
  headers.set('x-one', '3')
  return headers
}

const NATIVE = new Headers({ 'x-one': '3', 'x-two': '2' })

test('reads like the native Headers with the same calls', () => {
  expect(filled()).toBeInstanceOf(Headers)
  expect([...filled()]).toEqual([...NATIVE])
  expect([...filled().keys()]).toEqual([...NATIVE.keys()])
  expect(filled().get('X-TWO')).toBe('2')
  expect(filled().has('x-none')).toBe(false)
  expect(JSON.stringify(filled())).toBe(JSON.stringify(NATIVE))
  expect(Object.prototype.toString.call(filled())).toBe('[object Headers]')
})

test('is accepted wherever a Headers is', () => {
  expect([...new Headers(filled())]).toEqual([...NATIVE])
  expect(new Response(null, { headers: filled() }).headers.get('x-one')).toBe(
    '3'
  )
  expect(
    new Request('http://x', { headers: filled() }).headers.get('x-one')
  ).toBe('3')
})

test('set() after another use, append() and delete() keep the order of calls', () => {
  const headers = filled()
  headers.append('x-one', '4')
  headers.set('x-three', '5')
  headers.delete('x-two')
  expect([...headers]).toEqual([
    ['x-one', '3, 4'],
    ['x-three', '5']
  ])
  expect(recordedHeaders(headers)).toBeUndefined()
})

test('an invalid name or value throws where it is set', () => {
  for (const [name, value] of [
    ['x y', 'a'],
    ['', 'a'],
    ['x', 'a\r\nset-cookie: b'],
    ['x', 'a\nb'],
    ['x', 'a\0'],
    ['x', '🙂']
  ] as const) {
    expect(() => createResponseHeaders().set(name, value)).toThrow(TypeError)
  }
})

test('non-string and Latin-1 values are converted like the native ones', () => {
  const headers = createResponseHeaders()
  headers.set('x-number', 5 as unknown as string)
  headers.set('x-latin', 'ñ')
  expect(headers.get('x-number')).toBe('5')
  expect(headers.get('x-latin')).toBe('ñ')
})

test('only plain set() calls stay recorded', () => {
  expect(recordedHeaders(filled())).toBeDefined()
  expect(recordedHeaders(new Headers())).toBeUndefined()
})
