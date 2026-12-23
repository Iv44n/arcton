"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { Logo } from "@/components/logo";
import { toLocale } from "@/lib/i18n";
import { docsRoute } from "@/lib/shared";

const copy = {
  en: {
    title: "This route isn’t registered",
    text: "The page may have moved, or the link has a typo.",
    docs: "Go to the documentation",
    home: "Go to the home page",
  },
  es: {
    title: "Esta ruta no está registrada",
    text: "Puede que la página se haya movido o que el enlace tenga una errata.",
    docs: "Ir a la documentación",
    home: "Ir al inicio",
  },
} as const;

export default function NotFound() {
  const locale = toLocale(String(useParams().lang));
  const t = copy[locale];

  return (
    <main className="mx-auto flex w-full max-w-(--fd-layout-width) flex-1 flex-col justify-center px-4 py-24">
      <Logo />
      <h1 className="mt-10 text-balance font-semibold text-4xl text-fd-foreground tracking-tight sm:text-5xl">
        {t.title}
      </h1>
      <p className="mt-4 text-fd-muted-foreground text-lg">{t.text}</p>
      <div className="mt-8 flex flex-wrap gap-6 font-medium text-fd-primary underline underline-offset-4">
        <Link href={`/${locale}${docsRoute}`}>{t.docs}</Link>
        <Link href={`/${locale}`}>{t.home}</Link>
      </div>
    </main>
  );
}
