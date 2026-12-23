// bun run.ts [--rounds 5] [--seconds 0.5] [--out results.json]
//
// Server CPU time per request, which is what decides how much traffic a core
// can take and is far less noisy than latency on a shared machine. The server
// runs pinned to one core and the load generator to others. Rounds are
// interleaved, so a slow moment of the machine hits every framework alike, and
// every route is warmed up before any is measured.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { launch, randomPort } from './launch.ts'
import { FRAMEWORKS, SCENARIOS, type Scenario } from './scenarios.ts'

function option(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`)
  return at < 0 ? fallback : process.argv[at + 1]!
}

const rounds = Number(option('rounds', '5'))
const seconds = option('seconds', '0.5')
const out = option('out', '')
const SERVER_CORE = option('server-core', '2')
const LOAD_CORES = option('load-cores', '6-11')
const names = [...FRAMEWORKS, 'arcton-next']

const load = join(import.meta.dir, 'load')
if (!(await Bun.file(load).exists())) {
  await Bun.$`gcc -O2 -o ${load} ${join(import.meta.dir, 'load.c')}`
}

const requestFile = (id: string) => `/tmp/arcton-benchmark-${id}.txt`
for (const { id, path, post } of SCENARIOS) {
  const lines = [
    `${post ? 'POST' : 'GET'} ${path} HTTP/1.1`,
    'Host: localhost',
    'User-Agent: benchmark',
    'Accept: */*'
  ]
  if (post) {
    lines.push('Content-Type: application/json')
    lines.push(`Content-Length: ${post.length}`)
  }
  await Bun.write(requestFile(id), `${lines.join('\r\n')}\r\n\r\n${post ?? ''}`)
}

function cpuNanoseconds(pid: number): number {
  let total = 0
  for (const thread of readdirSync(`/proc/${pid}/task`)) {
    try {
      const stat = readFileSync(`/proc/${pid}/task/${thread}/schedstat`, 'utf8')
      total += Number(stat.split(' ')[0])
    } catch {
      // The thread has ended.
    }
  }
  return total
}

async function hit(
  port: number,
  id: string,
  time: string,
  pipelined = 1
): Promise<number> {
  const output =
    await Bun.$`taskset -c ${LOAD_CORES} ${load} ${port} 64 ${time} ${requestFile(id)} ${pipelined}`.text()
  const [ok = 0, failed = 0] = output.split(' ').map(Number)
  if (failed > 0) throw new Error(`${id}: ${failed} responses were not a 200`)
  return ok
}

const samples: Record<string, Record<string, number[]>> = {}

async function measure(name: string, port: number): Promise<void> {
  const only: Scenario[] =
    name === 'arcton-next' ? SCENARIOS.filter(s => s.headers) : SCENARIOS
  const server = await launch(name, port, ['taskset', '-c', SERVER_CORE])
  try {
    for (let pass = 0; pass < 2; pass++) {
      for (const { id } of only) await hit(port, id, '0.5')
    }
    for (const { id } of only) {
      await hit(port, id, '0.2')
      const before = cpuNanoseconds(server.pid)
      const requests = await hit(port, id, seconds)
      const used = cpuNanoseconds(server.pid) - before
      const results = (samples[name] ??= {})
      ;(results[id] ??= []).push(used / requests / 1000)
    }
  } finally {
    server.kill()
    await server.exited
  }
}

let port = randomPort()
for (let round = 0; round < rounds; round++) {
  for (let i = 0; i < names.length; i++) {
    await measure(names[(i + round) % names.length]!, port++)
  }
  console.error(`round ${round + 1}/${rounds}`)
}

function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2
}

const { dependencies } = await Bun.file(
  join(import.meta.dir, 'package.json')
).json()
const core = await Bun.file(
  join(import.meta.dir, '../packages/core/package.json')
).json()

const result = {
  date: new Date().toISOString().slice(0, 10),
  bun: Bun.version,
  rounds,
  versions: { arcton: core.version, ...dependencies },
  microseconds: Object.fromEntries(
    names.map(name => [
      name,
      Object.fromEntries(
        Object.entries(samples[name]!).map(([id, values]) => [
          id,
          Number(median(values).toFixed(2))
        ])
      )
    ])
  )
}

const ids = SCENARIOS.map(scenario => scenario.id)
console.log(`| µs of CPU per request | ${ids.join(' | ')} |`)
console.log(`|---|${ids.map(() => '---').join('|')}|`)
for (const name of names) {
  const cells = ids.map(id => result.microseconds[name]![id]?.toFixed(2) ?? '')
  console.log(`| ${name} | ${cells.join(' | ')} |`)
}
const wins = ids.map(id => {
  const own = samples.arcton![id]!
  return `${own.filter((v, i) => v < samples.elysia![id]![i]!).length}/${rounds}`
})
console.log(`| rounds won against elysia | ${wins.join(' | ')} |`)

if (out) await Bun.write(out, `${JSON.stringify(result, null, 2)}\n`)
