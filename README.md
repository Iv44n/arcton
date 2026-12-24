<div align="center">

# Arcton

**A TypeScript backend framework, structured for real applications.**

Priority-based routing · typed context · runtime-decoupled core

[Documentation](https://arcton-web.vercel.app) · [Getting started](#getting-started) · pre-1.0

</div>

## What is Arcton?

Arcton is a backend framework for TypeScript. Handlers return values instead of
calling response methods, middleware composes in the order you register it, and
an application is assembled from modules that merge into a single route tree.

```ts
import { Arcton } from "@arcton/core";

const app = Arcton();

app.get("/", () => ({ message: "Welcome to Arcton" }));

app.get("/users/:id", (ctx) => ({ id: ctx.params.id }));

app.listen({ port: 3000 });
```

`ctx.params.id` is typed as `string` because the route literal says so — no
generic argument, no cast.

## Why Arcton?

- **Types from what you wrote.** Route literals type `ctx.params`, schemas type
  `ctx.body`, and `provide()` widens the context for everything after it.
- **Order you can read.** A route runs the middleware registered before it, so
  the file behaves the way it reads.
- **A router with defined precedence.** Static beats dynamic beats wildcard,
  with backtracking, independent of registration order.
- **Validation without a lock-in.** Params, query and body accept any
  [Standard Schema](https://standardschema.dev/) — Zod, Valibot, ArkType.
- **Runtime-decoupled.** Routing and the request pipeline only use web-standard
  `Request` and `Response`. The runtime is an adapter passed to `listen()`: Bun
  by default, Node.js with one option.
- **Modules that really merge.** Mounting grafts a module's routes into the
  parent tree at registration, so there is no nested router to walk per request.

## Getting started

```bash
bun create arcton
```

The scaffold asks for a name, a runtime (Bun or Node.js) and a package manager,
offers to install the dependencies, and leaves a project ready to run:

```bash
cd my-arcton-app
bun run dev
```

To add Arcton to an existing project:

```bash
bun add @arcton/core
```

## Your first server

Any Standard Schema library works for validation; this one uses Valibot
(`bun add valibot`):

```ts
import { Arcton } from "@arcton/core";
import * as v from "valibot";

const app = Arcton();

app.get("/health", () => ({ status: "ok" }));

app.post("/echo", {
  body: v.object({ message: v.string() }),
  handler: (ctx) => ({ echoed: ctx.body.message }),
});

app.listen({ port: 3000 });
```

An invalid body is answered with a `400` listing the issues, before the handler
runs.

To run on Node.js, add `@arcton/adapter-node` and pass it to `listen()`:

```ts
import { nodeAdapter } from "@arcton/adapter-node";
import { Arcton } from "@arcton/core";

const app = Arcton();

app.get("/", () => "Hello from Node.js");

app.listen({ adapter: nodeAdapter });
```

## Building an application

Split an application into modules. Each one is an `Arcton()` instance with its
own prefix, middleware and typed context:

```ts
import { Arcton, Http, HttpError } from "@arcton/core";

const sessions = new Map([["Bearer demo-token", "ana"]]);

const users = Arcton({ prefix: "/users" })
  .provide((ctx) => {
    const token = ctx.request.headers.get("authorization") ?? "";
    const userId = sessions.get(token);
    if (!userId) throw Http.Unauthorized();
    return { userId };
  })
  .get("/me", (ctx) => ({ id: ctx.userId }));

const app = Arcton({ prefix: "/api" })
  .use(async (ctx, next) => {
    await next();
    ctx.response.headers.set("X-Powered-By", "Arcton");
  })
  .use(users)
  .onError((err, ctx) => {
    if (!(err instanceof HttpError)) return;
    ctx.response.status = err.status;
    return { code: err.code, message: err.message };
  });

app.listen({ port: 3000 }); // GET /api/users/me
```

Generators are streamed, and WebSocket routes sit next to the HTTP ones:

```ts
import { Arcton } from "@arcton/core";

const app = Arcton();

app.get("/events", async function* (ctx) {
  ctx.response.headers.set("Content-Type", "text/event-stream");
  for (let i = 0; i < 3; i++) yield `data: ${i}\n\n`;
});

app.ws("/chat", {
  upgrade: ({ request }) => ({
    name: new URL(request.url).searchParams.get("name") ?? "anonymous",
  }),
  message: (ws, message) => ws.send(`${ws.data.name}: ${message}`),
});

app.listen({ port: 3000 });
```

[`examples/basic`](examples/basic) shows most of the framework in one file, and
[`examples/notes`](examples/notes) is a complete API with accounts, SQLite,
OpenAPI and tests.

## Documentation

The [documentation](https://arcton-web.vercel.app), in English and Spanish,
covers routing, middleware, validation, providers, errors, testing, architecture
and the complete API reference. Its source is in [`apps/docs`](apps/docs); to
read it locally:

```bash
cd apps/docs
bun run dev
```

## Packages

| Package                | Description                                                                     |
| ---------------------- | ------------------------------------------------------------------------------- |
| `@arcton/core`         | the framework: `Arcton()`, routing, middleware, validation                      |
| `@arcton/contracts`    | shared types, including the `RuntimeAdapter` interface                          |
| `@arcton/adapter-bun`  | serves an Arcton app on Bun                                                     |
| `@arcton/adapter-node` | serves an Arcton app on Node.js                                                 |
| `@arcton/cors`         | CORS middleware                                                                 |
| `@arcton/logger`       | request-logging middleware, zero runtime dependencies                           |
| `@arcton/openapi`      | generates an OpenAPI 3.1 document from a route's schemas, served through Scalar |
| `arcton`               | CLI — `arcton create`, `arcton dev`, `arcton start`                             |
| `create-arcton`        | scaffolds a new project — `bun create arcton`                                   |

## Status

Arcton is **pre-1.0**. The API is in active development and can change between
releases; pin your dependencies.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the repository layout, how the core is
organized into layers, development setup, testing conventions and the release
process. Pull requests go against `dev`.
