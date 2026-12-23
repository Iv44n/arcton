import { highlight } from "fumadocs-core/highlight";
import { Fragment, type ReactNode } from "react";

/** Grays for the grammar and gold for the values, on the page's black. */
const theme = {
  name: "arcton",
  type: "dark" as const,
  colors: { "editor.background": "#050506", "editor.foreground": "#c9cbd3" },
  settings: [
    { settings: { foreground: "#c9cbd3" } },
    {
      scope: ["keyword", "storage", "punctuation", "keyword.operator"],
      settings: { foreground: "#8b8d98" },
    },
    {
      scope: ["entity.name.function", "support.function", "entity.name.type"],
      settings: { foreground: "#ffffff" },
    },
    {
      scope: ["string", "constant.numeric", "constant.language"],
      settings: { foreground: "#ffd19a" },
    },
  ],
};

/** One highlighted node per line, so each can be styled on its own. */
export function highlightLines(code: string): Promise<ReactNode[]> {
  return Promise.all(
    code.split("\n").map(async (line, i) => {
      const tokens = await highlight(line, {
        lang: "ts",
        theme,
        components: {
          pre: ({ children }) => <>{children}</>,
          code: ({ children }) => <>{children}</>,
        },
      });
      // biome-ignore lint/suspicious/noArrayIndexKey: the lines never change
      return <Fragment key={`${i}:${line}`}>{tokens}</Fragment>;
    }),
  );
}
