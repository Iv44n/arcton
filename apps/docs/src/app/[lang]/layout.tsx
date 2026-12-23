import type { TranslationsAPI } from "fumadocs-core/i18n";
import { i18nProvider } from "fumadocs-ui/i18n";
import { RootProvider } from "fumadocs-ui/provider/next";
import type { Metadata } from "next";
import {
  JetBrains_Mono,
  Zalando_Sans,
  Zalando_Sans_Expanded,
} from "next/font/google";
import { translations } from "@/lib/layout.shared";
import { appName, siteUrl } from "@/lib/shared";
import "../global.css";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: { default: appName, template: `%s — ${appName}` },
};

const sans = Zalando_Sans({
  subsets: ["latin"],
  variable: "--font-body",
});
const display = Zalando_Sans_Expanded({
  subsets: ["latin"],
  variable: "--font-wide",
});
const mono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-code",
});

export default async function Layout({
  params,
  children,
}: LayoutProps<"/[lang]">) {
  const { lang } = await params;

  return (
    <html
      lang={lang}
      className={`${sans.variable} ${display.variable} ${mono.variable}`}
      suppressHydrationWarning
    >
      <body className="flex min-h-screen flex-col font-sans">
        {/* i18nProvider's default Keys=string is contravariant over ours (closed to
            the translations we actually add) — safe at runtime, since those are
            exactly the keys the UI ever looks up. */}
        <RootProvider
          i18n={i18nProvider(
            translations as TranslationsAPI<"en" | "es">,
            lang,
          )}
        >
          {children}
        </RootProvider>
      </body>
    </html>
  );
}
