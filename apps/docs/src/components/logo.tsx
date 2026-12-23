import { Arcton } from "@/components/icons/arcton";
import { appName } from "@/lib/shared";

export function Logo() {
  return (
    <span className="flex items-center gap-2">
      <Arcton className="size-5 text-fd-foreground" />
      <span className="font-display font-semibold text-fd-foreground text-base tracking-tight">
        {appName}
      </span>
    </span>
  );
}
