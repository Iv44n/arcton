import Link from "next/link";
import { docsRoute } from "@/lib/shared";
import { CopyCommand } from "./copy-command";

const copy = {
  en: {
    title: "Your first route is one command away",
    text: "Choose Bun or Node.js, and open the project it creates.",
    cta: "Read the guide",
    copyLabel: "Copy command",
  },
  es: {
    title: "Tu primera ruta está a un comando",
    text: "Elige Bun o Node.js y abre el proyecto que crea.",
    cta: "Leer la guía",
    copyLabel: "Copiar comando",
  },
} as const;

export function Start({ locale }: { locale: "en" | "es" }) {
  const t = copy[locale];

  return (
    <section className="overflow-x-clip pt-16 pb-24">
      <div
        aria-hidden
        className="grow-x beam-x h-0.5 shadow-[0_0_28px_3px_rgb(190_240_225/0.4)]"
      />
      <div className="mx-auto flex w-full max-w-(--fd-layout-width) flex-col gap-10 px-4 pt-20 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h2 className="max-w-[18ch] text-balance font-medium text-[clamp(1.875rem,3.6vw,3.25rem)] text-fd-foreground leading-[1.08] tracking-[-0.035em]">
            {t.title}
          </h2>
          <p className="mt-5 text-fd-muted-foreground text-lg">{t.text}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/${locale}${docsRoute}/getting-started/first-server`}
            className="inline-flex h-11 items-center rounded-full bg-fd-foreground px-6 font-medium text-fd-background transition-colors hover:bg-aqua focus-visible:outline-2 focus-visible:outline-fd-ring focus-visible:outline-offset-2"
          >
            {t.cta}
          </Link>
          <CopyCommand command="bun create arcton" label={t.copyLabel} />
        </div>
      </div>
    </section>
  );
}
