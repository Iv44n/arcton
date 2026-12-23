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

// Empty segments are skipped: "/a//b/" matches "/a/b".
function segmentStart(pathname: string, from: number): number {
  while (pathname.charCodeAt(from) === 47) from++ // "/"
  return from
}

function segmentEnd(pathname: string, start: number): number {
  const slash = pathname.indexOf('/', start)
  return slash === -1 ? pathname.length : slash
}

function decodeRest(pathname: string, start: number): string {
  const segments: string[] = []
  while (start < pathname.length) {
    const end = segmentEnd(pathname, start)
    segments.push(decode(pathname.slice(start, end)))
    start = segmentStart(pathname, end)
  }
  return segments.join('/')
}

function resolveHandler(
  node: RouteNode,
  method: HttpMethod,
  params: RouteParams
): MatchResult | null {
  const handler = node.handlers.get(method)
  if (handler) return { matched: true, handler, params }
  if (node.handlers.size > 0) {
    return { methodNotAllowed: true, allowed: [...node.handlers.keys()] }
  }
  return null
}

function matchNode(
  node: RouteNode,
  pathname: string,
  from: number,
  method: HttpMethod,
  params: RouteParams
): MatchResult | null {
  const start = segmentStart(pathname, from)
  if (start === pathname.length) return resolveHandler(node, method, params)

  const end = segmentEnd(pathname, start)
  const segment = pathname.slice(start, end)

  const staticNode = node.static.get(segment)
  if (staticNode) {
    const result = matchNode(staticNode, pathname, end, method, params)
    if (result !== null) return result
  }

  if (node.dynamic) {
    const { node: dynamicNode, name } = node.dynamic
    params[name] = decode(segment)
    const result = matchNode(dynamicNode, pathname, end, method, params)
    if (result !== null) return result
    delete params[name]
  }

  if (node.wildcard) {
    const { node: wildcardNode, name } = node.wildcard
    params[name] = decodeRest(pathname, start)
    const result = resolveHandler(wildcardNode, method, params)
    if (result !== null) return result
    delete params[name]
  }

  return null
}

export function match(
  root: RouteNode,
  pathname: string,
  method: HttpMethod
): MatchResult {
  return matchNode(root, pathname, 0, method, {}) ?? { notFound: true }
}
