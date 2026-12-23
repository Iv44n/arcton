/** Text where `backticks` mark code, as in a frontmatter description. */
export function InlineCode({ children = "" }: { children?: string }) {
  return children.split("`").map((part, i) =>
    i % 2 === 1 ? (
      <code key={part} className="font-mono text-[0.9em]">
        {part}
      </code>
    ) : (
      part
    ),
  );
}
