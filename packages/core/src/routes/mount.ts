import type { RouteHandler } from '@arcton/contracts'
import { compilePipeline } from '../pipeline/compile.ts'
import { graftTree } from '../router/tree.ts'
import { bodyLimitOf, type RouteRegistry, setBodyLimit } from './registry.ts'
import { joinPrefix, matchesScope } from './scope.ts'

// A module is grafted whole, with no single path to test a scope against, so
// the parent's scoped middleware never reaches it. Silent, that would leave
// e.g. an auth scope over a module's prefix open.
function warnAboutSkippedScopes(
  parent: RouteRegistry,
  mounted: RouteRegistry
): void {
  for (const step of parent.steps) {
    if (step.kind !== 'use' || step.scope === undefined) continue
    const scope = step.scope
    if (mounted.records.some(record => matchesScope(record.path, scope))) {
      console.warn(
        `Arcton: use('${scope}', ...) does not apply to the routes of the ` +
          `module mounted here — register it on the module instead.`
      )
    }
  }
}

/** Copies `mounted`'s routes into `parent`; `mounted` is left untouched. */
export function mountRegistry(
  parent: RouteRegistry,
  mounted: RouteRegistry
): void {
  const steps = parent.steps.filter(
    step => step.kind !== 'use' || step.scope === undefined
  )
  const wrap = (handler: RouteHandler): RouteHandler => {
    if (steps.length === 0) return handler
    const wrapped = compilePipeline(steps, handler, parent.parsers)
    const limit = bodyLimitOf(handler)
    if (limit !== undefined) setBodyLimit(wrapped, limit)
    return wrapped
  }
  parent.largestBodyLimit = Math.max(
    parent.largestBodyLimit,
    mounted.largestBodyLimit
  )

  graftTree(
    parent.router.root,
    mounted.router.root,
    parent.prefixSegments,
    wrap
  )
  warnAboutSkippedScopes(parent, mounted)

  // The module's own prefix is already part of these paths.
  for (const record of mounted.records) {
    parent.records.push({
      ...record,
      path: joinPrefix(parent.prefix, record.path)
    })
  }
  for (const route of mounted.websocketRoutes) {
    parent.websocketRoutes.push({
      path: joinPrefix(parent.prefix, route.path),
      handler: route.handler
    })
  }
}
