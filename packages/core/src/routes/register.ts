import type { HttpMethod, Middleware } from '@arcton/contracts'
import { assertBodyLimit } from '../http/body-limit.ts'
import { compilePipeline } from '../pipeline/compile.ts'
import type { Step } from '../pipeline/step.ts'
import { type RouteContract, toRouteDefinition } from './options.ts'
import { type RouteRegistry, setBodyLimit } from './registry.ts'
import { joinPrefix, matchesScope } from './scope.ts'

// `response`/`detail` only describe the route, so they add no step.
function validationSteps(contract: RouteContract | undefined): Step[] {
  if (!contract) return []
  const { params, query, body, bodyContent, bodyOptional } = contract
  if (!(params || query || body || bodyContent)) return []
  return [{ kind: 'validate', params, query, body, bodyContent, bodyOptional }]
}

// The steps are snapshotted here: a route only runs the use()/provide()
// calls registered before it. Scopes compare against the path as written,
// without the prefix.
function stepsFor(
  registry: RouteRegistry,
  path: string,
  contract: RouteContract | undefined,
  middleware: Middleware[]
): Step[] {
  return [
    ...registry.steps.filter(
      step =>
        step.kind !== 'use' ||
        step.scope === undefined ||
        matchesScope(path, step.scope)
    ),
    ...validationSteps(contract),
    ...middleware.map((fn): Step => ({ kind: 'use', fn }))
  ]
}

export function registerRoute(
  registry: RouteRegistry,
  method: HttpMethod | readonly HttpMethod[],
  path: string,
  args: unknown[]
): void {
  const methods = typeof method === 'string' ? [method] : method
  const label = `${typeof method === 'string' ? method : 'ALL'} "${path}"`
  const { middleware, handler, contract, maxBodySize } = toRouteDefinition(
    args,
    label
  )

  const composed = compilePipeline(
    stepsFor(registry, path, contract, middleware),
    handler,
    registry.parsers
  )
  const finalPath = joinPrefix(registry.prefix, path)
  if (maxBodySize !== undefined) assertBodyLimit(maxBodySize, finalPath)

  // Everything below runs only once the tree accepted the route.
  registry.router.insert(methods, finalPath, composed)
  if (maxBodySize !== undefined) {
    setBodyLimit(composed, maxBodySize)
    registry.largestBodyLimit = Math.max(registry.largestBodyLimit, maxBodySize)
  }
  for (const m of methods) {
    registry.records.push({ method: m, path: finalPath, ...contract })
  }
}
