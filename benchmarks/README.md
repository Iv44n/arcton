# Benchmarks

Server CPU time per request for Arcton and five other frameworks, all on Bun. The published
results are at https://arcton-web.vercel.app/en/docs/introduction/benchmarks.

Needs Linux, `gcc` and `taskset`. From this folder, with the workspace installed and its
packages built:

```bash
bun install
bun run check   # every framework answers exactly the same
bun run start   # one table, a bit over a minute per round
```

Options for `start`: `--rounds 7`, `--seconds 0.5`, `--server-core 2`, `--load-cores 6-11` and
`--out ../apps/docs/src/data/benchmarks.json`, which is the file the site reads.

| File           | What it does                                              |
| -------------- | --------------------------------------------------------- |
| `scenarios.ts` | the frameworks, the routes and the answer each has to give |
| `server.ts`    | the same routes in every framework                        |
| `check.ts`     | compares every answer                                     |
| `run.ts`       | starts the servers, sends the load and reads the CPU time |
| `load.c`       | the load generator: 64 keep-alive connections             |

Close everything else while it runs, and use at least five rounds: one alone can put any two
close frameworks in either order.
