import type { RouteHandler } from './handlers.ts'
import type { HttpMethod, RouteParams } from './http.ts'

export type MatchResult =
  | { matched: true; handler: RouteHandler; params: RouteParams }
  | { notFound: true }
  | { methodNotAllowed: true; allowed: HttpMethod[] }

export interface Router {
  match(method: HttpMethod, url: string): MatchResult
}
