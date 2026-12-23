// Matching algorithm: priority-ordered recursive descent with backtracking.
//
// Priority per node is static → dynamic → wildcard, implemented as
// three ordered checks — each slot on RouteNode already encodes its own
// priority, so no explicit sort is needed.
//
// Terminal handling:
//   - handlers has this method         → matched, no backtrack.
//   - handlers non-empty, wrong method → methodNotAllowed, NO backtrack
//     (the most specific pattern that reaches terminal decides).
//   - no handlers at all (intermediate node) → null, backtrack.
//
// Backtracking undoes only the params it added for the abandoned branch
// — for both dynamic and wildcard.

import type { HttpMethod, MatchResult, RouteParams } from '@arcton/contracts'
import type { RouteNode } from './tree'

// decodeURIComponent throws on malformed percent-escapes (e.g. "%zz"); the
// raw segment is kept as a fallback instead of propagating the error.
function decode(segment: string): string {
  // decodeURIComponent is the identity on a string with no "%".
  if (!segment.includes('%')) return segment
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

function matchNode(
  node: RouteNode,
  segments: string[],
  idx: number,
  method: HttpMethod,
  params: RouteParams
): MatchResult | null {
  if (idx === segments.length) {
    const handler = node.handlers.get(method)
    if (handler) {
      return { matched: true, handler, params }
    }
    if (node.handlers.size > 0) {
      return { methodNotAllowed: true, allowed: [...node.handlers.keys()] }
    }
    return null
  }

  // idx < segments.length is guaranteed by the check above; the guard below
  // only satisfies noUncheckedIndexedAccess.
  const seg = segments[idx]
  if (seg === undefined) return null

  const staticNode = node.static.get(seg)
  if (staticNode) {
    const result = matchNode(staticNode, segments, idx + 1, method, params)
    if (result !== null) return result
  }

  if (node.dynamic) {
    const { node: dynamicNode, name } = node.dynamic
    params[name] = decode(seg)
    const result = matchNode(dynamicNode, segments, idx + 1, method, params)
    if (result !== null) return result
    delete params[name]
  }

  if (node.wildcard) {
    const { node: wildcardNode, name } = node.wildcard
    params[name] = segments.slice(idx).map(decode).join('/')
    const handler = wildcardNode.handlers.get(method)
    if (handler) {
      return { matched: true, handler, params }
    }
    if (wildcardNode.handlers.size > 0) {
      return {
        methodNotAllowed: true,
        allowed: [...wildcardNode.handlers.keys()]
      }
    }
    delete params[name]
  }

  return null
}

// Discards every empty segment — trailing slash AND interior "//" collapse.
// Not decoded here: only the values captured into params are decoded, after
// matching.
function segmentPathname(pathname: string): string[] {
  const segments: string[] = []
  let start = 0
  while (start < pathname.length) {
    let end = pathname.indexOf('/', start)
    if (end === -1) end = pathname.length
    if (end > start) segments.push(pathname.slice(start, end))
    start = end + 1
  }
  return segments
}

export function match(
  root: RouteNode,
  pathname: string,
  method: HttpMethod
): MatchResult {
  const segments = segmentPathname(pathname)
  const result = matchNode(root, segments, 0, method, {})
  return result ?? { notFound: true }
}

// request.url is always a serialized absolute URL (the Request constructor
// rejects relative ones, and the runtime has already resolved "..", "\\" and
// non-ASCII), so the pathname is the slice from the first "/" after the
// authority up to the first "?" or "#" — no second URL parse per request.
// Anything not shaped like "scheme://authority..." falls back to URL, resolved
// against a placeholder base so a relative url still routes instead of throwing.
export function pathnameOf(url: string): string {
  const schemeEnd = url.indexOf('://')
  if (schemeEnd > 0 && !/[/?#]/.test(url.slice(0, schemeEnd))) {
    let start = schemeEnd + 3
    while (start < url.length) {
      const c = url.charCodeAt(start)
      if (c === 47 || c === 63 || c === 35) break // "/", "?", "#"
      start++
    }
    if (start === url.length || url.charCodeAt(start) !== 47) return '/'
    let end = start + 1
    while (end < url.length) {
      const c = url.charCodeAt(end)
      if (c === 63 || c === 35) break
      end++
    }
    return url.slice(start, end)
  }
  return new URL(url, 'http://localhost').pathname
}

// The raw text between the first "?" and the fragment ('' if there is none);
// parsed only if ctx.query is actually read. A "?" after a "#" belongs to the
// fragment.
export function queryOf(url: string): string {
  const q = url.indexOf('?')
  if (q === -1) return ''
  const hash = url.indexOf('#')
  if (hash !== -1 && hash < q) return ''
  return hash === -1 ? url.slice(q + 1) : url.slice(q + 1, hash)
}

// URLSearchParams(string) drops one leading "?", but the URL's own query keeps
// it as part of the first name ("/p??a=1" has the key "?a"). Re-add it in that
// case so the parse matches new URL(u).searchParams and a proxy filtering args
// by name sees the same keys we do.
export function parseQuery(search: string): Record<string, string> {
  if (search.charCodeAt(0) === 63) search = '?' + search
  return Object.fromEntries(new URLSearchParams(search))
}
