"use client";

import { type ReactNode, useEffect, useMemo, useState } from "react";
import { InlineCode } from "@/components/inline-code";
import { cn } from "@/lib/cn";
import { type DemoRequest, demoStages } from "@/lib/home/demo";
import { Scene } from "./scene";

const STEP_MS = 300;
/** Height of a line of code, in rem. */
const LINE = 1.75;

export interface TracerCopy {
  pick: string;
  code: string;
  response: string;
  requests: Record<DemoRequest["id"], { label: string; why: string }>;
}

const REASONS: Record<number, string> = {
  200: "OK",
  400: "Bad Request",
  401: "Unauthorized",
};

const LABELS = demoStages.map((stage) => stage.label);

export function Tracer({
  lines,
  requests,
  copy,
  children,
}: {
  lines: ReactNode[];
  requests: DemoRequest[];
  copy: TracerCopy;
  /** The page's title, over the scene. */
  children: ReactNode;
}) {
  const [selected, setSelected] = useState(0);
  // Starts finished: without JavaScript, or before it loads, it all reads fine.
  const [reached, setReached] = useState(requests[0]?.steps.length ?? 0);
  const request = requests[selected] as DemoRequest;
  const done = reached >= request.steps.length;
  const rejected = request.response.status >= 400;

  const scene = useMemo(
    () => ({
      path: request.steps.map(([first]) =>
        demoStages.findIndex((stage) => stage.line === first),
      ),
      reached,
      rejected,
    }),
    [request, reached, rejected],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: each step schedules the next
  useEffect(() => {
    if (done) return;
    const timer = setTimeout(() => setReached((n) => n + 1), STEP_MS);
    return () => clearTimeout(timer);
  }, [done, reached]);

  function send(index: number) {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setSelected(index);
    setReached(still ? (requests[index]?.steps.length ?? 0) : 0);
  }

  const ran = request.steps.slice(0, reached);
  const [front = 0] = ran.at(-1) ?? [];

  return (
    <>
      <section className="relative -mt-14 flex min-h-[max(100svh,50rem)] flex-col">
        <Scene state={scene} labels={LABELS} />
        <div className="pointer-events-none relative mx-auto flex w-full max-w-(--fd-layout-width) flex-1 flex-col justify-between px-4 pt-28 pb-10 lg:pt-32 [&_a]:pointer-events-auto [&_button]:pointer-events-auto">
          {children}
          <fieldset className="mt-[22rem] lg:mt-0">
            <legend className="mb-3 text-fd-muted-foreground text-sm">
              {copy.pick}
            </legend>
            <div className="grid grid-cols-2 gap-x-6 gap-y-5 lg:flex lg:gap-x-12">
              {requests.map((item, index) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={index === selected}
                  onClick={() => send(index)}
                  className={cn(
                    "flex flex-col items-start text-left transition-colors focus-visible:outline-2 focus-visible:outline-fd-ring focus-visible:outline-offset-4",
                    index === selected
                      ? "text-fd-foreground"
                      : "text-fd-muted-foreground hover:text-fd-foreground",
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "mb-3 block h-0.5 w-full origin-left rounded-full beam-x transition-transform duration-500 ease-out motion-reduce:transition-none",
                      index === selected
                        ? "shadow-[0_0_14px_1px_rgb(255_214_160/0.5)]"
                        : "scale-x-0",
                    )}
                  />
                  <span className="block font-mono text-sm lg:text-base">
                    {item.method} {item.path}
                  </span>
                  <span className="mt-1 block text-sm">
                    {copy.requests[item.id].label}
                  </span>
                </button>
              ))}
            </div>
          </fieldset>
        </div>
      </section>

      <div className="mx-auto grid w-full max-w-(--fd-layout-width) gap-x-16 gap-y-12 px-4 pt-16 pb-28 lg:grid-cols-[minmax(0,1fr)_22rem] lg:pt-24">
        <section
          className="-ml-4 overflow-x-auto py-3 pl-4"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls sideways on narrow screens
          tabIndex={0}
          aria-label={copy.code}
        >
          <pre
            className="relative w-max min-w-full pl-10 font-mono text-[0.8125rem] sm:text-[0.9375rem]"
            style={{ lineHeight: `${LINE}rem` }}
          >
            <span
              aria-hidden
              className="absolute top-0 left-2 w-0.5 beam-y shadow-[0_0_14px_1px_rgb(255_214_160/0.45)] transition-[height] duration-300 ease-out motion-reduce:transition-none"
              style={{ height: `${Math.max(0, (front - 0.5) * LINE)}rem` }}
            />
            {ran.map(([first], i) => {
              const stopped = rejected && i === request.steps.length - 1;
              return (
                <span
                  key={first}
                  aria-hidden
                  className={cn(
                    "absolute left-[5px] size-2 rounded-full",
                    stopped
                      ? "bg-ember shadow-[0_0_18px_5px_rgb(255_60_45/0.8)]"
                      : "bg-white shadow-[0_0_14px_3px_rgb(190_240_225/0.7)]",
                  )}
                  style={{ top: `calc(${(first - 0.5) * LINE}rem - 4px)` }}
                />
              );
            })}
            <code>
              {lines.map((line, i) => {
                const number = i + 1;
                const lit = ran.some(
                  ([first, last]) => number >= first && number <= last,
                );
                return (
                  <span
                    key={number}
                    className={cn("block", !lit && "code-idle")}
                    style={{ minHeight: `${LINE}rem` }}
                  >
                    <span className="code-line">{line}</span>
                  </span>
                );
              })}
            </code>
          </pre>
        </section>

        <div
          className="lg:sticky lg:top-28 lg:self-start"
          aria-live="polite"
          aria-busy={!done}
        >
          <h2 className="sr-only">{copy.response}</h2>
          <div
            className={cn(
              "transition-opacity duration-200 motion-reduce:transition-none",
              done ? "opacity-100" : "opacity-0",
            )}
          >
            <p
              className={cn(
                "font-display font-medium text-8xl leading-none tracking-[-0.05em]",
                rejected ? "text-ember" : "text-fd-foreground",
              )}
            >
              {request.response.status}
            </p>
            <p className="mt-2 text-fd-muted-foreground text-lg">
              {REASONS[request.response.status]}
            </p>
            <pre className="mt-8 whitespace-pre-wrap break-words font-mono text-[0.8125rem] text-fd-foreground leading-6">
              {request.response.body}
            </pre>
            <dl className="mt-4 font-mono text-[0.8125rem] text-fd-muted-foreground leading-6">
              {request.response.headers.map(([name, value]) => (
                <div key={name}>
                  <dt className="inline">{name}: </dt>
                  <dd className="inline break-words">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-8 text-fd-foreground leading-relaxed">
              <InlineCode>{copy.requests[request.id].why}</InlineCode>
            </p>
          </div>
        </div>
      </div>
    </>
  );
}
