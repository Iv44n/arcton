#!/usr/bin/env bun
/**
 * Keeps the landing page honest: runs its demo app and compares every response
 * with the one shown, compiles each mistake looking for the error shown, and
 * compares what the schema example says it produces.
 */
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { demoCode, demoRequests } from "../src/lib/home/demo";
import { mistakes, mistakesPrelude } from "../src/lib/home/mistakes";
import {
  schemaCode,
  schemaDocument,
  schemaIssue,
  schemaPrelude,
  schemaRequest,
  schemaType,
} from "../src/lib/home/schema";

const DOCS = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(DOCS, "../..");
const OUT = join(DOCS, ".home-check");
const problems: string[] = [];

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

writeFileSync(
  join(OUT, "demo.ts"),
  demoCode.replace(
    "app.listen({ port: 3000 })",
    "export const server = app.listen({ port: 0 })",
  ),
);
writeFileSync(
  join(OUT, "schema.ts"),
  `${schemaPrelude}
${schemaCode.replace("createUser(ctx.body)", "{ const same: Same<typeof ctx.body, Shown> = true; return createUser(ctx.body) }")}

type Shown = ${schemaType}
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
app.use(openapi({ info: { title: "Users", version: "1.0.0" } }))
export const server = app.listen({ port: 0 })
`,
);
for (const { id, code } of mistakes) {
  writeFileSync(join(OUT, `${id}.ts`), `${mistakesPrelude}\n${code}\n`);
}
writeFileSync(
  join(OUT, "tsconfig.json"),
  JSON.stringify({
    extends: join(REPO, "tsconfig.json"),
    compilerOptions: {
      paths: {
        "@arcton/core": [join(REPO, "packages/core/src/index.ts")],
        "@arcton/openapi": [join(REPO, "packages/openapi/src/index.ts")],
        zod: [join(REPO, "packages/openapi/node_modules/zod")],
      },
    },
    include: ["*.ts"],
  }),
);

async function checkDemo(): Promise<void> {
  const { server } = await import(join(OUT, "demo.ts"));
  for (const { path, authorization, response } of demoRequests) {
    const real = await fetch(new URL(path, server.url), {
      headers: authorization ? { authorization } : {},
    });
    const headers = ["content-type", "cache-control"].flatMap((name) => {
      const value = real.headers.get(name);
      return value === null ? [] : [[name, value]];
    });
    const actual = JSON.stringify({
      status: real.status,
      headers,
      body: await real.text(),
    });
    if (actual !== JSON.stringify(response)) {
      problems.push(
        `GET ${path}\n  shown ${JSON.stringify(response)}\n  real  ${actual}`,
      );
    }
  }
  await server.stop(true);
}

async function checkSchema(): Promise<void> {
  const { server } = await import(join(OUT, "schema.ts"));
  const response = await fetch(new URL("/users", server.url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: schemaRequest,
  });
  const { issues } = (await response.json()) as {
    issues: { path: string[]; message: string }[];
  };
  const issue = {
    status: response.status,
    path: issues[0]?.path,
    message: issues[0]?.message,
  };
  if (issues.length !== 1 || !isDeepStrictEqual(issue, schemaIssue)) {
    problems.push(`schema issue, real: ${JSON.stringify(issues)}`);
  }

  const spec = await (await fetch(new URL("/openapi.json", server.url))).json();
  const body =
    spec.paths["/users"].post.requestBody.content["application/json"].schema;
  if (!isDeepStrictEqual(body, JSON.parse(schemaDocument))) {
    problems.push(`schema document, real: ${JSON.stringify(body, null, 2)}`);
  }
  await server.stop(true);
}

async function checkMistakes(): Promise<void> {
  const tsc = spawn(
    "bunx",
    ["tsc", "--noEmit", "-p", OUT, "--pretty", "false"],
    { cwd: REPO },
  );
  let output = "";
  for await (const chunk of tsc.stdout) output += chunk;
  const offset = mistakesPrelude.split("\n").length;
  for (const { id, code, line, mark, message } of mistakes) {
    const column = (code.split("\n")[line - 1] ?? "").indexOf(mark) + 1;
    const place = `${id}.ts(${offset + line},${column})`;
    const from = output.indexOf(`${id}.ts(`);
    const rest = from < 0 ? "" : output.slice(from);
    const own = rest.split(/\n(?=\S*\.ts\()/)[0] ?? "";
    // tsc prints inner quotes escaped.
    if (!own.includes(place) || !own.replaceAll('\\"', '"').includes(message)) {
      problems.push(
        `${id}: expected "${message}" at ${place}, got:\n${own || "no error"}`,
      );
    }
  }
  for (const file of ["demo.ts", "schema.ts"]) {
    if (output.includes(`${file}(`)) problems.push(`${file}:\n${output}`);
  }
}

await Promise.all([checkDemo(), checkSchema(), checkMistakes()]);
rmSync(OUT, { recursive: true, force: true });

if (problems.length > 0) {
  console.error(`check-home: ${problems.length} problem(s)\n`);
  console.error(problems.join("\n\n"));
  process.exit(1);
}
console.log(
  `check-home: ${demoRequests.length} responses and ${mistakes.length} compiler errors match, and so does the schema`,
);
