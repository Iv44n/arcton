/** Starts one framework's server and waits until it answers. */
export async function launch(
  framework: string,
  port: number,
  prefix: string[] = []
) {
  const server = Bun.spawn([...prefix, 'bun', 'server.ts'], {
    cwd: import.meta.dir,
    env: {
      ...process.env,
      FRAMEWORK: framework,
      PORT: String(port),
      NODE_ENV: 'production'
    },
    stdout: 'ignore',
    stderr: 'inherit'
  })
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) break
    try {
      await fetch(`http://127.0.0.1:${port}/text`)
      return server
    } catch {
      await Bun.sleep(50)
    }
  }
  server.kill()
  throw new Error(`${framework} did not start`)
}

export function randomPort(): number {
  return 20_000 + Math.floor(Math.random() * 30_000)
}
