"use client";

import { useState } from "react";
import { cn } from "@/lib/cn";

export interface ChartScenario {
  id: string;
  label: string;
  /** Requests a core can answer per second, best first. */
  results: { name: string; perSecond: number }[];
}

export function BenchmarkChart({
  scenarios,
  locale,
  pick,
  unit,
}: {
  scenarios: ChartScenario[];
  locale: string;
  pick: string;
  unit: string;
}) {
  const [selected, setSelected] = useState(scenarios[0]?.id);
  const scenario = scenarios.find((s) => s.id === selected) ?? scenarios[0];
  if (!scenario) return null;

  // One scale for every scenario, so switching compares them too.
  const longest = Math.max(
    ...scenarios.flatMap((s) => s.results.map((r) => r.perSecond)),
  );
  const format = new Intl.NumberFormat(locale, {
    maximumSignificantDigits: 3,
    useGrouping: "always",
  });

  return (
    <div>
      <fieldset className="flex flex-wrap gap-1">
        <legend className="sr-only">{pick}</legend>
        {scenarios.map((s) => (
          <button
            key={s.id}
            type="button"
            aria-pressed={s.id === scenario.id}
            onClick={() => setSelected(s.id)}
            className={cn(
              "rounded-md px-3 py-1.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-fd-ring",
              s.id === scenario.id
                ? "bg-fd-foreground text-fd-background"
                : "text-fd-muted-foreground hover:bg-fd-accent hover:text-fd-foreground",
            )}
          >
            {s.label}
          </button>
        ))}
      </fieldset>

      <p className="mt-8 text-fd-muted-foreground text-sm">{unit}</p>
      <dl className="mt-4 grid gap-y-3">
        {scenario.results.map(({ name, perSecond }) => {
          const own = name === "Arcton";
          return (
            <div
              key={name}
              className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-x-3"
            >
              <dt
                className={cn(
                  "text-sm",
                  own
                    ? "font-semibold text-fd-foreground"
                    : "text-fd-muted-foreground",
                )}
              >
                {name}
              </dt>
              <dd className="flex items-center gap-3 border-fd-border border-l">
                <span
                  aria-hidden
                  className={cn(
                    "h-5 rounded-r transition-[width] duration-300 motion-reduce:transition-none",
                    own ? "bg-star-fill" : "bg-bar",
                  )}
                  // The widest bar leaves room for its own number.
                  style={{
                    width: `calc((100% - 5rem) * ${perSecond / longest})`,
                  }}
                />
                <span className="text-fd-foreground text-sm tabular-nums">
                  {format.format(perSecond)}
                </span>
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}
