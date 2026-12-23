/** The app the landing page traces. `scripts/check-home.ts` runs it. */
export const demoCode = `import { Arcton } from '@arcton/core'
import { z } from 'zod'

const app = Arcton()

app.use(ctx => {
  ctx.response.headers.set('cache-control', 'no-store')
})

app.get('/health', () => 'ok')

app.use(ctx => {
  if (!ctx.request.headers.has('authorization')) {
    return new Response('Sign in first', { status: 401 })
  }
})

app.get('/users/:id', {
  params: z.object({ id: z.coerce.number() }),
  handler: ctx => ({ id: ctx.params.id, name: 'Ada' })
})

app.listen({ port: 3000 })`;

/** What a request can go through, by the line of `demoCode` it starts at. */
export const demoStages = [
  { line: 6, label: "app.use" },
  { line: 10, label: "/health" },
  { line: 12, label: "app.use" },
  { line: 19, label: "params" },
  { line: 20, label: "handler" },
] as const;

export interface DemoRequest {
  id: "health" | "anonymous" | "user" | "invalid";
  method: "GET";
  path: string;
  authorization?: string;
  /** Lines of `demoCode` that run, in order, as [first, last]. */
  steps: [number, number][];
  /** What the app really answers. */
  response: { status: number; headers: [string, string][]; body: string };
}

const json: [string, string] = [
  "content-type",
  "application/json;charset=utf-8",
];

export const demoRequests: DemoRequest[] = [
  {
    id: "user",
    method: "GET",
    path: "/users/42",
    authorization: "Bearer 7f3a",
    steps: [
      [6, 8],
      [12, 16],
      [19, 19],
      [20, 20],
    ],
    response: {
      status: 200,
      headers: [json, ["cache-control", "no-store"]],
      body: '{"id":42,"name":"Ada"}',
    },
  },
  {
    id: "anonymous",
    method: "GET",
    path: "/users/42",
    steps: [
      [6, 8],
      [12, 14],
    ],
    response: {
      status: 401,
      headers: [["content-type", "text/plain;charset=utf-8"]],
      body: "Sign in first",
    },
  },
  {
    id: "health",
    method: "GET",
    path: "/health",
    steps: [
      [6, 8],
      [10, 10],
    ],
    response: {
      status: 200,
      headers: [
        ["content-type", "text/plain;charset=utf-8"],
        ["cache-control", "no-store"],
      ],
      body: "ok",
    },
  },
  {
    id: "invalid",
    method: "GET",
    path: "/users/ada",
    authorization: "Bearer 7f3a",
    steps: [
      [6, 8],
      [12, 16],
      [19, 19],
    ],
    response: {
      status: 400,
      headers: [["content-type", "application/json"]],
      body: '{"issues":[{"expected":"number","code":"invalid_type","received":"NaN","path":["id"],"message":"Invalid input: expected number, received NaN"}]}',
    },
  },
];
