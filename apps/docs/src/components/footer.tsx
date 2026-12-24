import Link from "next/link";
import { Logo } from "@/components/logo";
import { docsRoute, gitConfig } from "@/lib/shared";

const copy = {
  en: {
    status:
      "Arcton is pre-1.0. The API can still change between versions, and the documentation always describes the latest one.",
    links: [
      ["getting-started/installation", "Installation"],
      ["routing/overview", "Routing"],
      ["api/arcton", "API reference"],
      ["architecture/overview", "Architecture"],
      ["introduction/benchmarks", "Benchmarks"],
      ["introduction/roadmap", "Road to 1.0"],
    ],
    docs: "Documentation",
    more: "More",
  },
  es: {
    status:
      "Arcton está en una versión previa a la 1.0. La API aún puede cambiar entre versiones, y la documentación describe siempre la última.",
    links: [
      ["getting-started/installation", "Instalación"],
      ["routing/overview", "Enrutamiento"],
      ["api/arcton", "Referencia de la API"],
      ["architecture/overview", "Arquitectura"],
      ["introduction/benchmarks", "Benchmarks"],
      ["introduction/roadmap", "Camino a la 1.0"],
    ],
    docs: "Documentación",
    more: "Más",
  },
} as const;

const linkClass =
  "text-fd-foreground hover:text-fd-primary focus-visible:outline-2 focus-visible:outline-fd-ring";

export function Footer({ locale }: { locale: "en" | "es" }) {
  const t = copy[locale];

  return (
    <footer className="mt-auto">
      <div className="mx-auto grid w-full max-w-(--fd-layout-width) gap-10 px-4 py-14 sm:grid-cols-[2fr_1fr_1fr]">
        <div>
          <Logo />
          <p className="mt-4 max-w-[44ch] text-fd-muted-foreground text-sm leading-relaxed">
            {t.status}
          </p>
        </div>
        <nav aria-label={t.docs} className="text-sm">
          <p className="mb-3 text-fd-muted-foreground">{t.docs}</p>
          <ul className="grid gap-2">
            {t.links.map(([page, text]) => (
              <li key={page}>
                <Link
                  className={linkClass}
                  href={`/${locale}${docsRoute}/${page}`}
                >
                  {text}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <nav aria-label={t.more} className="text-sm">
          <p className="mb-3 text-fd-muted-foreground">{t.more}</p>
          <ul className="grid gap-2">
            <li>
              <a
                className={linkClass}
                href={`https://github.com/${gitConfig.user}/${gitConfig.repo}`}
              >
                GitHub
              </a>
            </li>
            <li>
              <a
                className={linkClass}
                href="https://www.npmjs.com/package/@arcton/core"
              >
                npm
              </a>
            </li>
            <li>
              <a className={linkClass} href="/llms.txt">
                llms.txt
              </a>
            </li>
          </ul>
        </nav>
      </div>
    </footer>
  );
}
