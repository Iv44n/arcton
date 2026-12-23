// Static → dynamic → wildcard, with backtracking. A terminal node that has
// handlers but not this method decides a 405 without backtracking.

import type { HttpMethod, MatchResult, RouteParams } from '@arcton/contracts'
import type { RouteNode } from './tree.ts'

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

// Empty segments are dropped: "/a//b/" matches "/a/b".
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
