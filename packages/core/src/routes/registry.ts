import type {
  BodyParser,
  ErrorHandler,
  RouteHandler,
  RouteRecord,
  RuntimeWebSocketRoute
} from '@arcton/contracts'
import type { Step } from '../pipeline/step.ts'
import { parse, type Segment } from '../router/parse.ts'
import { createRouter } from '../router/router.ts'
import { normalizePrefix } from './scope.ts'

/** Everything one `Arcton()` instance has collected so far. */
export interface RouteRegistry {
  readonly prefix: string
  readonly prefixSegments: Segment[]
  readonly router: ReturnType<typeof createRouter>
  /** use()/provide() calls in order; each route snapshots them. */
  readonly steps: Step[]
  /** Read when a body is parsed, so registration order doesn't matter. */
  readonly parsers: Map<string, BodyParser>
  /** In registration order, with final paths. */
  readonly records: RouteRecord[]
  readonly websocketRoutes: RuntimeWebSocketRoute[]
  /** Largest `maxBodySize` any route declares, mounted ones included. */
  largestBodyLimit: number
  /** Only the instance that listens uses its own; mounting ignores it. */
  errorHandler?: ErrorHandler
}

export function createRegistry(prefixOption?: string): RouteRegistry {
  const prefix = normalizePrefix(prefixOption)
  return {
    prefix,
    prefixSegments: prefix ? parse(prefix).segments : [],
    router: createRouter(),
    steps: [],
    parsers: new Map(),
    records: [],
    websocketRoutes: [],
    largestBodyLimit: 0,
    errorHandler: undefined
  }
}

// Keyed by the composed handler the tree stores, so the match that already
// happened is enough to read it.
const routeBodyLimits = new WeakMap<RouteHandler, number>()

export function bodyLimitOf(handler: RouteHandler): number | undefined {
  return routeBodyLimits.get(handler)
}

export function setBodyLimit(handler: RouteHandler, limit: number): void {
  routeBodyLimits.set(handler, limit)
}
