"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";

export function CopyCommand({
  command,
  label,
}: {
  command: string;
  label: string;
}) {
  const [copied, setCopied] = useState(false);

  async function onCopy() {
    await navigator.clipboard.writeText(command);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  const Icon = copied ? Check : Copy;

  return (
    <button
      type="button"
      onClick={onCopy}
      aria-label={`${label}: ${command}`}
      className="inline-flex h-11 items-center gap-3 rounded-full px-5 font-mono text-fd-foreground text-sm transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-fd-ring focus-visible:outline-offset-2"
    >
      {command}
      <Icon className="size-4 text-fd-muted-foreground" aria-hidden />
    </button>
  );
}
