import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The native select every Models block uses (same tokens as the Task routing selects). */
export const SELECT_CLASS =
  "h-8 rounded-ctl border border-border bg-surface px-2 text-meta text-foreground outline-none focus:border-primary/50 disabled:opacity-50";

/**
 * A caption for a setting the chat dock menu or Settings > AI also writes. It says so, so the owner knows there is one
 * setting and not a second copy that could disagree.
 */
export function SameSetting({ where, className }: { where: string; className?: string }) {
  return (
    <span data-same-setting="" className={cn("text-meta-sm text-muted-foreground", className)}>
      Same setting as {where}
    </span>
  );
}

/** One labelled row of a panel: the label in a narrow column, then the control and its words. */
export function FieldRow({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "grid items-start gap-x-4 gap-y-1.5 border-b border-primary/10 py-3 first:pt-0 last:border-b-0 last:pb-0 @2xl:grid-cols-[6.5rem_minmax(0,1fr)]",
        className,
      )}
    >
      <p className="label-xs pt-1.5 text-primary/80">{label}</p>
      <div className="min-w-0 space-y-1.5">{children}</div>
    </div>
  );
}
