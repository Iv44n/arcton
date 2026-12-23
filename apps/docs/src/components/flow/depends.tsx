import type { ReactNode } from "react";

/** Packages that depend on one other, with the light going towards it. */
export function Depends({
  from,
  to,
}: {
  from: { name: string; note?: ReactNode }[];
  to: { name: string; note?: ReactNode };
}) {
  return (
    <figure className="not-prose my-8 grid grid-cols-[minmax(0,1fr)_3rem_minmax(0,1fr)] items-stretch text-sm sm:grid-cols-[minmax(0,1fr)_8rem_minmax(0,1fr)]">
      <ul className="grid">
        {from.map(({ name, note }) => (
          <li
            key={name}
            className="flex min-h-14 flex-col justify-center py-2 text-right"
          >
            <span className="break-words font-mono text-fd-foreground">
              {name}
            </span>
            {note && <span className="text-fd-muted-foreground">{note}</span>}
          </li>
        ))}
      </ul>
      <svg
        aria-hidden="true"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="size-full px-2"
      >
        {from.map(({ name }, i) => {
          const y = ((i + 0.5) / from.length) * 100;
          const path = `M0 ${y} C55 ${y} 45 50 100 50`;
          return (
            <g key={name} fill="none" strokeWidth="2">
              <path
                d={path}
                vectorEffect="non-scaling-stroke"
                className="stroke-fd-border"
              />
              <path
                d={path}
                pathLength={100}
                vectorEffect="non-scaling-stroke"
                className="depends-light stroke-aqua"
                style={{ animationDelay: `${i * 0.35}s` }}
              />
            </g>
          );
        })}
      </svg>
      <div className="flex flex-col justify-center">
        <span className="break-words font-mono text-fd-foreground">
          {to.name}
        </span>
        {to.note && <span className="text-fd-muted-foreground">{to.note}</span>}
      </div>
    </figure>
  );
}
