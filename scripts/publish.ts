import { $, Glob } from 'bun'
import { tmpdir } from 'node:os'

type Manifest = {
  name: string
  version: string
  private?: boolean
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}

const dryRun = process.argv.includes('--dry-run')
const outDir = `${tmpdir()}/arcton-pack`
const { workspaces } = await Bun.file('package.json').json()

const packages = new Map<string, { dir: string; manifest: Manifest }>()
for (const pattern of workspaces as string[]) {
  for (const path of new Glob(`${pattern}/package.json`).scanSync()) {
    const manifest: Manifest = await Bun.file(path).json()
    if (!manifest.private) {
      packages.set(manifest.name, {
        dir: path.slice(0, -'/package.json'.length),
        manifest
      })
    }
  }
}

const ordered: string[] = []
const visiting = new Set<string>()
const visit = (name: string) => {
  if (ordered.includes(name) || visiting.has(name)) return
  visiting.add(name)
  const { manifest } = packages.get(name)!
  const deps = {
    ...manifest.dependencies,
    ...manifest.peerDependencies,
    ...manifest.optionalDependencies
  }
  for (const dep of Object.keys(deps)) if (packages.has(dep)) visit(dep)
  ordered.push(name)
}
for (const name of packages.keys()) visit(name)

const isPublished = async ({ name, version }: Manifest) => {
  const res = await fetch(`https://registry.npmjs.org/${name}/${version}`)
  if (res.status === 404) return false
  if (res.ok) return true
  throw new Error(`registry answered ${res.status} for ${name}@${version}`)
}

for (const name of ordered) {
  const { dir, manifest } = packages.get(name)!
  const id = `${name}@${manifest.version}`
  if (await isPublished(manifest)) {
    console.log(`skip ${id}`)
    continue
  }
  const tarball = (
    await $`bun pm pack --destination ${outDir} --quiet`.cwd(dir).text()
  ).trim()
  await $`npm publish ${tarball} ${dryRun ? ['--dry-run'] : []}`
  console.log(`${dryRun ? 'would publish' : 'published'} ${id}`)
}
