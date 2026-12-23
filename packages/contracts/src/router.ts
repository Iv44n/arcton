import type { RouteHandler } from './handlers'
import type { HttpMethod, RouteParams } from './http'

export type MatchResult =
  | { matched: true; handler: RouteHandler; params: RouteParams }
  | { notFound: true }
  | { methodNotAllowed: true; allowed: HttpMethod[] }

export interface Router {
  match(method: HttpMethod, url: string): MatchResult
}
