#!/usr/bin/env bun
/**
 * Keeps the landing page honest: runs its demo app and compares every response
 * with the one shown, and compiles each mistake looking for the error shown.
 */
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { demoCode, demoRequests } from "../src/lib/home/demo";
import { mistakes, mistakesPrelude } from "../src/lib/home/mistakes";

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
  if (output.includes("demo.ts(")) problems.push(`demo.ts:\n${output}`);
}

await Promise.all([checkDemo(), checkMistakes()]);
rmSync(OUT, { recursive: true, force: true });

if (problems.length > 0) {
  console.error(`check-home: ${problems.length} problem(s)\n`);
  console.error(problems.join("\n\n"));
  process.exit(1);
}
console.log(
  `check-home: ${demoRequests.length} responses and ${mistakes.length} compiler errors match`,
);
