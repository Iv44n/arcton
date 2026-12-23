import Link from "next/link";
import { demoCode, demoRequests } from "@/lib/home/demo";
import { highlightLines } from "@/lib/home/highlight";
import { docsRoute } from "@/lib/shared";
import { CopyCommand } from "./copy-command";
import { Tracer, type TracerCopy } from "./tracer";

const copy = {
  en: {
    title: "Every request, in the order you wrote it",
    description:
      "Arcton is a TypeScript backend framework for Bun and Node.js. Your file reads top to bottom, and so does the request: each route runs what was registered before it, and nothing else.",
    cta: "Get started",
    copyLabel: "Copy command",
    tracer: {
      pick: "Send a request",
      code: "The app that answers it",
      response: "Response",
      requests: {
        user: {
          label: "Signed in",
          why: "The id arrives as text and the schema turns it into a number, so `ctx.params.id` is typed as one.",
        },
        anonymous: {
          label: "No authorization header",
          why: "Returning a response ends the request there. The route never runs.",
        },
        health: {
          label: "No authorization header",
          why: "The route is above the sign-in check, so the check doesn’t apply to it.",
        },
        invalid: {
          label: "Signed in, id isn’t a number",
          why: "The schema rejects it and Arcton answers. The handler only ever sees valid data.",
        },
      },
    },
  },
  es: {
    title: "Cada request, en el orden en que lo escribiste",
    description:
      "Arcton es un framework backend de TypeScript para Bun y Node.js. Tu archivo se lee de arriba abajo y el request también: cada ruta ejecuta lo que se registró antes que ella, y nada más.",
    cta: "Comenzar",
    copyLabel: "Copiar comando",
    tracer: {
      pick: "Envía un request",
      code: "La app que lo responde",
      response: "Respuesta",
      requests: {
        user: {
          label: "Con sesión",
          why: "El id llega como texto y el schema lo convierte en número, así que `ctx.params.id` tiene ese tipo.",
        },
        anonymous: {
          label: "Sin cabecera authorization",
          why: "Devolver una respuesta termina ahí el request. La ruta no llega a ejecutarse.",
        },
        health: {
          label: "Sin cabecera authorization",
          why: "La ruta está por encima de la comprobación de sesión, así que no le afecta.",
        },
        invalid: {
          label: "Con sesión, el id no es un número",
          why: "El schema lo rechaza y responde Arcton. El handler solo ve datos válidos.",
        },
      },
    },
  },
} satisfies Record<
  string,
  {
    title: string;
    description: string;
    cta: string;
    copyLabel: string;
    tracer: TracerCopy;
  }
>;

export async function Hero({ locale }: { locale: "en" | "es" }) {
  const t = copy[locale];

  return (
    <section className="mx-auto w-full max-w-(--fd-layout-width) px-4 pt-16 pb-20 lg:pt-24">
      <h1 className="max-w-[20ch] text-balance font-semibold text-[clamp(2.5rem,7vw,5rem)] text-fd-foreground leading-[0.98] tracking-[-0.035em]">
        {t.title}
      </h1>
      <div className="mt-7 flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
        <p className="max-w-[58ch] text-fd-muted-foreground text-lg leading-relaxed">
          {t.description}
        </p>
        <div className="flex shrink-0 flex-wrap items-center gap-3">
          <Link
            href={`/${locale}${docsRoute}/getting-started/installation`}
            className="inline-flex h-11 items-center rounded-md bg-fd-primary px-5 font-medium text-fd-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-fd-ring focus-visible:outline-offset-2"
          >
            {t.cta}
          </Link>
          <CopyCommand command="bun create arcton" label={t.copyLabel} />
        </div>
      </div>

      <div className="mt-14">
        <Tracer
          lines={await highlightLines(demoCode)}
          requests={demoRequests}
          copy={t.tracer}
        />
      </div>
    </section>
  );
}
