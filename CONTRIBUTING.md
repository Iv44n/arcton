# Contributing to Arcton

This document is for people working **on** Arcton. If you are building an
application **with** Arcton, the documentation in
[`apps/docs`](apps/docs/content/docs) is what you want.

## Repository layout

Bun workspaces + Turborepo.

```text
packages/
├── core/            @arcton/core — Arcton(), routing, pipeline, response mapping
├── contracts/       @arcton/contracts — shared types, no runtime code
├── adapters/
│   ├── bun/         @arcton/adapter-bun
│   ├── node/        @arcton/adapter-node
│   └── contract-tests/  the behavior both adapters must share
├── cors/            @arcton/cors
├── logger/          @arcton/logger
├── openapi/         @arcton/openapi
├── cli/             arcton — the CLI; scaffolding lives in src/commands/create.ts + template/
└── create-arcton/   thin wrapper so `npm create arcton` works
apps/
└── docs/            the documentation site (Next.js + Fumadocs)
examples/
├── basic/           an app exercising most of the framework
└── notes/           a complete API with accounts, SQLite and tests
```

### Where things live in `core`

`src/index.ts` only lists the public exports. Each folder is a layer, and may
import only from the ones below it:

| Folder          | Responsibility                                                      |
| --------------- | ------------------------------------------------------------------- |
| `app/`          | `Arcton()`, its public types, `routesOf()`                          |
| `server/`       | `listen()`, request dispatch, `onError()`, graceful shutdown        |
| `routes/`       | registration, mounting, scopes and prefixes, `RouteOptions`, `ws()` |
| `pipeline/`     | composing `provide()`, `use()` and validation around a handler      |
| `router/`       | path parsing, the route tree, matching, `ExtractParams`             |
| `http/`         | request context, body parsing and limits, value → `Response`, errors |
| `utils/`        | helpers with no knowledge of the framework                          |

`pipeline/` and `router/` are siblings and don't import each other.
`src/architecture.test.ts` enforces all of this.

`RouteRegistry` (`routes/registry.ts`) holds everything one `Arcton()` instance
has collected. Registration and mounting write to it; the server reads it.

Conventions:

- Relative imports carry their `.ts` extension. Without it, the published types
  don't resolve under `moduleResolution: NodeNext`.
- No `index.ts` per folder: import the module that defines the symbol.
- Name a file after what it does, and keep it to one concern.

## Development setup

```bash
bun install
bun run dev     # every package in parallel
bun test        # the full suite
bun run build   # type-check and build all packages
bun run lint    # bun lint --fix
bun run lint:check
bun run format  # bun fmt
```

`bun install` also points Git at `.githooks` (via `postinstall`), so `git push`
runs lint and a format check locally (`bun run lint:check`
and `bun run format:check`) and refuses to push if either fails. Neither writes to
your files; run `bun run lint` or `bun run format` yourself to apply fixes.

A single package can be worked on directly:

```bash
cd examples/basic
bun run dev
```

## Testing

Tests use `bun test`. A unit test lives beside the module it covers; a test that
goes through `Arcton()` lives in `packages/core/src/integration`, one file per
topic. Shared helpers (a socketless adapter, fake schemas) are in
`src/test-support`.

- `*.test.ts` — behavior. These are the specification: when the docs and the
  implementation disagree, the tests decide.
- `*.test-d.ts` — types. Checked by `tsc`, not by the test runner, so they only
  run as part of `bun run build`. `@ts-expect-error` marks a case that must
  _not_ compile.

Serving in a test binds port `0` and reads the real port back:

```ts
import { expect, test } from "bun:test";
import { Arcton } from "@arcton/core";

test("serves a route", async () => {
  const app = Arcton();
  app.get("/", () => ({ ok: true }));

  const server = app.listen({ port: 0 });
  const res = await fetch(server.url);

  expect(await res.json()).toEqual({ ok: true });

  server.stop();
});
```

Both an assertion about behavior and one about types are expected for a change
that touches the public API.

## Adding a feature

1. Decide whether it belongs in `core` or in a package of its own. Anything a
   user could write themselves as a middleware probably belongs beside
   `@arcton/cors`.
2. If it changes what a runtime must provide, the type goes in
   `@arcton/contracts` first, then both adapters implement it.
3. Add behavior tests, and type tests when the public API changes shape.
4. Update the documentation in `apps/docs/content/docs`, and run the
   documentation checks (below).
5. Registration-time errors should throw at registration, with a message that
   names the route or option involved.

## Adding an adapter

An adapter implements `RuntimeAdapter` from `@arcton/contracts` and nothing
else. It must:

- start a server on the requested port and hostname, and report the bound
  `port` and `url` — including the real port when `0` was requested;
- convert the runtime's native request into a `Request`, and write a
  `Response` back, headers and streaming body included;
- upgrade the WebSocket routes it is handed, when it declares the capability,
  log anything a WebSocket callback throws or rejects with, and cap a message
  at 16 MiB;
- catch anything thrown by the handler, log it, and answer `500`;
- make no routing decisions of its own — every request goes to `options.fetch`,
  except the ones its server matches through `options.routes`, which are optional.

`packages/adapters/*/src/index.test.ts` is the shared checklist: an adapter is
expected to pass the equivalent of all of those tests.

## Documentation

User documentation is MDX under `apps/docs/content/docs`, one folder per
section with a `meta.json` controlling order.

```bash
cd apps/docs
bun run dev

bun scripts/check-examples.ts      # type-checks every ts block against the workspace
bun scripts/check-links.ts         # resolves every internal link
bun scripts/check-api-coverage.ts  # diffs public exports against the API reference
bun scripts/check-home.ts          # the landing page shows real responses and compiler errors
```

All four must pass. `check-api-coverage` in particular fails when a public
export has no documentation, and when a page documents a symbol no package
exports.

For a change to the CLI, its templates or an adapter, also run the template check. It
packs the packages of this repository, creates a project from each template, installs it
and runs its scripts. CI runs it on every change:

```bash
bun run build
bun scripts/check-templates.ts
```

Conventions: pages open with the use case rather than a signature, code blocks
are complete and runnable, links are relative paths ending in `.mdx`, and pages
describe what ships today. A block that is a pure type-signature display can be
marked `no-check` on its fence.

## Branches

`dev` is where work lands: branch from `dev` and open pull requests against
it. `main` is production. Every push to it can publish to npm (see
[Release process](#release-process)), so it only moves when `dev` is merged
into it for a release.

## Release process

Versions are bumped by hand. Every push to `main` runs the Release workflow
(`.github/workflows/release.yml`), which tests, builds and publishes each
package whose `package.json` version is not yet on npm, dependencies first
(`scripts/publish.ts`). To release, bump the version in the package (and in any
package that needs the new one) on `dev`, then merge `dev` into `main`.

Publishing uses npm trusted publishing, so there is no npm token: each package
has `Iv44n/arcton` + `release.yml` registered as a trusted publisher on
npmjs.com.
A new package has to be published once by hand and then registered the same
way.

```bash
bun scripts/publish.ts --dry-run   # what CI would publish, without publishing
```
