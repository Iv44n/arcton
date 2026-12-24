import { nodeAdapter } from '../index.ts'

const server = nodeAdapter.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch: () => new Response('ok'),
  websocket: [
    {
      path: '/drain',
      handler: {
        open: ws => ws.send(new Uint8Array(8 * 1024 * 1024)),
        message() {},
        drain: ws => ws.send('drained')
      }
    }
  ]
})

// Read before anything is awaited, and printed once the server answers there.
const line = `${process.release.name} ${server.port} ${server.url}`
await fetch(server.url)
console.log(line)
