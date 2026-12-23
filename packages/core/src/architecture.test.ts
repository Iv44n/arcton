import { expect, test } from 'bun:test'
import { dirname, join } from 'node:path'

// The layers each folder may import from, itself aside.
const ALLOWED: Record<string, readonly string[]> = {
  utils: [],
  http: ['utils'],
  router: ['http', 'utils'],
  pipeline: ['http', 'utils'],
  routes: ['pipeline', 'router', 'http', 'utils'],
  server: ['routes', 'pipeline', 'router', 'http', 'utils'],
  app: ['server', 'routes', 'pipeline', 'router', 'http', 'utils']
}

const IMPORT = /(?:from|import)\s+'(\.{1,2}\/[^']+)'/g

async function relativeImports() {
  const imports: { file: string; specifier: string; target: string }[] = []
  for (const file of new Bun.Glob('*/**/*.ts').scanSync(import.meta.dir)) {
    if (/\.test(-d)?\.ts$|^(integration|test-support)\//.test(file)) continue
    const source = await Bun.file(join(import.meta.dir, file)).text()
    for (const [, specifier = ''] of source.matchAll(IMPORT)) {
      const target = join(dirname(file), specifier)
      imports.push({ file, specifier, target })
    }
  }
  return imports
}

test('every folder only imports from the layers below it', async () => {
  const violations = (await relativeImports())
    .filter(({ file, target }) => {
      if (target.startsWith('..')) return false
      const from = file.split('/')[0]!
      const to = target.split('/')[0]!
      return from !== to && !ALLOWED[from]?.includes(to)
    })
    .map(({ file, target }) => `${file} → ${target}`)

  expect(violations).toEqual([])
})

test('relative imports carry an extension, which NodeNext needs to resolve the published types', async () => {
  const imports = await relativeImports()

  expect(imports.length).toBeGreaterThan(0)
  expect(
    imports.filter(({ specifier }) => !/\.(ts|json)$/.test(specifier))
  ).toEqual([])
})
