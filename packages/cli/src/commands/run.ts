import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const LOCKFILES = [
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['package-lock.json', 'npm']
] as const

function detectPackageManager(cwd: string): string {
  const found = LOCKFILES.find(([file]) => existsSync(join(cwd, file)))
  if (found) return found[1]
  const agent = process.env.npm_config_user_agent?.split('/')[0]
  return agent && ['bun', 'pnpm', 'yarn'].includes(agent) ? agent : 'npm'
}

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

export async function runScript(
  script: 'dev' | 'start',
  args: string[]
): Promise<void> {
  const cwd = process.cwd()
  const pkgPath = join(cwd, 'package.json')
  if (!existsSync(pkgPath)) {
    fail(`No package.json in ${cwd}. Run this from your project directory.`)
  }

  let command: unknown
  try {
    command = JSON.parse(readFileSync(pkgPath, 'utf8')).scripts?.[script]
  } catch {
    fail(`Could not read ${pkgPath}: it is not valid JSON.`)
  }
  if (typeof command !== 'string') {
    fail(`Your package.json has no "${script}" script.`)
  }
  // The script would call this command again, forever.
  if (process.env.npm_lifecycle_event === script) {
    fail(`The "${script}" script can't run "arcton ${script}": it runs itself.`)
  }

  const packageManager = detectPackageManager(cwd)
  const separator = packageManager === 'npm' && args.length > 0 ? ['--'] : []
  const child = spawn(packageManager, ['run', script, ...separator, ...args], {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32'
  })

  // Ctrl+C already reaches the child, which decides when to stop.
  process.on('SIGINT', () => {})
  process.on('SIGTERM', () => child.kill('SIGTERM'))

  process.exitCode = await new Promise<number>(resolve => {
    child.on('error', error => {
      console.error(`Could not run ${packageManager}: ${error.message}`)
      resolve(1)
    })
    child.on('exit', code => resolve(code ?? 1))
  })
}
