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
      <fieldset className="flex flex-wrap gap-x-7 gap-y-3">
        <legend className="sr-only">{pick}</legend>
        {scenarios.map((s) => (
          <button
            key={s.id}
            type="button"
            aria-pressed={s.id === scenario.id}
            onClick={() => setSelected(s.id)}
            className={cn(
              "py-1 transition-colors focus-visible:outline-2 focus-visible:outline-fd-ring focus-visible:outline-offset-4",
              s.id === scenario.id
                ? "text-fd-foreground"
                : "text-fd-muted-foreground hover:text-fd-foreground",
            )}
          >
            {s.label}
          </button>
        ))}
      </fieldset>

      <dl className="mt-12">
        {scenario.results.map(({ name, perSecond }) => {
          const own = name === "Arcton";
          return (
            <div
              key={name}
              className={cn(
                "relative flex items-baseline justify-between gap-4 pt-5 pb-3",
                own ? "text-fd-foreground" : "text-fd-muted-foreground",
              )}
            >
              <dt className={cn("text-lg", own && "font-medium")}>{name}</dt>
              <dd className="font-display text-lg tabular-nums">
                {format.format(perSecond)}
              </dd>
              <span
                aria-hidden
                className={cn(
                  "grow-x absolute bottom-0 left-0 rounded-full transition-[width] duration-500 ease-out motion-reduce:transition-none",
                  own
                    ? "h-[3px] beam-x shadow-[0_0_20px_1px_rgb(160_235_215/0.45)]"
                    : "h-px bg-linear-to-r from-white/15 to-white/70",
                )}
                style={{ width: `${(perSecond / longest) * 100}%` }}
              />
            </div>
          );
        })}
      </dl>
      <p className="mt-8 text-fd-muted-foreground text-sm">{unit}</p>
    </div>
  );
}
