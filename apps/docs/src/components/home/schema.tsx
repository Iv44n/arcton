import type { ReactNode } from "react";
import { InlineCode } from "@/components/inline-code";
import { highlightLines } from "@/lib/home/highlight";
import {
  schemaCode,
  schemaDocument,
  schemaIssue,
  schemaRequest,
  schemaType,
} from "@/lib/home/schema";
import { Section } from "./section";

const copy = {
  en: {
    title: "Write the schema once",
    description:
      "A route’s schema is the only place where its data is described. Everything else comes out of it.",
    type: [
      "The type in your handler",
      "`ctx.body` is already this. No generic, no cast.",
    ],
    issue: [
      "The answer to bad data",
      "The handler never runs, and the caller learns which field is wrong.",
    ],
    document: [
      "The documentation",
      "`@arcton/openapi` reads the same schema and publishes it.",
    ],
  },
  es: {
    title: "Escribe el schema una vez",
    description:
      "El schema de una ruta es el único sitio donde se describen sus datos. Todo lo demás sale de ahí.",
    type: [
      "El tipo en tu handler",
      "`ctx.body` ya es esto. Sin genéricos ni conversiones.",
    ],
    issue: [
      "La respuesta a datos inválidos",
      "El handler no llega a correr, y quien llama sabe qué campo falla.",
    ],
    document: [
      "La documentación",
      "`@arcton/openapi` lee el mismo schema y lo publica.",
    ],
  },
} as const;

async function Code({ children }: { children: string }) {
  const lines = await highlightLines(children);
  return (
    <pre className="overflow-x-auto font-mono text-[0.8125rem] leading-7 sm:text-[0.9375rem]">
      <code>
        {lines.map((line, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the lines never change
          <span key={i} className="code-line block min-h-7">
            {line}
          </span>
        ))}
      </code>
    </pre>
  );
}

function Output({
  text: [title, note],
  children,
}: {
  text: readonly [string, string];
  children: ReactNode;
}) {
  return (
    <li className="reveal relative pl-10">
      <span
        aria-hidden
        className="absolute top-2 left-[5px] size-2 rounded-full bg-pearl shadow-[0_0_14px_3px_rgb(190_240_225/0.6)]"
      />
      <h3 className="font-medium text-fd-foreground text-xl tracking-[-0.02em]">
        {title}
      </h3>
      <p className="mt-2 mb-5 text-fd-muted-foreground leading-relaxed">
        <InlineCode>{note}</InlineCode>
      </p>
      {children}
    </li>
  );
}

export function Schema({ locale }: { locale: "en" | "es" }) {
  const t = copy[locale];

  return (
    <Section title={t.title} description={t.description}>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-x-16 gap-y-14 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div className="lg:sticky lg:top-[30vh] lg:self-start">
          <Code>{schemaCode}</Code>
        </div>
        <div className="relative">
          <span
            aria-hidden
            className="grow-y beam-y absolute inset-y-2 left-2 w-0.5 rounded-full shadow-[0_0_14px_1px_rgb(255_214_160/0.45)]"
          />
          <ol className="grid grid-cols-[minmax(0,1fr)] gap-20 lg:gap-28">
            <Output text={t.type}>
              <Code>{schemaType}</Code>
            </Output>
            <Output text={t.issue}>
              <Code>{`POST /users ${schemaRequest}`}</Code>
              <p className="mt-3 font-mono text-[0.8125rem] text-ember leading-6 [font-variant-ligatures:none] sm:text-[0.9375rem]">
                {schemaIssue.status} {schemaIssue.path.join(".")}:{" "}
                {schemaIssue.message}
              </p>
            </Output>
            <Output text={t.document}>
              <Code>{schemaDocument}</Code>
            </Output>
          </ol>
        </div>
      </div>
    </Section>
  );
}
