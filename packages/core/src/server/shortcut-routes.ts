import type { HttpMethod, RouteHandler } from '@arcton/contracts'
import { parse } from '../router/parse.ts'
import type { RouteNode } from '../router/tree.ts'

export interface ShortcutRoute {
  method: HttpMethod
  path: string
  handler: RouteHandler
}

interface Pattern {
  segments: string[]
  handlers: ReadonlyMap<HttpMethod, RouteHandler>
}

// ":" and "*" can't start a static segment, so a child's key tells its kind.
const isDynamic = (segment: string) => segment.startsWith(':')
const isWildcard = (segment: string) => segment.startsWith('*')

// In match.ts's order of precedence: static, then dynamic, then wildcard.
function collect(node: RouteNode, segments: string[], into: Pattern[]): void {
  if (node.handlers.size > 0) into.push({ segments, handlers: node.handlers })
  for (const [value, child] of node.static) {
    collect(child, [...segments, value], into)
  }
  if (node.dynamic) {
    collect(node.dynamic.node, [...segments, `:${node.dynamic.name}`], into)
  }
  if (node.wildcard) {
    collect(node.wildcard.node, [...segments, `*${node.wildcard.name}`], into)
  }
}

/** Whether some pathname matches both patterns. */
function overlap(a: string[], b: string[]): boolean {
  for (let i = 0; ; i++) {
    if (i === a.length || i === b.length) return a.length === b.length
    const left = a[i]!
    const right = b[i]!
    if (isWildcard(left) || isWildcard(right)) return true
    if (left !== right && !isDynamic(left) && !isDynamic(right)) return false
  }
}

/**
 * The routes a server's own static-then-dynamic router resolves exactly like
 * match.ts. A route is left out when an overlapping one that comes first can't
 * be a shortcut for the same method: match.ts may answer that request with the
 * other route, or with a 405.
 */
export function shortcutRoutes(
  root: RouteNode,
  websocketPaths: readonly string[]
): ShortcutRoute[] {
  const patterns: Pattern[] = []
  collect(root, [], patterns)

  const blockers: { segments: string[]; methods: Set<HttpMethod> }[] =
    websocketPaths.map(path => ({
      segments: parse(path).segments.map(segment =>
        segment.type === 'static' ? segment.value : `:${segment.name}`
      ),
      methods: new Set()
    }))
  const routes: ShortcutRoute[] = []

  for (const { segments, handlers } of patterns) {
    const methods = new Set<HttpMethod>()
    // Inside a static segment, ":" and "*" may be syntax to the other router.
    const portable = segments.every(segment => !/.[:*]/.test(segment))
    if (portable && !segments.some(isWildcard)) {
      const earlier = blockers.filter(other =>
        overlap(segments, other.segments)
      )
      for (const [method, handler] of handlers) {
        if (!earlier.every(other => other.methods.has(method))) continue
        methods.add(method)
        routes.push({ method, path: `/${segments.join('/')}`, handler })
      }
    }
    blockers.push({ segments, methods })
  }
  return routes
}
