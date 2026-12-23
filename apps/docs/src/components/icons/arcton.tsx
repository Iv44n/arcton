import type { SVGProps } from "react";

// A flat fill, not a gradient: an SVG gradient is looked up by id, and stops
// painting when the first copy of the icon on the page is hidden.
export function Arcton(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="14 14 72 72" fill="currentColor" aria-hidden {...props}>
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M50 14 A36 36 0 1 1 50 86 A36 36 0 1 1 50 14 Z M56 24 A20 20 0 1 1 56 64 A20 20 0 1 1 56 24 Z"
      />
    </svg>
  );
}
