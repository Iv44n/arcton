import type { MetadataRoute } from "next";
import { i18n } from "@/lib/i18n";
import { siteUrl } from "@/lib/shared";
import { languageUrls, source } from "@/lib/source";

export default function sitemap(): MetadataRoute.Sitemap {
  const absolute = (urls: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(urls).map(([lang, url]) => [lang, `${siteUrl}${url}`]),
    );
  const home = absolute(
    Object.fromEntries(i18n.languages.map((lang) => [lang, `/${lang}`])),
  );

  return [
    ...Object.values(home).map((url) => ({
      url,
      alternates: { languages: home },
    })),
    ...source.getPages().map((page) => ({
      url: `${siteUrl}${page.url}`,
      alternates: { languages: absolute(languageUrls(page.slugs)) },
    })),
  ];
}
