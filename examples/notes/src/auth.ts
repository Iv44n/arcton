import type { Database } from 'bun:sqlite'
import { Arcton, Http } from '@arcton/core'
import * as z from 'zod'
import {
  createSession,
  deleteSession,
  signedIn,
  type User
} from './sessions.ts'

const Credentials = z.object({
  email: z.email().toLowerCase(),
  password: z.string().min(8).max(200)
})
const Session = z.object({ token: z.string() })

export function authModule(db: Database) {
  const auth = Arcton({ prefix: '/auth' })

  // Checked against when the email is unknown, so that both answers take as
  // long and don't reveal who has an account.
  const dummyHash = Bun.password.hashSync(crypto.randomUUID())

  auth.post('/register', {
    body: Credentials,
    response: { 201: Session },
    detail: { summary: 'Create an account', tags: ['Auth'] },
    handler: async ctx => {
      const { email, password } = ctx.body
      const passwordHash = await Bun.password.hash(password)
      const user = db
        .query<User, [string, string]>(
          `INSERT INTO users (email, password_hash) VALUES (?, ?)
           ON CONFLICT (email) DO NOTHING RETURNING id, email`
        )
        .get(email, passwordHash)
      if (!user) throw Http.Conflict('That email already has an account')

      ctx.response.status = 201
      return { token: createSession(db, user.id) }
    }
  })

  auth.post('/login', {
    body: Credentials,
    response: Session,
    detail: { summary: 'Sign in', tags: ['Auth'] },
    handler: async ctx => {
      const { email, password } = ctx.body
      const user = db
        .query<{ id: number; password_hash: string }, [string]>(
          'SELECT id, password_hash FROM users WHERE email = ?'
        )
        .get(email)
      const matches = await Bun.password.verify(
        password,
        user?.password_hash ?? dummyHash
      )
      if (!user || !matches) throw Http.Unauthorized('Wrong email or password')

      return { token: createSession(db, user.id) }
    }
  })

  auth.provide(signedIn(db)).post('/logout', {
    response: { 204: z.undefined() },
    detail: { summary: 'Sign out', tags: ['Auth'] },
    handler: ctx => {
      deleteSession(db, ctx.token)
      ctx.response.status = 204
    }
  })

  return auth
}
