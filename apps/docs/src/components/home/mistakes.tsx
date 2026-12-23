import { highlightLines } from "@/lib/home/highlight";
import { mistakes } from "@/lib/home/mistakes";
import { Section } from "./section";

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

async function Mistake({
  mistake,
  caption,
}: {
  mistake: (typeof mistakes)[number];
  caption: string;
}) {
  const lines = await highlightLines(mistake.code);
  const source = mistake.code.split("\n")[mistake.line - 1] ?? "";
  const start = source.indexOf(mistake.mark);

  return (
    <figure className="flex flex-col">
      <figcaption className="mb-3 text-fd-foreground">{caption}</figcaption>
      <div className="flex-1 overflow-x-auto rounded-lg border border-fd-border bg-fd-card py-4">
        <pre className="w-max min-w-full px-4 font-mono text-[0.8125rem] leading-6">
          <code>
            {lines.map((line, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the lines never change
              <span key={i} className="block">
                <span className="code-line">{line}</span>
                {i + 1 === mistake.line && (
                  <span
                    aria-hidden
                    className="-mt-1 block h-1 border-star-fill border-t-2 border-dotted"
                    style={{
                      marginLeft: `${start}ch`,
                      width: `${mistake.mark.length}ch`,
                    }}
                  />
                )}
              </span>
            ))}
          </code>
        </pre>
      </div>
      <p className="mt-3 border-star-fill border-l-2 pl-3 font-mono text-[0.8125rem] text-fd-foreground leading-5">
        {mistake.message}
      </p>
    </figure>
  );
}

export function Mistakes({ locale }: { locale: "en" | "es" }) {
  const t = copy[locale];

  return (
    <Section title={t.title} description={t.description}>
      <div className="grid gap-10 lg:grid-cols-2 xl:grid-cols-3 xl:gap-8">
        {mistakes.map((mistake) => (
          <Mistake
            key={mistake.id}
            mistake={mistake}
            caption={t.captions[mistake.id]}
          />
        ))}
      </div>
    </Section>
  );
}
