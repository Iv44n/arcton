import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export function Section({
  title,
  description,
  children,
  beside = false,
}: {
  title: string;
  description: ReactNode;
  children: ReactNode;
  /** Puts the text to the left of the content on wide screens. */
  beside?: boolean;
}) {
  return (
    <section className="border-fd-border border-t">
      <div
        className={cn(
          "mx-auto w-full max-w-(--fd-layout-width) px-4 py-20 lg:py-24",
          beside && "lg:grid lg:grid-cols-[2fr_3fr] lg:gap-16",
        )}
      >
        <div>
          <h2 className="max-w-[24ch] text-balance font-semibold text-3xl text-fd-foreground leading-tight tracking-tight sm:text-4xl">
            {title}
          </h2>
          <p className="mt-4 max-w-[62ch] text-fd-muted-foreground leading-relaxed">
            {description}
          </p>
        </div>
        <div className={cn("mt-10", beside && "lg:mt-0")}>{children}</div>
      </div>
    </section>
  );
}
