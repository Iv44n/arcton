#!/usr/bin/env node
import { runCreate } from './commands/create.ts'
import { runScript } from './commands/run.ts'

const USAGE = `Usage: arcton <command>

Commands:
  create [name]  Create a new project (see arcton create --help)
  dev            Run the "dev" script of the project in this directory
  start          Run the "start" script of the project in this directory

Options:
  -h, --help     Show this help`

const [command, ...rest] = process.argv.slice(2)

switch (command) {
  case 'create':
    await runCreate(rest)
    break
  case 'dev':
  case 'start':
    await runScript(command, rest)
    break
  case undefined:
  case 'help':
  case '-h':
  case '--help':
    console.log(USAGE)
    break
  default:
    console.error(`Unknown command "${command}".\n\n${USAGE}`)
    process.exitCode = 1
}
