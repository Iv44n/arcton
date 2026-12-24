import type { Database } from 'bun:sqlite'
import { Arcton, HttpError, ValidationError } from '@arcton/core'
import { type LoggerOptions, logger } from '@arcton/logger'
import { openapi } from '@arcton/openapi'
import { authModule } from './auth.ts'
import { notesModule } from './notes.ts'

interface AppOptions {
  db: Database
  log?: LoggerOptions
}

/** Builds the app without starting it, so a test can give it its own database. */
export function createApp({ db, log }: AppOptions) {
  const requests = logger(log)

  return Arcton({ prefix: '/api' })
    .use(requests)
    .use(openapi({ info: { title: 'Notes API', version: '1.0.0' } }))
    .get('/health', () => ({ status: 'ok' }))
    .use(authModule(db))
    .use(notesModule(db))
    .onError((err, ctx) => {
      if (err instanceof ValidationError) {
        ctx.response.status = err.status
        const issues = err.issues.map(({ message, path }) => ({
          message,
          path: path?.map(part => (typeof part === 'object' ? part.key : part))
        }))
        return { code: err.code, message: err.message, issues }
      }
      if (err instanceof HttpError) {
        ctx.response.status = err.status
        return { code: err.code, message: err.message }
      }
      // The details stay in the log.
      requests.logger.error('Unhandled error', { err })
      return { code: 'INTERNAL_SERVER_ERROR', message: 'Something went wrong' }
    })
}
