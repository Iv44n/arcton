import { defineI18n } from "fumadocs-core/i18n";

export const i18n = defineI18n({
  defaultLanguage: "en",
  languages: ["en", "es"],
});

export type Locale = (typeof i18n.languages)[number];

export function toLocale(lang: string): Locale {
  return i18n.languages.find((l) => l === lang) ?? i18n.defaultLanguage;
}
