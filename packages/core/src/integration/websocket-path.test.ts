import { describe, expect, test } from 'bun:test'
import { Arcton } from '../index.ts'

const handler = { message: () => {} }

// The path argument is a compile error for these, which is the point — the
// runtime check backs up callers that pass a widened `string`.
function register(path: string, app = Arcton()) {
  return app.ws(path, handler)
}

describe('ws() path validation', () => {
  test('accepts static paths', () => {
    expect(() => register('/')).not.toThrow()
    expect(() => register('/chat')).not.toThrow()
    expect(() => register('/a/b/c')).not.toThrow()
  })

  test('rejects dynamic segments with a pointer to upgrade()', () => {
    expect(() => register('/chat/:room')).toThrow(/must be static.*upgrade/s)
  })

  test('rejects wildcard segments', () => {
    expect(() => register('/files/*path')).toThrow(/must be static/)
  })

  test('rejects a missing leading slash and empty segments', () => {
    expect(() => register('chat')).toThrow(/must start with "\/"/)
    expect(() => register('/a//b')).toThrow(/empty segments/)
  })

  test('applies to ws routes registered on a prefixed app', () => {
    expect(() => register('/room/:id', Arcton({ prefix: '/api' }))).toThrow(
      /must be static/
    )
  })

  test('normalizes a trailing slash away', () => {
    const app = Arcton({ prefix: '/api' })
    app.ws('/chat/', handler)
    app.ws('/', handler)
    const paths = app as unknown as {
      [k: symbol]: { websocketRoutes: { path: string }[] }
    }
    const internal = Object.getOwnPropertySymbols(paths)
      .map(symbol => paths[symbol])
      .find(value => value && 'websocketRoutes' in value)
    expect(internal?.websocketRoutes.map(route => route.path)).toEqual([
      '/api/chat',
      '/api'
    ])
  })
})
