"use client";

import { RotateCcw } from "lucide-react";
import { useParams } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { toLocale } from "@/lib/i18n";

export interface FlowStep {
  name: ReactNode;
  note?: ReactNode;
  /** What this step does on the way back. Any step with it draws a return. */
  after?: ReactNode;
  /** The step is tried and doesn't match, and the flow goes on. */
  miss?: boolean;
}

export interface FlowCase {
  label: string;
  /** Last step reached, every one by default. */
  stop?: number;
  /** The step that caused the stop. */
  miss?: number;
  result: string;
}

const STEP_MS = 320;

const copy = {
  en: {
    replay: "Replay",
    pick: "What happens",
    request: "Request",
    response: "Response",
  },
  es: {
    replay: "Repetir",
    pick: "Qué ocurre",
    request: "Request",
    response: "Respuesta",
  },
} as const;

/** A stretch of the light's path. It fills in the direction the light goes. */
function Rail({
  lit,
  back,
  turn,
}: {
  lit: boolean;
  back?: boolean;
  /** The light turns around at this step. */
  turn?: boolean;
}) {
  return (
    <span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-fd-border">
      <span
        className={cn(
          "absolute inset-x-0 top-0 transition-transform duration-300 ease-linear motion-reduce:transition-none",
          back ? "origin-bottom bg-gold" : "origin-top bg-aqua",
          lit ? "scale-y-100" : "scale-y-0",
          turn ? "h-1/2" : "h-full",
        )}
      />
    </span>
  );
}

function Dot({
  lit,
  miss,
  back,
}: {
  lit: boolean;
  miss?: boolean;
  back?: boolean;
}) {
  return (
    <span
      className={cn(
        "absolute top-1/2 left-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-4 ring-fd-background transition-[background-color,box-shadow] duration-200 motion-reduce:transition-none",
        !lit && "bg-fd-border",
        lit && miss && "bg-ember shadow-[0_0_16px_5px_var(--color-ember)]",
        lit &&
          !miss &&
          back &&
          "bg-gold shadow-[0_0_12px_2px_var(--color-gold)]",
        lit &&
          !miss &&
          !back &&
          "bg-aqua shadow-[0_0_12px_2px_var(--color-aqua)]",
      )}
    />
  );
}

