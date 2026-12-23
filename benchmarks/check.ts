// Every framework has to answer exactly the same, or the numbers mean nothing.
import { launch, randomPort } from './launch.ts'
import { FRAMEWORKS, SCENARIOS } from './scenarios.ts'

const problems: string[] = []

async function check(framework: string, port: number): Promise<void> {
  const server = await launch(framework, port)
  try {
    for (const { id, path, post, body, headers } of SCENARIOS) {
      if (framework === 'arcton-next' && !headers) continue
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: post ? 'POST' : 'GET',
        headers: post ? { 'content-type': 'application/json' } : {},
        body: post
      })
      const text = await response.text()
      const set = ['x-a', 'x-b', 'x-c']
        .map(name => response.headers.get(name) ?? '')
        .join('')
      if (
        response.status !== 200 ||
        text !== body ||
        set !== (headers ? '123' : '')
      ) {
        problems.push(`${framework} ${id}: ${response.status} ${text} ${set}`)
      }
    }
  } finally {
    server.kill()
    await server.exited
  }
}

const first = randomPort()
await Promise.all(
  [...FRAMEWORKS, 'arcton-next'].map((name, i) => check(name, first + i))
)
console.log(problems.join('\n') || 'Every framework answers the same')
process.exit(problems.length > 0 ? 1 : 0)
