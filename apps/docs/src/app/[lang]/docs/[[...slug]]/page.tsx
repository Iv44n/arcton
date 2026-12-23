import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
  MarkdownCopyButton,
  ViewOptionsPopover,
} from "fumadocs-ui/layouts/docs/page";
import { createRelativeLink } from "fumadocs-ui/mdx";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { InlineCode } from "@/components/inline-code";
import { getMDXComponents } from "@/components/mdx";
import { appName, gitConfig } from "@/lib/shared";
import {
  getPageImageUrl,
  getPageMarkdownUrl,
  languageUrls,
  source,
} from "@/lib/source";

export default async function Page(
  props: PageProps<"/[lang]/docs/[[...slug]]">,
) {
  const params = await props.params;
  const page = source.getPage(params.slug, params.lang);
  if (!page) notFound();

  const MDX = page.data.body;
  const markdownUrl = getPageMarkdownUrl(page).url;

  return (
    <DocsPage toc={page.data.toc} full={page.data.full}>
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription className="mb-0">
        <InlineCode>{page.data.description}</InlineCode>
      </DocsDescription>
      <div className="flex flex-row gap-2 items-center border-b pb-6">
        <MarkdownCopyButton markdownUrl={markdownUrl} />
        <ViewOptionsPopover
          markdownUrl={markdownUrl}
          githubUrl={`https://github.com/${gitConfig.user}/${gitConfig.repo}/blob/${gitConfig.branch}/apps/docs/content/docs/${page.path}`}
        />
      </div>
      <DocsBody>
        <MDX
          components={getMDXComponents({
            // this allows you to link to other pages with relative file paths
            a: createRelativeLink(source, page),
          })}
        />
      </DocsBody>
    </DocsPage>
  );
}

export async function generateStaticParams() {
  return source.generateParams();
}

export async function generateMetadata(
  props: PageProps<"/[lang]/docs/[[...slug]]">,
): Promise<Metadata> {
  const params = await props.params;
  const page = source.getPage(params.slug, params.lang);
  if (!page) notFound();

  // Descriptions may hold inline code, which metadata shows as is.
  const description = page.data.description?.replaceAll("`", "");

  return {
    title: page.data.title,
    description,
    alternates: {
      canonical: page.url,
      languages: languageUrls(page.slugs),
    },
    openGraph: {
      type: "article",
      siteName: appName,
      locale: params.lang,
      url: page.url,
      title: page.data.title,
      description,
      images: getPageImageUrl(page).url,
    },
    twitter: { card: "summary_large_image" },
  };
}
