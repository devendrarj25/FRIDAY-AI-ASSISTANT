/** The answer of a step as the owner reads it: named values as lines, a list of records as a table, text as text. */
import { DataTable } from "@/components/friday/ui";
import { cellText, isRow, valueText } from "./run-model";

const ROWS = 50;
const COLUMNS = 6;
const PRE =
  "max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-ctl border border-border/60 bg-background p-2 text-data-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

function Table({ rows, name }: { rows: Record<string, unknown>[]; name: string }) {
  const columns = [...new Set(rows.slice(0, ROWS).flatMap((row) => Object.keys(row)))].slice(
    0,
    COLUMNS,
  );
  return (
    <div role="group" aria-label={name} className="max-h-72 overflow-auto">
      <DataTable
        step={ROWS}
        columns={columns}
        rows={rows.map((row) =>
          columns.map((column) => (
            <span
              key={column}
              className="block max-w-[18rem] truncate text-note text-foreground"
              title={cellText(row[column])}
            >
              {cellText(row[column])}
            </span>
          )),
        )}
      />
    </div>
  );
}

export function ValueView({ value, name }: { value: unknown; name: string }) {
  if (Array.isArray(value) && value.length && value.every(isRow))
    return <Table rows={value} name={name} />;
  if (isRow(value) && Object.keys(value).length > 1)
    return (
      <dl
        aria-label={name}
        className="grid max-h-96 gap-x-3 gap-y-1 overflow-auto rounded-ctl border border-border/60 bg-background p-2 sm:grid-cols-[minmax(7rem,auto)_minmax(0,1fr)]"
      >
        {Object.entries(value).map(([key, item]) => (
          <div key={key} className="contents">
            <dt className="text-note text-muted-foreground">{key}</dt>
            <dd className="min-w-0 whitespace-pre-wrap break-words text-note text-foreground">
              {Array.isArray(item) && item.length && item.every(isRow) ? (
                <Table rows={item} name={key} />
              ) : (
                valueText(item).slice(0, 8000) || "—"
              )}
            </dd>
          </div>
        ))}
      </dl>
    );
  return (
    <pre tabIndex={0} aria-label={name} className={PRE}>
      {valueText(value).slice(0, 20_000)}
    </pre>
  );
}
