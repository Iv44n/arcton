import type { RouteRegistry } from '../routes/registry.ts'

// Non-enumerable and symbol-keyed: off the public ArctonApp surface.
const INTERNAL = Symbol('arcton.internal')

export function attachRegistry(app: object, registry: RouteRegistry): void {
  Object.defineProperty(app, INTERNAL, { value: registry, enumerable: false })
}

/** `undefined` for anything that isn't an `Arcton()` instance. */
export function registryOf(value: object): RouteRegistry | undefined {
  return (value as Record<symbol, RouteRegistry | undefined>)[INTERNAL]
}
