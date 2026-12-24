import { createApp } from './app.ts'
import { openDatabase } from './database.ts'

const { DATABASE_PATH = 'notes.sqlite', PORT = '3000' } = process.env

const app = createApp({
  db: openDatabase(DATABASE_PATH),
  log: { pretty: process.env.NODE_ENV !== 'production' }
})

app.listen({ port: Number(PORT) })
