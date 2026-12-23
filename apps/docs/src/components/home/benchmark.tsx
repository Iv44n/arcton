import Link from "next/link";
import data from "@/data/benchmarks.json";
import { docsRoute } from "@/lib/shared";
import { BenchmarkChart, type ChartScenario } from "./benchmark-chart";
import { Section } from "./section";

const NAMES = {
  arcton: "Arcton",
  elysia: "Elysia",
  hono: "Hono",
  h3: "h3",
  fastify: "Fastify",
  express: "Express",
} as const;

const copy = {
  en: {
    title: "Level with the fastest, ahead of the rest",
    description:
      "Arcton lets Bun match your routes and adds very little on top. The gap with Elysia is within a few percent either way, depending on the route. The other four are behind in all seven tests.",
    pick: "Test",
    unit: `Requests per second on one core, Bun ${data.bun}. Longer is better.`,
    link: "Every number, and how it was measured",
    scenarios: {
      json: "JSON",
      text: "Text",
      param: "Route param",
      async: "Async handler",
      middleware: "3 middlewares",
      "async-middleware": "3 async middlewares",
      post: "Validated POST",
    },
  },
  es: {
    title: "A la par del más rápido, por delante del resto",
    description:
      "Arcton deja que Bun resuelva tus rutas y añade muy poco encima. La diferencia con Elysia es de un pequeño porcentaje a favor o en contra, según la ruta. Los otros cuatro quedan por detrás en las siete pruebas.",
    pick: "Prueba",
    unit: `Requests por segundo en un núcleo, Bun ${data.bun}. Más largo es mejor.`,
    link: "Todas las cifras y cómo se midieron",
    scenarios: {
      json: "JSON",
      text: "Texto",
      param: "Parámetro de ruta",
      async: "Handler async",
      middleware: "3 middlewares",
      "async-middleware": "3 middlewares async",
      post: "POST validado",
    },
  },
} as const;

type ScenarioId = keyof (typeof copy)["en"]["scenarios"];

export function Benchmark({ locale }: { locale: "en" | "es" }) {
  const t = copy[locale];
  const scenarios = (Object.entries(t.scenarios) as [ScenarioId, string][]).map(
    ([id, label]): ChartScenario => ({
      id,
      label,
      results: (Object.keys(NAMES) as (keyof typeof NAMES)[])
        .map((name) => ({
          name: NAMES[name],
          perSecond: 1_000_000 / data.microseconds[name][id],
        }))
        .sort((a, b) => b.perSecond - a.perSecond),
    }),
  );

  return (
    <Section title={t.title} description={t.description} beside>
      <BenchmarkChart
        scenarios={scenarios}
        locale={locale}
        pick={t.pick}
        unit={t.unit}
      />
      <Link
        href={`/${locale}${docsRoute}/introduction/benchmarks`}
        className="mt-8 inline-block font-medium text-fd-primary underline underline-offset-4 hover:no-underline"
      >
        {t.link}
      </Link>
    </Section>
  );
}
