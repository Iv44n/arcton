import { toLocale } from "@/lib/i18n";
import { ogImage, ogSize } from "@/lib/og";

export const alt = "Arcton";
export const size = ogSize;
export const contentType = "image/png";

const copy = {
  en: [
    "Every request, in the order you wrote it",
    "A TypeScript backend framework for Bun and Node.js",
  ],
  es: [
    "Cada request, en el orden en que lo escribiste",
    "Un framework backend de TypeScript para Bun y Node.js",
  ],
} as const;

export default async function Image({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const [title, description] = copy[toLocale((await params).lang)];
  return ogImage(title, description);
}
