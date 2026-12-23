import { highlight } from "fumadocs-core/highlight";
import { Fragment, type ReactNode } from "react";

/** One highlighted node per line, so each can be styled on its own. */
export function highlightLines(code: string): Promise<ReactNode[]> {
  return Promise.all(
    code.split("\n").map(async (line, i) => {
      const tokens = await highlight(line, {
        lang: "ts",
        themes: { light: "github-light-high-contrast", dark: "github-dark" },
        defaultColor: false,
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
