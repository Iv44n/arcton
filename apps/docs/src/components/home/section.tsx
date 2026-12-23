import type { ReactNode } from "react";

export function Heading({
  title,
  description,
}: {
  title: string;
  description: ReactNode;
}) {
  return (
    <>
      <h2 className="reveal max-w-[18ch] text-balance font-medium text-[clamp(1.875rem,3.6vw,3.25rem)] text-fd-foreground leading-[1.08] tracking-[-0.035em]">
        {title}
      </h2>
      <p className="reveal mt-6 max-w-[58ch] text-fd-muted-foreground text-lg leading-relaxed">
        {description}
      </p>
    </>
  );
}

export function Section({
  title,
  description,
  children,
}: {
  title: string;
  description: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="mx-auto w-full max-w-(--fd-layout-width) px-4 py-24 lg:py-32">
      <Heading title={title} description={description} />
      <div className="mt-14 lg:mt-16">{children}</div>
    </section>
  );
}
