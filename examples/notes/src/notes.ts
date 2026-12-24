import type { Database } from 'bun:sqlite'
import { Arcton, Http } from '@arcton/core'
import * as z from 'zod'
import { signedIn } from './sessions.ts'

const NoteInput = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().max(10_000).default('')
})
const Note = z.object({ id: z.number(), title: z.string(), body: z.string() })
const NoteId = z.object({ id: z.coerce.number().int().positive() })
const Page = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  after: z.coerce.number().int().min(0).default(0)
})

type Note = z.infer<typeof Note>

export function notesModule(db: Database) {
  // Every query filters by user_id: someone else's note is a 404, the same as
  // one that doesn't exist.
  return Arcton({ prefix: '/notes' })
    .provide(signedIn(db))
    .get('/', {
      query: Page,
      response: z.object({ notes: z.array(Note), next: z.number().nullable() }),
      detail: { summary: 'List your notes', tags: ['Notes'] },
      handler: ctx => {
        const { limit, after } = ctx.query
        const notes = db
          .query<Note, [number, number, number]>(
            `SELECT id, title, body FROM notes
             WHERE user_id = ? AND id > ? ORDER BY id LIMIT ?`
          )
          .all(ctx.user.id, after, limit)
        const next = notes.length === limit ? (notes.at(-1)?.id ?? null) : null
        return { notes, next }
      }
    })
    .post('/', {
      body: NoteInput,
      response: { 201: Note },
      detail: { summary: 'Create a note', tags: ['Notes'] },
      handler: ctx => {
        const note = db
          .query<Note, [number, string, string]>(
            `INSERT INTO notes (user_id, title, body) VALUES (?, ?, ?)
             RETURNING id, title, body`
          )
          .get(ctx.user.id, ctx.body.title, ctx.body.body)
        if (!note) throw Http.InternalServerError()
        ctx.response.status = 201
        ctx.response.headers.set('Location', `/api/notes/${note.id}`)
        return note
      }
    })
    .get('/:id', {
      params: NoteId,
      response: Note,
      detail: { summary: 'Read a note', tags: ['Notes'] },
      handler: ctx => {
        const note = db
          .query<Note, [number, number]>(
            'SELECT id, title, body FROM notes WHERE id = ? AND user_id = ?'
          )
          .get(ctx.params.id, ctx.user.id)
        if (!note) throw Http.NotFound('Note not found')
        return note
      }
    })
    .put('/:id', {
      params: NoteId,
      body: NoteInput,
      response: Note,
      detail: { summary: 'Replace a note', tags: ['Notes'] },
      handler: ctx => {
        const note = db
          .query<Note, [string, string, number, number]>(
            `UPDATE notes SET title = ?, body = ? WHERE id = ? AND user_id = ?
             RETURNING id, title, body`
          )
          .get(ctx.body.title, ctx.body.body, ctx.params.id, ctx.user.id)
        if (!note) throw Http.NotFound('Note not found')
        return note
      }
    })
    .delete('/:id', {
      params: NoteId,
      response: { 204: z.undefined() },
      detail: { summary: 'Delete a note', tags: ['Notes'] },
      handler: ctx => {
        const { changes } = db
          .query('DELETE FROM notes WHERE id = ? AND user_id = ?')
          .run(ctx.params.id, ctx.user.id)
        if (changes === 0) throw Http.NotFound('Note not found')
        ctx.response.status = 204
      }
    })
}
