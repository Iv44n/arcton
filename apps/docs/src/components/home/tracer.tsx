"use client";

import { type ReactNode, useEffect, useState } from "react";
import { InlineCode } from "@/components/inline-code";
import { cn } from "@/lib/cn";
import type { DemoRequest } from "@/lib/home/demo";

const STEP_MS = 260;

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

export function Tracer({
  lines,
  requests,
  copy,
}: {
  lines: ReactNode[];
  requests: DemoRequest[];
  copy: TracerCopy;
}) {
  const [selected, setSelected] = useState(0);
  // Starts finished: without JavaScript, or before it loads, it all reads fine.
  const [reached, setReached] = useState(requests[0]?.steps.length ?? 0);
  const request = requests[selected] as DemoRequest;
  const total = request.steps.length;
  const done = reached >= total;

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

  function stepOf(line: number): number {
    return request.steps.findIndex(
      ([first, last]) => line >= first && line <= last,
    );
  }

  return (
    <div className="grid overflow-hidden rounded-lg border border-fd-border bg-fd-card lg:grid-cols-[17rem_minmax(0,1fr)_19rem]">
      <fieldset className="border-fd-border border-b p-3 lg:border-r lg:border-b-0">
        <legend className="float-left mb-2 w-full px-2 pt-1 font-medium text-fd-muted-foreground text-sm">
          {copy.pick}
        </legend>
        <div className="clear-both grid gap-1 sm:grid-cols-2 lg:grid-cols-1">
          {requests.map((item, index) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={index === selected}
              onClick={() => send(index)}
              className={cn(
                "rounded-md px-2 py-2 text-left transition-colors",
                "focus-visible:outline-2 focus-visible:outline-fd-ring",
                index === selected ? "bg-fd-accent" : "hover:bg-fd-muted",
              )}
            >
              <span className="block font-mono text-fd-foreground text-sm">
                {item.method} {item.path}
              </span>
              <span className="mt-0.5 block text-fd-muted-foreground text-sm">
                {copy.requests[item.id].label}
              </span>
            </button>
          ))}
        </div>
      </fieldset>

      <section
        className="overflow-x-auto py-4"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls sideways on narrow screens
        tabIndex={0}
        aria-label={copy.code}
      >
        <pre className="w-max min-w-full font-mono text-[0.8125rem] leading-6">
          <code>
            {lines.map((line, i) => {
              const number = i + 1;
              const step = stepOf(number);
              const ran = step >= 0 && step < reached;
              const starts = ran && request.steps[step]?.[0] === number;
              return (
                <span
                  key={number}
                  className={cn(
                    "flex min-h-6 border-l-2 pr-6 transition-[background-color,border-color] duration-200 motion-reduce:transition-none",
                    ran
                      ? "border-star-fill bg-star-wash/60"
                      : "code-idle border-transparent",
                  )}
                >
                  <span className="w-11 shrink-0 select-none pr-3 text-right">
                    {starts && (
                      <span className="inline-grid size-5 place-items-center rounded-full bg-star-fill font-sans font-semibold text-fd-primary-foreground text-xs">
                        {step + 1}
                      </span>
                    )}
                  </span>
                  <span className="code-line">{line}</span>
                </span>
              );
            })}
          </code>
        </pre>
      </section>

      <div
        className="border-fd-border border-t p-5 lg:border-t-0 lg:border-l"
        aria-live="polite"
        aria-busy={!done}
      >
        <p className="font-medium text-fd-muted-foreground text-sm">
          {copy.response}
        </p>
        <div
          className={cn(
            "transition-opacity duration-200 motion-reduce:transition-none",
            done ? "opacity-100" : "opacity-0",
          )}
        >
          <p className="mt-2 font-display font-semibold text-2xl text-fd-foreground">
            {request.response.status}{" "}
            <span className="font-normal">
              {REASONS[request.response.status]}
            </span>
          </p>
          <dl className="mt-3 font-mono text-xs leading-5">
            {request.response.headers.map(([name, value]) => (
              <div key={name} className="flex flex-wrap gap-x-1.5">
                <dt className="text-fd-muted-foreground">{name}:</dt>
                <dd className="break-all text-fd-foreground">{value}</dd>
              </div>
            ))}
          </dl>
          <pre className="mt-3 whitespace-pre-wrap break-words rounded-md bg-fd-muted p-3 font-mono text-fd-foreground text-xs leading-5">
            {request.response.body}
          </pre>
          <p className="mt-4 text-fd-muted-foreground text-sm leading-relaxed">
            <InlineCode>{copy.requests[request.id].why}</InlineCode>
          </p>
        </div>
      </div>
    </div>
  );
}
