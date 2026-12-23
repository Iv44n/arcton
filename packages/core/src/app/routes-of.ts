import type { RouteRecord } from '@arcton/contracts'
import { registryOf } from './internal.ts'
import type { ArctonApp } from './types.ts'

/**
 * Every route registered on `app`, in registration order, with the schemas
 * and metadata each one declared and its final (prefixed) path. Routes
 * mounted from a module are included; `ws()` routes are not, having no
 * contract to describe.
 *
 * The read-only view of what would otherwise be private state — enough for
 * `@arcton/openapi` and anything else that documents or inspects an app,
 * without exposing the router or the pipeline.
 */
export function routesOf<T>(app: ArctonApp<T>): readonly RouteRecord[] {
  const registry = registryOf(app)
  if (!registry) {
    throw new Error('routesOf() expects an Arcton app')
  }
  return registry.records
}