export function Flow({
  steps,
  cases,
  enter,
  leave,
}: {
  steps: FlowStep[];
  cases?: FlowCase[];
  enter?: string;
  leave?: string;
}) {
  const t = copy[toLocale(String(useParams().lang))];
  const root = useRef<HTMLElement>(null);
  const [selected, setSelected] = useState(0);
  const current = cases?.[selected];
  const last = current?.stop ?? steps.length - 1;
  const returns = steps.some((step) => step.after !== undefined);
  // Down to the last step, and back up again when something runs after it.
  const total = returns ? last * 2 + 3 : last + 2;
  // Starts finished: without JavaScript it is still a readable diagram.
  const [position, setPosition] = useState(total);
  const done = position >= total;

  // biome-ignore lint/correctness/useExhaustiveDependencies: each step schedules the next
  useEffect(() => {
    if (done) return;
    const timer = setTimeout(() => setPosition((n) => n + 1), STEP_MS);
    return () => clearTimeout(timer);
  }, [done, position]);

  function play() {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setPosition(still ? Number.POSITIVE_INFINITY : 0);
  }

  useEffect(() => {
    if (!root.current) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (still) return;
    const sights = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        sights.disconnect();
        setPosition(0);
      },
      { rootMargin: "0px 0px -25% 0px" },
    );
    sights.observe(root.current);
    return () => sights.disconnect();
  }, []);

  const isMiss = (i: number) => steps[i]?.miss || current?.miss === i;

  return (
    <figure ref={root} className="not-prose my-8">
      <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        {cases && (
          <fieldset className="flex flex-wrap gap-x-5 gap-y-2">
            <legend className="sr-only">{t.pick}</legend>
            {cases.map((item, i) => (
              <button
                key={item.label}
                type="button"
                aria-pressed={i === selected}
                onClick={() => {
                  setSelected(i);
                  play();
                }}
                className={cn(
                  "border-b-2 py-1 transition-colors focus-visible:outline-2 focus-visible:outline-fd-ring focus-visible:outline-offset-2",
                  i === selected
                    ? "border-aqua text-fd-foreground"
                    : "border-transparent text-fd-muted-foreground hover:text-fd-foreground",
                )}
              >
                {item.label}
              </button>
            ))}
          </fieldset>
        )}
        <button
          type="button"
          onClick={play}
          className="ml-auto inline-flex items-center gap-1.5 py-1 text-fd-muted-foreground transition-colors hover:text-fd-foreground focus-visible:outline-2 focus-visible:outline-fd-ring"
        >
          <RotateCcw className="size-3.5" aria-hidden />
          {t.replay}
        </button>
      </div>

      <div className="text-sm">
        <div className="flex items-end justify-between gap-4 pb-1 font-mono text-fd-muted-foreground text-xs">
          <span>{enter ?? t.request}</span>
          {returns && (
            <span
              className={cn(
                "text-right transition-colors duration-300",
                done && "text-fd-foreground",
                done && current?.miss !== undefined && "text-ember",
              )}
            >
              {leave ?? t.response}
              {current && ` ${current.result}`}
            </span>
          )}
        </div>
        <ol>
          {steps.map((step, i) => {
            const down = position > i && i <= last;
            const up = returns && i <= last && position > last * 2 + 1 - i;
            const stopped = i > last;
            const now = position === i + 1 && !done;
            return (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: the steps never change
                key={i}
                className={cn(
                  "grid min-h-14 grid-cols-[1.25rem_minmax(0,1fr)] gap-x-4",
                  returns &&
                    "grid-cols-[1.25rem_minmax(0,1fr)_auto_1.25rem] sm:grid-cols-[1.25rem_minmax(0,1fr)_minmax(0,14rem)_1.25rem]",
                )}
              >
                <span aria-hidden className="relative">
                  <Rail lit={down} turn={returns && i === last} />
                  <Dot lit={down} miss={isMiss(i)} />
                </span>
                <span
                  className={cn(
                    "flex flex-col justify-center gap-x-4 rounded-md py-2 transition-[background-color,opacity] duration-300 sm:flex-row sm:items-baseline sm:justify-start sm:self-center",
                    now && "bg-aqua/10",
                    stopped && "opacity-55",
                  )}
                >
                  <span
                    className={cn(
                      "shrink-0 font-mono transition-colors duration-300 sm:w-44",
                      down ? "text-fd-foreground" : "text-fd-muted-foreground",
                      down && isMiss(i) && "text-ember",
                    )}
                  >
                    {step.name}
                  </span>
                  {step.note && (
                    <span className="min-w-0 text-fd-muted-foreground">
                      {step.note}
                    </span>
                  )}
                </span>
                {returns && (
                  <>
                    {/* A step that answers never gets to what follows next(). */}
                    {i === last ? (
                      <span
                        aria-hidden
                        className="-mr-6 ml-2 h-0.5 min-w-10 self-center bg-fd-border"
                      >
                        <span
                          className={cn(
                            "block h-full origin-left bg-linear-to-r from-aqua to-gold transition-transform duration-300 ease-linear motion-reduce:transition-none",
                            position > last + 1 ? "scale-x-100" : "scale-x-0",
                          )}
                        />
                      </span>
                    ) : (
                      <span
                        className={cn(
                          "self-center text-right transition-colors duration-300",
                          up
                            ? "text-fd-foreground"
                            : "text-fd-muted-foreground",
                          stopped && "opacity-55",
                        )}
                      >
                        {step.after}
                      </span>
                    )}
                    <span aria-hidden className="relative">
                      <Rail lit={up} back turn={i === last} />
                      {step.after && i !== last && <Dot lit={up} back />}
                    </span>
                  </>
                )}
              </li>
            );
          })}
        </ol>
        {!returns && (
          <p
            className={cn(
              "pt-1 font-mono text-xs transition-colors duration-300",
              done ? "text-fd-foreground" : "text-fd-muted-foreground",
            )}
          >
            {leave ?? t.response}
          </p>
        )}
      </div>
    </figure>
  );
}
