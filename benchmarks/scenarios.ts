export const FRAMEWORKS = [
  'arcton',
  'elysia',
  'hono',
  'h3',
  'fastify',
  'express'
] as const

export const user = JSON.stringify({ name: 'Ada', age: 36 })

export interface Scenario {
  id: string
  path: string
  post?: string
  /** What every framework has to answer. */
  body: string
  /** The three middlewares each set a header. */
  headers?: boolean
}

const message = '{"message":"Hello, World!"}'

export const SCENARIOS: Scenario[] = [
  { id: 'text', path: '/text', body: 'Hello, World!' },
  { id: 'json', path: '/json', body: message },
  { id: 'param', path: '/users/42', body: '{"id":"42"}' },
  { id: 'async', path: '/async', body: message },
  { id: 'middleware', path: '/mw', body: message, headers: true },
  { id: 'async-middleware', path: '/mw-async', body: message, headers: true },
  { id: 'post', path: '/users', post: user, body: user }
]
