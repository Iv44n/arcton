import { highlightLines } from "@/lib/home/highlight";
import { mistakes } from "@/lib/home/mistakes";
import { MistakesStage } from "./mistakes-stage";
import { Heading } from "./section";

const copy = {
  en: {
    title: "The compiler catches it first",
    description:
      "Types come from the route itself: the path, the schemas and whatever you provide to the context. There is nothing to annotate, and these are errors in your editor instead of errors in production.",
    captions: {
      params: "A schema that asks for a param the path doesn’t have",
      response: "A handler that doesn’t return what it declares",
      path: "A path that couldn’t work",
    },
  },
  es: {
    title: "El compilador lo ve antes",
    description:
      "Los tipos salen de la propia ruta: el path, los schemas y lo que aportes al contexto. No hay nada que anotar, y esto son errores en tu editor en vez de errores en producción.",
    captions: {
      params: "Un schema que pide un parámetro que el path no tiene",
      response: "Un handler que no devuelve lo que declara",
      path: "Un path que no podría funcionar",
    },
  },
} as const;

export async function Mistakes({ locale }: { locale: "en" | "es" }) {
  const t = copy[locale];
  const views = await Promise.all(
    mistakes.map(async ({ id, code, line, mark, message }) => ({
      id,
      caption: t.captions[id],
      lines: await highlightLines(code),
      line,
      start: (code.split("\n")[line - 1] ?? "").indexOf(mark),
      length: mark.length,
      message,
    })),
  );

  return (
    <section className="mx-auto w-full max-w-(--fd-layout-width) px-4 py-24 lg:py-32">
      <MistakesStage mistakes={views}>
        <Heading title={t.title} description={t.description} />
      </MistakesStage>
    </section>
  );
}
