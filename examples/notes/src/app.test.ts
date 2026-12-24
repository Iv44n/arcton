import type { Database } from 'bun:sqlite'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { ArctonServer } from '@arcton/core'
import { createApp } from './app.ts'
import { openDatabase } from './database.ts'

let db: Database
let server: ArctonServer

beforeEach(() => {
  db = openDatabase()
  server = createApp({ db, log: { level: 'silent' } }).listen({
    port: 0,
    gracefulShutdown: false
  })
})

afterEach(async () => {
  await server.stop(true)
  db.close()
})

async function call(
  method: string,
  path: string,
  { token, body }: { token?: string; body?: unknown } = {}
) {
  const res = await fetch(new URL(`/api${path}`, server.url), {
    method,
    headers: {
      ...(token && { authorization: `Bearer ${token}` }),
      ...(body !== undefined && { 'content-type': 'application/json' })
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : undefined }
}

async function register(email: string): Promise<string> {
  const { body } = await call('POST', '/auth/register', {
    body: { email, password: 'correct horse' }
  })
  return body.token
}

test('register, sign in and sign out', async () => {
  await register('ana@example.com')

  const login = await call('POST', '/auth/login', {
    body: { email: 'Ana@Example.com', password: 'correct horse' }
  })
  expect(login.status).toBe(200)
  const { token } = login.body

  expect((await call('GET', '/notes', { token })).status).toBe(200)
  expect((await call('POST', '/auth/logout', { token })).status).toBe(204)
  expect((await call('GET', '/notes', { token })).status).toBe(401)
})

test('an email can only register once', async () => {
  await register('ana@example.com')
  const again = await call('POST', '/auth/register', {
    body: { email: 'ana@example.com', password: 'another one' }
  })
  expect(again.status).toBe(409)
  expect(again.body.code).toBe('CONFLICT')
})

test('a wrong password and an unknown email get the same answer', async () => {
  await register('ana@example.com')
  const wrong = await call('POST', '/auth/login', {
    body: { email: 'ana@example.com', password: 'not this one' }
  })
  const unknown = await call('POST', '/auth/login', {
    body: { email: 'bob@example.com', password: 'not this one' }
  })
  expect(wrong.status).toBe(401)
  expect(unknown).toEqual(wrong)
})

test('neither the password nor the session token is stored as is', async () => {
  const token = await register('ana@example.com')
  const stored = JSON.stringify([
    db.query('SELECT * FROM users').all(),
    db.query('SELECT * FROM sessions').all()
  ])
  expect(stored).not.toContain('correct horse')
  expect(stored).not.toContain(token)
})

test('an expired session is not valid', async () => {
  const token = await register('ana@example.com')
  db.run('UPDATE sessions SET expires_at = 0')
  expect((await call('GET', '/notes', { token })).status).toBe(401)
})

test('create, read, replace and delete a note', async () => {
  const token = await register('ana@example.com')

  const created = await call('POST', '/notes', {
    token,
    body: { title: ' Groceries ' }
  })
  expect(created.status).toBe(201)
  expect(created.body).toEqual({
    id: expect.any(Number),
    title: 'Groceries',
    body: ''
  })

  const path = `/notes/${created.body.id}`
  const replaced = await call('PUT', path, {
    token,
    body: { title: 'Groceries', body: 'Milk' }
  })
  expect(replaced.body.body).toBe('Milk')
  expect((await call('GET', path, { token })).body).toEqual(replaced.body)

  expect((await call('DELETE', path, { token })).status).toBe(204)
  expect((await call('GET', path, { token })).status).toBe(404)
})

test("another user's note looks like it doesn't exist", async () => {
  const ana = await register('ana@example.com')
  const bob = await register('bob@example.com')
  const { body: note } = await call('POST', '/notes', {
    token: ana,
    body: { title: 'Private' }
  })

  const path = `/notes/${note.id}`
  const body = { title: 'Mine now' }
  expect((await call('GET', path, { token: bob })).status).toBe(404)
  expect((await call('PUT', path, { token: bob, body })).status).toBe(404)
  expect((await call('DELETE', path, { token: bob })).status).toBe(404)
  expect((await call('GET', '/notes', { token: bob })).body.notes).toEqual([])
  expect((await call('GET', path, { token: ana })).body.title).toBe('Private')
})

test('the list comes in pages', async () => {
  const token = await register('ana@example.com')
  for (const title of ['one', 'two', 'three']) {
    await call('POST', '/notes', { token, body: { title } })
  }

  const first = await call('GET', '/notes?limit=2', { token })
  expect(first.body.notes).toHaveLength(2)
  const rest = await call('GET', `/notes?limit=2&after=${first.body.next}`, {
    token
  })
  expect(rest.body.notes.map((note: { title: string }) => note.title)).toEqual([
    'three'
  ])
  expect(rest.body.next).toBeNull()
})

test('invalid input is a 400 that names the field', async () => {
  const token = await register('ana@example.com')
  const res = await call('POST', '/notes', { token, body: { title: '' } })
  expect(res.status).toBe(400)
  expect(res.body).toMatchObject({
    code: 'VALIDATION_FAILED',
    issues: [{ path: ['title'] }]
  })
})

test('an unexpected error does not reveal its details', async () => {
  const token = await register('ana@example.com')
  db.run('ALTER TABLE notes RENAME TO broken')
  const res = await call('GET', '/notes', { token })
  expect(res.status).toBe(500)
  expect(JSON.stringify(res.body)).not.toContain('notes')
})

test('the OpenAPI document lists every route', async () => {
  const res = await fetch(new URL('/openapi.json', server.url))
  const document = (await res.json()) as { paths: object }
  expect(Object.keys(document.paths)).toEqual(
    expect.arrayContaining(['/api/auth/login', '/api/notes', '/api/notes/{id}'])
  )
})
