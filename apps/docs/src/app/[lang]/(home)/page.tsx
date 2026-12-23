import type { Metadata } from "next";
import { Benchmark } from "@/components/home/benchmark";
import { Hero } from "@/components/home/hero";
import { Included } from "@/components/home/included";
import { Mistakes } from "@/components/home/mistakes";
import { Schema } from "@/components/home/schema";
import { Start } from "@/components/home/start";
import { i18n, toLocale } from "@/lib/i18n";
import { appName } from "@/lib/shared";

const copy = {
  en: {
    title: `${appName} — TypeScript backend framework for Bun and Node.js`,
    description:
      "A TypeScript backend framework for Bun and Node.js. Routes type themselves, and every request runs in the order you wrote it.",
  },
  es: {
    title: `${appName} — Framework backend de TypeScript para Bun y Node.js`,
    description:
      "Un framework backend de TypeScript para Bun y Node.js. Las rutas se tipan solas y cada request corre en el orden en que lo escribiste.",
  },
} as const;

export default async function HomePage({ params }: PageProps<"/[lang]">) {
  const locale = toLocale((await params).lang);

  return (
    <>
      <Hero locale={locale} />
      <Schema locale={locale} />
      <Mistakes locale={locale} />
      <Benchmark locale={locale} />
      <Included locale={locale} />
      <Start locale={locale} />
    </>
  );
}

export function generateStaticParams() {
  return i18n.languages.map((lang) => ({ lang }));
}

export async function generateMetadata({
  params,
}: PageProps<"/[lang]">): Promise<Metadata> {
  const lang = toLocale((await params).lang);
  const t = copy[lang];

  return {
    title: { absolute: t.title },
    description: t.description,
    alternates: {
      canonical: `/${lang}`,
      languages: Object.fromEntries(i18n.languages.map((l) => [l, `/${l}`])),
    },
    openGraph: {
      type: "website",
      siteName: appName,
      locale: lang,
      url: `/${lang}`,
      title: t.title,
      description: t.description,
    },
    twitter: {
      card: "summary_large_image",
      title: t.title,
      description: t.description,
    },
  };
}
