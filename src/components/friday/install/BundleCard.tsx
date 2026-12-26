import type { ReactNode } from "react";
import { StatusPill } from "@/components/friday/ui";

/** One bundle: what it holds, its size, and the one button that queues it (after a confirmation). */
export function BundleCard({
  title,
  detail,
  lines,
  tone,
  children,
}: {
  title: string;
  detail: string;
  lines: string[];
  tone: "primary" | "accent" | "magenta";
  children: ReactNode;
}) {
  return (
    <article
      aria-label={title}
      className="flex min-w-0 flex-col gap-2 rounded-surface border border-border/60 bg-muted/20 p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        <StatusPill label={detail} tone={tone} />
      </div>
      <ul className="min-w-0 flex-1 space-y-0.5 text-meta text-muted-foreground">
        {lines.slice(0, 6).map((line) => (
          <li key={line} className="truncate" title={line}>
            {line}
          </li>
        ))}
        {lines.length > 6 ? <li>and {lines.length - 6} more</li> : null}
      </ul>
      <div>{children}</div>
    </article>
  );
}
