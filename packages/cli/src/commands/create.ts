import { spawn } from 'node:child_process'
import { cpSync, existsSync, readdirSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import * as p from '@clack/prompts'
import gradient from 'gradient-string'
import pc from 'picocolors'

// Walks up to the nearest package.json — bundling changes this file's depth.
function findPackageRoot(startDir: string): string {
  let dir = startDir
  while (!existsSync(join(dir, 'package.json'))) {
    const parent = dirname(dir)
    if (parent === dir) {
      throw new Error(`Could not find package.json above ${startDir}`)
    }
    dir = parent
  }
  return dir
}

const RUNTIMES = ['bun', 'node'] as const
const PACKAGE_MANAGERS = ['bun', 'pnpm', 'npm'] as const
type Runtime = (typeof RUNTIMES)[number]
type PackageManager = (typeof PACKAGE_MANAGERS)[number]

const DEFAULT_NAME = 'my-arcton-app'

const PROJECT_NAME_PATTERN = /^[a-z0-9._][a-z0-9._-]*$/i

function isValidProjectName(name: string): boolean {
  return PROJECT_NAME_PATTERN.test(name)
}

const USAGE = `Create a new Arcton project.

Usage:
  arcton create [name] [options]
  bun create arcton [name] [options]

Arguments:
  name                  Project directory, or "." for the current one

Options:
  --runtime <runtime>   bun or node
  --pm <manager>        bun, pnpm or npm
  --install             Install the dependencies
  --no-install          Don't install them
  -y, --yes             Use the default for everything not given
  -h, --help            Show this help

It asks for whatever is missing. Without a terminal, it can't ask: give the
options, or --yes.`

interface CreateOptions {
  name?: string
  runtime?: Runtime
  packageManager?: PackageManager
  install?: boolean
  yes: boolean
  help: boolean
}

function oneOf<T extends string>(
  flag: string,
  value: string | undefined,
  allowed: readonly T[]
): T | undefined {
  if (value === undefined) return undefined
  const match = allowed.find(option => option === value)
  if (!match) {
    throw new Error(
      `${flag} must be one of ${allowed.join(', ')}, got "${value}".`
    )
  }
  return match
}

function parseCreateArgs(argv: string[]): CreateOptions {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      runtime: { type: 'string' },
      pm: { type: 'string' },
      install: { type: 'boolean' },
      'no-install': { type: 'boolean' },
      yes: { type: 'boolean', short: 'y' },
      help: { type: 'boolean', short: 'h' }
    }
  })
  if (positionals.length > 1) {
    throw new Error(`Expected one project name, got ${positionals.join(' ')}.`)
  }
  if (values.install && values['no-install']) {
    throw new Error('Use either --install or --no-install, not both.')
  }
  const name = positionals[0]
  if (name !== undefined && !isValidProjectName(name)) {
    throw new Error(
      `Invalid project name "${name}". Use only letters, numbers, dots, dashes and underscores, and don't start with a dash.`
    )
  }
  return {
    name,
    runtime: oneOf('--runtime', values.runtime, RUNTIMES),
    packageManager: oneOf('--pm', values.pm, PACKAGE_MANAGERS),
    install: values['no-install'] ? false : values.install,
    yes: values.yes ?? false,
    help: values.help ?? false
  }
}

function missingOptions(options: CreateOptions): string[] {
  const { name, runtime, packageManager, install } = options
  return [
    name === undefined && 'a project name',
    runtime === undefined && '--runtime',
    packageManager === undefined && '--pm',
    install === undefined && '--install or --no-install'
  ].filter(item => item !== false)
}

function orExit<T>(answer: T): Exclude<T, symbol> {
  if (p.isCancel(answer)) {
    p.cancel('Operation cancelled')
    process.exit(0)
  }
  return answer as Exclude<T, symbol>
}

const INSTALL_COMMAND: Record<PackageManager, string> = {
  bun: 'bun install',
  pnpm: 'pnpm install',
  npm: 'npm install'
}

const RUN_DEV_COMMAND: Record<PackageManager, string> = {
  bun: 'bun run dev',
  pnpm: 'pnpm run dev',
  npm: 'npm run dev'
}

// tsx needs esbuild's build script, and pnpm 12 fails the install until each
// one is allowed.
const PNPM_WORKSPACE = 'allowBuilds:\n  esbuild: true\n'

// The website's gold and aqua, darkened to read on light terminals too.
const GOLD = '#c27a1c'
const PEARL = '#84894f'
const AQUA = '#12998a'

function banner(): string {
  const line = '─'.repeat(12)
  if (!pc.isColorSupported) return `${line}  ARCTON  ${line}`
  const enter = gradient([GOLD, PEARL])(line)
  const leave = gradient([PEARL, AQUA])(line)
  return `${enter}  ${pc.bold('ARCTON')}  ${leave}`
}

// shell: true on Windows so npm/pnpm/bun's .cmd shims resolve.
function run(command: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ['ignore', 'ignore', 'pipe'],
      shell: process.platform === 'win32'
    })
    let stderr = ''
    child.stderr?.on('data', chunk => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('exit', code =>
      code === 0
        ? resolvePromise()
        : reject(
            new Error(stderr.trim() || `${command} exited with code ${code}`)
          )
    )
  })
}

