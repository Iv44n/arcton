type SegmentParamName<Segment extends string> = Segment extends `:${infer Name}`
  ? Name
  : Segment extends `*${infer Name}`
    ? Name
    : never

export type RouteParamNames<Route extends string> =
  Route extends `${infer Head}/${infer Rest}`
    ? SegmentParamName<Head> | RouteParamNames<Rest>
    : SegmentParamName<Route>

// A path widened to `string` can't be parsed, so its params stay untyped.
// `Record<string, never>` rather than `{}` keeps the RouteParams bound.
export type ExtractParams<Route extends string> = string extends Route
  ? Record<string, string>
  : [RouteParamNames<Route>] extends [never]
    ? Record<string, never>
    : { [K in RouteParamNames<Route>]: string }

// `never` for a valid path, else a message the type error shows. Mirrors the
// structural rules parse() enforces at registration.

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
