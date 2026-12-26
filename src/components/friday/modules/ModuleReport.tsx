/**
 * What a module shows: its form, tiles, tables, charts and texts, drawn from plain view models
 * (electron/module-views.cjs) with the app's own components. Nothing of a module reaches the page as markup.
 */
import { Trash2 } from "lucide-react";
import { ActionButton, DataTable, EmptyState } from "@/components/friday/ui";
import type { ModuleView } from "@/lib/friday/module-views";
import { cn } from "@/lib/utils";
import { ModuleForm, type ModulePick } from "./ModuleForm";

function Chart({ view }: { view: Extract<ModuleView, { type: "chart" }> }) {
  const top = Math.max(...view.points.map((point) => Math.abs(point.value)), 0) || 1;
  const sum = view.points.reduce((total, point) => total + Math.abs(point.value), 0) || 1;
  if (view.kind === "line" && view.points.length > 1) {
    const values = view.points.map((point) => point.value);
    const low = Math.min(...values);
    const span = Math.max(...values) - low || 1;
    const path = values
      .map((value, i) => `${(i / (values.length - 1)) * 100},${29 - ((value - low) / span) * 28}`)
      .join(" ");
    const first = view.points[0]!;
    const last = view.points[view.points.length - 1]!;
    return (
      <figure>
        <svg
          viewBox="0 0 100 30"
          preserveAspectRatio="none"
          className="h-24 w-full"
          role="img"
          aria-label={`${view.title || "Line"}: ${view.points.map((point) => `${point.label} ${point.text}`).join(", ")}`}
        >
          <polyline
            points={path}
            fill="none"
            stroke="var(--color-primary)"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <figcaption className="flex justify-between gap-2 text-meta-sm text-muted-foreground">
          <span>
            {first.label}: {first.text}
          </span>
          <span>
            {last.label}: {last.text}
          </span>
        </figcaption>
      </figure>
    );
  }
  return (
    <ul className="space-y-2">
      {view.points.map((point, i) => (
        <li key={`${i}-${point.label}`}>
          <div className="flex items-baseline justify-between gap-2 text-sm">
            <span className="min-w-0 truncate" title={point.label}>
              {point.label}
            </span>
            <span className="shrink-0 text-muted-foreground">
              {point.text}
              {view.kind === "pie" ? ` · ${Math.round((Math.abs(point.value) / sum) * 100)}%` : ""}
            </span>
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
            <div
              className={cn("h-full rounded-full", point.value < 0 ? "bg-warning" : "bg-primary")}
              style={{
                width: `${(Math.abs(point.value) / (view.kind === "pie" ? sum : top)) * 100}%`,
              }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

function Table({
  view,
  busy,
  onRemove,
}: {
  view: Extract<ModuleView, { type: "table" }>;
  busy: boolean;
  onRemove?: ((collection: string, key: string) => void) | undefined;
}) {
  const { collection, keys } = view;
  const removable = Boolean(onRemove && collection && keys);
  const rows = view.cells.map((cells, i) => [
    ...cells.map((cell, j) => (
      <span
        key={view.columns[j]?.key}
        className={cn(
          "block max-w-96 truncate",
          view.columns[j]?.align === "right" && "text-right tabular-nums",
        )}
        title={cell}
      >
        {cell || "–"}
      </span>
    )),
    ...(removable
      ? [
          <ActionButton
            key="remove"
            icon={Trash2}
            label={`Remove ${cells[0] || "this record"}`}
            disabled={busy}
            onClick={() => onRemove!(collection!, keys![i]!)}
          />,
        ]
      : []),
  ]);
  return (
    <>
      <DataTable
        columns={[...view.columns.map((column) => column.label), ...(removable ? ["Do"] : [])]}
        rows={rows}
        rowKey={(i) => keys?.[i] || i}
        pinLast={removable}
      />
      {view.cut ? (
        <p className="text-meta text-muted-foreground">
          The first {view.cells.length} of {view.total} are shown.
        </p>
      ) : null}
    </>
  );
}

function Body({
  view,
  busy,
  disabled,
  onRun,
  onPick,
  onRemove,
}: ModuleReportProps & { view: ModuleView }) {
  switch (view.type) {
    case "form":
      return onRun ? (
        <ModuleForm
          view={view}
          busy={busy}
          disabled={disabled ?? false}
          onSubmit={onRun}
          {...(onPick ? { onPick } : {})}
        />
      ) : null;
    case "tiles":
      return (
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          {view.tiles.map((tile) => (
            <div key={tile.label} className="hud-tile min-w-0 rounded-surface px-3 py-1.5">
              <dt className="label-xs truncate text-muted-foreground">{tile.label}</dt>
              <dd
                className="truncate font-display text-base font-bold leading-tight text-foreground"
                title={tile.text}
              >
                {tile.text}
              </dd>
            </div>
          ))}
        </dl>
      );
    case "table":
      return view.cells.length ? (
        <Table view={view} busy={busy} onRemove={onRemove} />
      ) : (
        <EmptyState title={view.empty} />
      );
    case "chart":
      return view.points.length ? <Chart view={view} /> : <EmptyState title={view.empty} />;
    case "text":
      return <p className="whitespace-pre-wrap break-words text-sm">{view.text}</p>;
  }
}

export type ModuleReportProps = {
  busy: boolean;
  /** The module is off or cannot run: its form is shown and locked. */
  disabled?: boolean;
  onRun?: (action: string, args: Record<string, unknown>) => void;
  onPick?: ModulePick;
  /** Removes one saved record; left out where records are only shown. */
  onRemove?: (collection: string, key: string) => void;
};

export function ModuleReport({ views, ...props }: ModuleReportProps & { views: ModuleView[] }) {
  return (
    <div className="space-y-4">
      {views.map((view) => (
        <section key={view.id} aria-label={view.title || undefined}>
          {view.title ? <h3 className="label-xs mb-2 text-primary/70">{view.title}</h3> : null}
          <Body view={view} {...props} />
        </section>
      ))}
    </div>
  );
}