// Resolves "latest" to a pinned version — pnpm has a confirmed bug with the literal string.
async function resolveLatestVersions(
  pkg: Record<string, unknown>
): Promise<void> {
  const lookups: Promise<void>[] = []

  for (const section of ['dependencies', 'devDependencies'] as const) {
    const deps = pkg[section] as Record<string, string> | undefined
    if (!deps) continue

    for (const [name, version] of Object.entries(deps)) {
      if (version !== 'latest') continue
      lookups.push(
        fetch(`https://registry.npmjs.org/${name}/latest`)
          .then(res => {
            if (!res.ok) {
              throw new Error(
                `Could not resolve the latest version of ${name} (HTTP ${res.status})`
              )
            }
            return res.json() as Promise<{ version: string }>
          })
          .then(data => {
            deps[name] = `^${data.version}`
          })
      )
    }
  }

  await Promise.all(lookups)
}

// An animation is noise in a log: without a terminal, only the result.
function progress(interactive: boolean) {
  if (interactive) return p.spinner()
  return {
    start() {},
    stop: (message: string) => p.log.success(message),
    error: (message: string) => p.log.error(message)
  }
}

export async function runCreate(argv: string[]): Promise<void> {
  let options: CreateOptions
  try {
    options = parseCreateArgs(argv)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    console.error('Run with --help to see the options.')
    process.exit(1)
  }

  if (options.help) {
    console.log(USAGE)
    return
  }

  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY)
  if (!interactive && !options.yes) {
    const missing = missingOptions(options)
    if (missing.length > 0) {
      console.error(
        `There is no terminal to ask in. Give ${missing.join(', ')}, or --yes for the defaults.`
      )
      process.exit(1)
    }
  }

  console.log()
  console.log(banner())
  console.log()

  p.intro('Create a new project')

  let projectName = options.name
  if (projectName === undefined && options.yes) projectName = DEFAULT_NAME
  if (projectName === undefined) {
    projectName = orExit(
      await p.text({
        message: 'What is your project named?',
        placeholder: DEFAULT_NAME,
        defaultValue: DEFAULT_NAME,
        validate(value) {
          if (!isValidProjectName(value || DEFAULT_NAME)) {
            return "Use only letters, numbers, dots, dashes and underscores, and don't start with a dash"
          }
        }
      })
    )
  }

  let { runtime } = options
  if (runtime === undefined && options.yes) runtime = 'bun'
  if (runtime === undefined) {
    runtime = orExit(
      await p.select<Runtime>({
        message: 'Runtime',
        options: [
          { value: 'bun', label: 'Bun' },
          { value: 'node', label: 'Node.js' }
        ]
      })
    )
  }

  let { packageManager } = options
  const defaultManager = runtime === 'bun' ? 'bun' : 'npm'
  if (packageManager === undefined && options.yes) {
    packageManager = defaultManager
  }
  if (packageManager === undefined) {
    packageManager = orExit(
      await p.select<PackageManager>({
        message: 'Package manager',
        options: PACKAGE_MANAGERS.map(value => ({ value, label: value })),
        initialValue: defaultManager
      })
    )
  }

  const cwd = process.cwd()
  const targetDir = resolve(cwd, projectName)

  if (targetDir !== cwd && !targetDir.startsWith(cwd + sep)) {
    p.cancel(`Refusing to create project outside of ${cwd}`)
    process.exit(1)
  }

  const projectDirName = basename(targetDir)

  if (existsSync(targetDir) && readdirSync(targetDir).length > 0) {
    if (!interactive || options.yes) {
      p.cancel(`${projectDirName} already exists and is not empty.`)
      process.exit(1)
    }
    const overwrite = await p.confirm({
      message: `${pc.yellow(projectDirName)} already exists and is not empty. Overwrite?`,
      initialValue: false
    })

    if (p.isCancel(overwrite) || !overwrite) {
      p.cancel('Operation cancelled')
      process.exit(0)
    }
  }

  const packageRoot = findPackageRoot(dirname(fileURLToPath(import.meta.url)))
  const templateDir = join(packageRoot, 'template', runtime)

  const scaffoldSpinner = progress(interactive)
  scaffoldSpinner.start('Creating project')

  try {
    cpSync(templateDir, targetDir, { recursive: true })

    const pkgPath = `${targetDir}/package.json`
    const pkg = JSON.parse(await readFile(pkgPath, 'utf8'))
    pkg.name = projectDirName
    await resolveLatestVersions(pkg)
    await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`)
    if (runtime === 'node' && packageManager === 'pnpm') {
      await writeFile(join(targetDir, 'pnpm-workspace.yaml'), PNPM_WORKSPACE)
    }

    scaffoldSpinner.stop('Project created')
  } catch (error) {
    scaffoldSpinner.error('Failed to create project')
    p.cancel(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }

  let shouldInstall = options.install ?? (options.yes ? true : undefined)
  if (shouldInstall === undefined) {
    const answer = await p.confirm({
      message: 'Install dependencies now?',
      initialValue: true
    })
    shouldInstall = answer === true
  }

  let installed = false

  if (shouldInstall) {
    const installSpinner = progress(interactive)
    installSpinner.start('Installing dependencies')

    try {
      const [command, ...args] = INSTALL_COMMAND[packageManager].split(' ')
      await run(command as string, args, targetDir)
      installSpinner.stop('Dependencies installed')
      installed = true
    } catch (error) {
      installSpinner.error('Failed to install dependencies')
      p.log.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    }
  }

  const isCurrentDir = targetDir === process.cwd()
  const steps = [
    !isCurrentDir && `cd ${projectDirName}`,
    !installed && INSTALL_COMMAND[packageManager],
    RUN_DEV_COMMAND[packageManager]
  ].filter(Boolean)

  p.outro(
    `Next steps:\n\n${steps.map(step => pc.cyan(`  ${step}`)).join('\n')}`
  )
}
