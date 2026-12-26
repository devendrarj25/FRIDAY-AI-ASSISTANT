/** A module as the small app the owner uses: which forms it has, what a form runs first, and its report and records as files. Pure. */
import type { ToolParamsSchema } from "@/lib/friday/capability-trees";
import type {
  ModuleCollection,
  ModuleFormView,
  ModuleReportAnswer,
  ModuleView,
} from "@/lib/friday/module-views";

/** One thing a module can do, as `modules:list` and `modules:report` give it. */
export type ModuleAct = {
  name: string;
  title: string;
  summary: string;
  risk: "safe" | "write" | "exec";
  params: ToolParamsSchema;
  example: Record<string, unknown>;
  /** The action that shows first what this one would do. */
  preview?: string;
};
export type ModuleApp = ModuleReportAnswer & { actions?: ModuleAct[] };

/** What `modules:list` says of one module beyond the shared listing. */
export type ModuleListing = {
  id: string;
  title?: string;
  icon?: string;
  runnable?: boolean;
  actions?: ModuleAct[];
  data?: Record<string, { title?: string }>;
};

/** What `modules:invoke` answers. */
export type ModuleAnswer = {
  ok: boolean;
  action?: string;
  value?: unknown;
  views?: ModuleView[];
  saved?: number;
  folder?: string;
  private?: boolean;
  ms?: number;
  error?: string;
  denied?: boolean;
  disabled?: boolean;
  needsInput?: string[];
  needsInstall?: { bin?: string; catalogId?: string; name?: string };
};

export type AppForm = {
  form: ModuleFormView;
  act: ModuleAct;
  /** Runs first and only looks; `act` follows on the owner's word, with the same values. */
  preview: ModuleAct | undefined;
};

/**
 * The forms of an app: one for each thing it does, with the module's own words where it wrote a form. An action that is
 * only the look before another one has no form of its own; that other form starts with it.
 */
export function formsOf(app: ModuleApp): AppForm[] {
  const actions = app.actions ?? [];
  const looks = new Set(actions.map((act) => act.preview).filter(Boolean));
  const written = (app.views ?? []).filter((view): view is ModuleFormView => view.type === "form");
  return actions
    .filter((act) => !looks.has(act.name))
    .map((act) => {
      const preview = act.preview ? actions.find((one) => one.name === act.preview) : undefined;
      const own =
        written.find((view) => view.action === act.name) ??
        (preview && written.find((view) => view.action === preview.name));
      return {
        act,
        preview,
        form: {
          id: `form-${act.name}`,
          type: "form",
          title: own?.title || act.title,
          action: act.name,
          summary: own?.summary || act.summary,
          risk: act.risk,
          params: act.params,
          example: act.example ?? {},
          submit: preview ? preview.title : own?.submit || act.title,
        } satisfies ModuleFormView,
      };
    });
}

/** The values one action takes, out of those a form holds. */
export const argsFor = (act: ModuleAct, args: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(args).filter(([name]) => Object.hasOwn(act.params.properties ?? {}, name)),
  );

/** The views that are always there, without the forms. */
export const standingViews = (app: ModuleApp): ModuleView[] =>
  (app.views ?? []).filter((view) => view.type !== "form");

const shown = (value: unknown): string =>
  value === undefined || value === null
    ? ""
    : typeof value === "object"
      ? JSON.stringify(value)
      : String(value);

const ROWS = 500;

/** The records of a collection as a table, for one its module draws no view of. */
export function collectionView(name: string, one: ModuleCollection): ModuleView {
  const fields = Object.entries(one.fields);
  const rows = one.rows.slice(0, ROWS);
  return {
    id: `data-${name}`,
    type: "table",
    title: "",
    columns: fields.map(([key, field]) => ({
      key,
      label: field.label,
      align: field.type === "number" ? "right" : "left",
    })),
    cells: rows.map((row) => fields.map(([key]) => shown(row[key]))),
    total: one.rows.length,
    ...(one.rows.length > rows.length ? { cut: true } : {}),
    empty: "Nothing saved yet.",
    collection: name,
    keys: rows.map((row) => shown(row[one.key])),
  };
}

/** One cell of a CSV file. A text that a spreadsheet would read as a formula is kept as text. */
function csvCell(value: unknown): string {
  const text = shown(value);
  const safe = typeof value === "string" && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function collectionCsv(one: ModuleCollection): string {
  const fields = Object.entries(one.fields);
  return [
    fields.map(([, field]) => csvCell(field.label)).join(","),
    ...one.rows.map((row) => fields.map(([key]) => csvCell(row[key])).join(",")),
  ].join("\r\n");
}

const mdCell = (text: string) => text.replace(/\|/g, "\\|").replace(/\s*\r?\n\s*/g, " ");
const mdTable = (head: string[], rows: string[][]) =>
  [head, head.map(() => "---"), ...rows]
    .map((row) => `| ${row.map(mdCell).join(" | ")} |`)
    .join("\n");

/** A report as Markdown: what is on screen, in the same order. */
export function reportMarkdown(title: string, views: readonly ModuleView[]): string {
  const parts = views.flatMap((view) => {
    const head = view.title ? [`## ${view.title}`] : [];
    switch (view.type) {
      case "tiles":
        return [...head, view.tiles.map((tile) => `- ${tile.label}: ${tile.text}`).join("\n")];
      case "table":
        return [
          ...head,
          view.cells.length
            ? mdTable(
                view.columns.map((column) => column.label),
                view.cells,
              )
            : view.empty,
          ...(view.cut ? [`The first ${view.cells.length} of ${view.total}.`] : []),
        ];
      case "chart":
        return [
          ...head,
          view.points.length
            ? view.points.map((point) => `- ${point.label}: ${point.text}`).join("\n")
            : view.empty,
        ];
      case "text":
        return [...head, view.text];
      case "form":
        return [];
    }
  });
  return `# ${title}\n\n${parts.join("\n\n")}\n`;
}

/** A name a file may have everywhere. */
export const fileName = (title: string, ending: string): string =>
  `${
    title
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "module"
  }.${ending}`;
