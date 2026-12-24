import type { Database } from 'bun:sqlite'
import { type Context, Http } from '@arcton/core'

const SESSION_MS = 7 * 24 * 60 * 60 * 1000

export interface User {
  id: number
  email: string
}

// Only the hash is stored: a leaked database doesn't hand out sessions.
function hashToken(token: string): string {
  return new Bun.CryptoHasher('sha256').update(token).digest('hex')
}

export function createSession(db: Database, userId: number): string {
  const token = crypto.getRandomValues(new Uint8Array(32)).toHex()
  db.query(
    'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'
  ).run(hashToken(token), userId, Date.now() + SESSION_MS)
  return token
}

export function deleteSession(db: Database, token: string): void {
  db.query('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token))
}

/**
 * A provider: every route registered after `.provide(signedIn(db))` gets a
 * typed `ctx.user`, and a request without a valid session never reaches it.
 */
export function signedIn(db: Database) {
  const findUser = db.query<User, [string, number]>(`
    SELECT users.id, users.email FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `)

  return (ctx: Pick<Context, 'request'>): { user: User; token: string } => {
    const header = ctx.request.headers.get('authorization') ?? ''
    const token = header.replace(/^Bearer /, '')
    const user = findUser.get(hashToken(token), Date.now())
    if (!user) throw Http.Unauthorized('Sign in first')
    return { user, token }
  }
}
