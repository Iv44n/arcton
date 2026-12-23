import { parse } from '../router/parse.ts'

// A scope or prefix must be a static path (reusing parse()'s own
// leading-slash/no-"//" validation) — dynamic/wildcard segments would turn
// matchesScope into a second matching system instead of a plain string
// relation between two paths.
export function assertStaticPath(value: string, label: string): void {
  const { segments } = parse(value)
  if (segments.some(segment => segment.type !== 'static')) {
    throw new Error(
      `${label} "${value}" must be a static path — dynamic/wildcard segments ` +
        `aren't supported (e.g. app.use('/api', mw), not app.use('/api/:id', mw))`
    )
  }
}

export function matchesScope(path: string, scope: string): boolean {
  const base = scope.replace(/\/+$/, '')
  return base === '' || path === base || path.startsWith(`${base}/`)
}

// `undefined` and `'/'` both collapse to `''` — one case downstream instead
// of two.
export function normalizePrefix(prefix?: string): string {
  if (!prefix || prefix === '/') return ''
  assertStaticPath(prefix, 'Prefix')
  return prefix
}

// `prefix` is already normalized (never `undefined`, never just `'/'`), so
// the only case to special-case is `path === '/'` itself — otherwise the
// prefix would grow a trailing slash (`/api` + `/` → `/api/`, not `/api`).
export function joinPrefix(prefix: string, path: string): string {
  if (!prefix) return path
  return path === '/' ? prefix : `${prefix}${path}`
}
