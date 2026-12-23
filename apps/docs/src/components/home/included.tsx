import Link from "next/link";
import { InlineCode } from "@/components/inline-code";
import { docsRoute } from "@/lib/shared";
import { Section } from "./section";

const copy = {
  en: {
    title: "What comes with it",
    description:
      "One small core, and separate packages for what not every app needs.",
    items: [
      [
        "validation/overview",
        "Validation",
        "Params, query and body with Zod, Valibot, ArkType or any other Standard Schema library.",
      ],
      [
        "routing/modules",
        "Modules",
        "Split an app into Arcton instances. Mounting one merges its routes into a single tree at startup.",
      ],
      [
        "providers/overview",
        "Providers",
        "`provide()` adds typed values to the context, for everything registered after it.",
      ],
      [
        "routing/websockets",
        "WebSockets",
        "`app.ws()` shares the server with your HTTP routes and can turn a connection away before it opens.",
      ],
      [
        "errors/overview",
        "Errors",
        "Throw `Http.NotFound()` from anywhere, or handle everything in one `onError()`.",
      ],
      [
        "integrations/openapi",
        "OpenAPI",
        "`@arcton/openapi` builds the document and a reference page from the schemas you already have.",
      ],
      [
        "integrations/logger",
        "Logs and CORS",
        "`@arcton/logger` and `@arcton/cors`, one line each.",
      ],
      [
        "introduction/runtime-support",
        "Bun and Node.js",
        "The same app runs on both. The runtime is an adapter you pass to `listen()`.",
      ],
    ],
  },
  es: {
    title: "Lo que trae",
    description:
      "Un núcleo pequeño, y paquetes aparte para lo que no toda app necesita.",
    items: [
      [
        "validation/overview",
        "Validación",
        "Params, query y body con Zod, Valibot, ArkType o cualquier librería de Standard Schema.",
      ],
      [
        "routing/modules",
        "Módulos",
        "Divide una app en instancias de Arcton. Al montar una, sus rutas se funden en un solo árbol al arrancar.",
      ],
      [
        "providers/overview",
        "Providers",
        "`provide()` añade valores tipados al contexto, para todo lo que se registre después.",
      ],
      [
        "routing/websockets",
        "WebSockets",
        "`app.ws()` comparte servidor con tus rutas HTTP y puede rechazar una conexión antes de abrirla.",
      ],
      [
        "errors/overview",
        "Errores",
        "Lanza `Http.NotFound()` desde cualquier sitio, o trata todo en un único `onError()`.",
      ],
      [
        "integrations/openapi",
        "OpenAPI",
        "`@arcton/openapi` genera el documento y una página de referencia con los schemas que ya tienes.",
      ],
      [
        "integrations/logger",
        "Logs y CORS",
        "`@arcton/logger` y `@arcton/cors`, una línea cada uno.",
      ],
      [
        "introduction/runtime-support",
        "Bun y Node.js",
        "La misma app corre en ambos. El runtime es un adaptador que pasas a `listen()`.",
      ],
    ],
  },
} as const;

export function Included({ locale }: { locale: "en" | "es" }) {
  const t = copy[locale];

  return (
    <Section title={t.title} description={t.description}>
      <ul>
        {t.items.map(([page, name, text]) => (
          <li key={page}>
            <Link
              href={`/${locale}${docsRoute}/${page}`}
              className="group grid items-baseline gap-x-16 gap-y-1 py-4 focus-visible:outline-2 focus-visible:outline-fd-ring lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:py-5"
            >
              <span className="brighten font-display font-medium text-2xl text-fd-foreground leading-tight tracking-[-0.03em] transition-[translate] duration-300 group-hover:translate-x-3 motion-reduce:transition-none lg:text-[2.125rem]">
                {name}
              </span>
              <span className="max-w-[52ch] text-fd-muted-foreground leading-relaxed">
                <InlineCode>{text}</InlineCode>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Section>
  );
}
