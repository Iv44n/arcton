# @arcton/docs

The documentation site, live at https://arcton-web.vercel.app. Built with Next.js and
[Fumadocs](https://fumadocs.dev), in English and Spanish.

## Development

```bash
bun install
bun run --filter './packages/*' build  # from the repository root
cd apps/docs
bun run dev                            # http://localhost:3000
```

The site itself doesn't need the packages built; the checks below do.

## Layout

| Path                                        | What it holds                                               |
| ------------------------------------------- | ----------------------------------------------------------- |
| `content/docs`                              | the pages: `page.mdx` in English, `page.es.mdx` in Spanish  |
| `content/docs/**/meta.json`                 | the sidebar order, with a `meta.es.json` twin               |
| `src/app/[lang]/(home)`                     | the landing page                                            |
| `src/app/[lang]/docs`                       | the documentation layout and pages                          |
| `src/app/llms.txt`, `src/app/llms-full.txt` | the docs as plain text, for LLMs                            |
| `src/lib/source.ts`                         | the content source                                          |
| `src/lib/i18n.ts`                           | the languages                                               |
| `src/proxy.ts`                              | language redirects, and Markdown for clients that prefer it |
| `scripts`                                   | the checks below                                            |

## Editing a page

Change both languages in the same commit. Every `ts` block is type-checked against the
packages, so it has to be a complete file, imports included; mark a deliberate fragment with
` ```ts no-check `.

Before opening a pull request, from `apps/docs`:

```bash
bun scripts/check-examples.ts      # type-checks every ts block
bun scripts/check-links.ts         # internal links and anchors
bun scripts/check-api-coverage.ts  # every public export is documented
bun scripts/check-home.ts          # the landing page's responses and compiler errors are real
bun run build
```
