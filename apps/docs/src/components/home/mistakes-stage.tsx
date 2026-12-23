"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";

export interface MistakeView {
  id: string;
  caption: string;
  lines: ReactNode[];
  /** Line and columns of what the compiler points at. */
  line: number;
  start: number;
  length: number;
  message: string;
}

/** The text stays put while the mistakes go by, and the one in front lights up. */
export function MistakesStage({
  mistakes,
  children,
}: {
  mistakes: MistakeView[];
  children: ReactNode;
}) {
  const [active, setActive] = useState(0);
  const figures = useRef<(HTMLElement | null)[]>([]);

  useEffect(() => {
    const sights = new IntersectionObserver(
      (entries) => {
        for (const { isIntersecting, target } of entries) {
          if (isIntersecting)
            setActive(figures.current.indexOf(target as HTMLElement));
        }
      },
      { rootMargin: "-50% 0px -50% 0px" },
    );
    for (const figure of figures.current) if (figure) sights.observe(figure);
    return () => sights.disconnect();
  }, []);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-x-16 gap-y-12 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <div className="lg:sticky lg:top-32 lg:self-start">
        {children}
        <ul className="mt-10 max-lg:hidden">
          {mistakes.map(({ id, caption }, i) => (
            <li key={id}>
              <a
                href={`#mistake-${id}`}
                className={cn(
                  "relative block py-3 pl-6 transition-colors duration-300 focus-visible:outline-2 focus-visible:outline-fd-ring",
                  i === active
                    ? "text-fd-foreground"
                    : "text-fd-muted-foreground hover:text-fd-foreground",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "absolute inset-y-2 left-0 w-0.5 origin-top rounded-full bg-ember shadow-[0_0_14px_2px_rgb(255_60_45/0.6)] transition-transform duration-500 motion-reduce:transition-none",
                    i !== active && "scale-y-0",
                  )}
                />
                {caption}
              </a>
            </li>
          ))}
        </ul>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-12 lg:gap-0">
        {mistakes.map(
          ({ id, caption, lines, line, start, length, message }, i) => {
            const lit = i === active;
            return (
              <figure
                key={id}
                id={`mistake-${id}`}
                ref={(node) => {
                  figures.current[i] = node;
                }}
                className="scroll-mt-[14vh] lg:pb-[24vh] lg:last:pb-[10vh]"
              >
                <figcaption className="mb-4 text-fd-foreground lg:sr-only">
                  {caption}
                </figcaption>
                <div className="relative overflow-hidden rounded-2xl bg-fd-card">
                  <span
                    aria-hidden
                    className={cn(
                      "absolute size-96 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[radial-gradient(circle,rgb(255_60_45/0.2),transparent_65%)] transition-opacity duration-700 motion-reduce:transition-none",
                      !lit && "opacity-0",
                    )}
                    style={{
                      left: `calc(1.75rem + ${start + length / 2} * 0.55rem)`,
                      top: `${1.75 + line * 1.75}rem`,
                    }}
                  />
                  <div className="relative overflow-x-auto p-7">
                    <pre className="w-max min-w-full font-mono text-[0.8125rem] leading-7 sm:text-[0.9375rem]">
                      <code>
                        {lines.map((content, n) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: the lines never change
                          <span key={n} className="block">
                            <span
                              className={cn("block", !lit && "lg:code-idle")}
                            >
                              <span className="code-line">{content}</span>
                            </span>
                            {n + 1 === line && (
                              <span
                                className="mb-3 block"
                                style={{ paddingLeft: `${start}ch` }}
                              >
                                <span
                                  aria-hidden
                                  className={cn(
                                    "block h-0.5 origin-left bg-ember transition-transform duration-500 motion-reduce:transition-none",
                                    !lit && "lg:scale-x-0",
                                  )}
                                  style={{ width: `${length}ch` }}
                                />
                                <span
                                  className={cn(
                                    "ml-2 block max-w-[min(30rem,64vw)] whitespace-normal border-l-2 pt-3 pl-3 text-[0.8125rem] leading-5 transition-colors duration-500",
                                    lit
                                      ? "border-ember text-ember"
                                      : "border-ember text-ember lg:border-fd-border lg:text-fd-muted-foreground",
                                  )}
                                >
                                  {message}
                                </span>
                              </span>
                            )}
                          </span>
                        ))}
                      </code>
                    </pre>
                  </div>
                </div>
              </figure>
            );
          },
        )}
      </div>
    </div>
  );
}
