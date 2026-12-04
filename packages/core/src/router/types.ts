// Type-level route-param extraction.
//
// Peels one path segment at a time off the route literal (splitting on
// "/", same as parse.ts does at runtime), pulling a param name
// out of `:name` (dynamic) and `*name` (wildcard) segments and discarding
// everything else (static segments, including the empty segments a
// leading/trailing "/" produces). The result is a union of the route's
// param names, which then becomes the keys of the params object.

type SegmentParamName<Segment extends string> = Segment extends `:${infer Name}`
  ? Name
  : Segment extends `*${infer Name}`
    ? Name
    : never

type RouteParamNames<Route extends string> =
  Route extends `${infer Head}/${infer Rest}`
    ? SegmentParamName<Head> | RouteParamNames<Rest>
    : SegmentParamName<Route>

// `string extends Route` is true only when `Route` is the wide `string`
// type itself, not a specific literal (a literal like "/users/:id" is a
// subtype of `string`, but `string` doesn't extend it back) — the standard
// literal-vs-widened check. That's the case for a `path` built at runtime
// and passed in as a plain `string` variable: there's no literal to parse,
// so params fall back to `Record<string, string>` (today's un-inferred
// behavior) instead of parsing "string" itself as if it were a route.
//
// A literal route with no `:`/`*` segments (e.g. "/health", or "/" itself)
// yields a `never` name union — `Record<string, never>` for that case
// (rather than `{}`) so it still satisfies the `P extends RouteParams`
// bound on `Context`/`RouteHandler` (an index signature of `never` is a
// subtype of one of `string`; a bare `{}` is not, since it carries no index
// signature at all).
export type ExtractParams<Route extends string> = string extends Route
  ? Record<string, string>
  : [RouteParamNames<Route>] extends [never]
    ? Record<string, never>
    : { [K in RouteParamNames<Route>]: string }

// ── Compile-time path validation ────────────────────────────────────────────
//
// Mirrors the structural rules parse() enforces at boot, so a *literal* path
// that would throw there is a type error at the call site instead: leading
// "/", no "//", no repeated param name, wildcard last. (Param-name
// characters aren't checked here — that stays a runtime-only rule.)
//
// `PathProblem<Route>` is `never` for a valid path and a message string
// literal otherwise; routes use it as `path: ValidPath<Route>`, a
// conditional that is `Route` when valid and the message when not. TS
// infers `Route` through the true branch, so the literal (and
// `ExtractParams`) still flow from the argument; when invalid the parameter
// type collapses to the message, so the error names what's wrong instead of
// a bare `never`. A plain `string` path short-circuits to valid — the
// runtime check is all that can run on it.

// `Rest` is the path after its leading "/". A last segment has no further
// "/" in it, which is what ends the walk (`null` = no tail).
type WalkSegments<
  Rest extends string,
  Seen extends string
> = Rest extends `${infer Head}/${infer Tail}`
  ? CheckSegment<Head, Tail, Seen>
  : CheckSegment<Rest, null, Seen>

// A trailing "/" leaves an empty `Tail` ('' — parse() drops empty segments),
// so a wildcard followed only by that is still the last segment.
type CheckSegment<
  Segment extends string,
  Tail extends string | null,
  Seen extends string
> = Segment extends `*${infer Name}`
  ? Tail extends null | ''
    ? Name extends Seen
      ? DuplicateParam<Name>
      : never
    : 'Route path wildcard segment must be the last segment'
  : Segment extends `:${infer Name}`
    ? Name extends Seen
      ? DuplicateParam<Name>
      : Next<Tail, Seen | Name>
    : Next<Tail, Seen>

type Next<Tail extends string | null, Seen extends string> = Tail extends string
  ? WalkSegments<Tail, Seen>
  : never

type DuplicateParam<Name extends string> =
  `Route path has a duplicate parameter name "${Name}"`

export type PathProblem<Route extends string> = string extends Route
  ? never
  : Route extends `/${infer Rest}`
    ? Route extends `${string}//${string}`
      ? 'Route path must not contain empty segments ("//")'
      : WalkSegments<Rest, never>
    : 'Route path must start with "/"'

// ws routes are matched by exact pathname (both adapters), so on top of the
// base rules a `:param`/`*wildcard` segment could never match anything.
export type WsPathProblem<Route extends string> = string extends Route
  ? never
  : Route extends `/${string}`
    ? Route extends `${string}//${string}`
      ? 'WebSocket path must not contain empty segments ("//")'
      : Route extends `${string}/:${string}` | `${string}/*${string}`
        ? 'WebSocket paths must be static: ":param" and "*wildcard" segments are not supported'
        : never
    : 'WebSocket path must start with "/"'

export type ValidPath<Route extends string> = [PathProblem<Route>] extends [
  never
]
  ? Route
  : PathProblem<Route>

export type ValidWsPath<Route extends string> = [WsPathProblem<Route>] extends [
  never
]
  ? Route
  : WsPathProblem<Route>
