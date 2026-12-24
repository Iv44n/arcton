import { parse } from '../router/parse.ts'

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

// `undefined` and `'/'` both collapse to `''`, and `/api/` means `/api`: joined
// as is, its routes would become `/api//users`.
export function normalizePrefix(prefix?: string): string {
  if (!prefix || prefix === '/') return ''
  assertStaticPath(prefix, 'Prefix')
  return prefix.replace(/\/$/, '')
}

export function joinPrefix(prefix: string, path: string): string {
  if (!prefix) return path
  return path === '/' ? prefix : `${prefix}${path}`
}
