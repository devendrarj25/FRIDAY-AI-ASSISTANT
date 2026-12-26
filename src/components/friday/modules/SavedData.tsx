/** The records a module keeps for the owner: its own views of them, each collection as a file, and clearing. */
import { Database, Download, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, StatusPill } from "@/components/friday/ui";
import type { Confirm } from "@/components/friday/install/ConfirmDialog";
import type { ModuleCollection } from "@/lib/friday/module-views";
import {
  collectionCsv,
  collectionView,
  fileName,
  standingViews,
  type ModuleApp,
} from "./module-app-model";
import { ModuleReport } from "./ModuleReport";
import { saveTextFile } from "./save-text-file";
import type { OpenModule } from "./use-module-app";

const SMALL = "h-7 px-2 text-note";

function Collection({
  name,
  one,
  app,
  title,
  open,
  ask,
}: {
  name: string;
  one: ModuleCollection;
  app: ModuleApp;
  title: string;
  open: OpenModule;
  ask: (question: Confirm) => void;
}) {
  const count = one.rows.length;
  const own = standingViews(app).filter(
    (view) => view.type === "table" && view.collection === name,
  );
  // The heading of the collection is above; the same words again over the table would only repeat it.
  const views = (own.length ? own : [collectionView(name, one)]).map((view) =>
    view.title === one.title ? { ...view, title: "" } : view,
  );
  const save = (ending: "csv" | "json") => {
    const file = fileName(`${title} ${one.title}`, ending);
    const text =
      ending === "csv" ? `\ufeff${collectionCsv(one)}` : JSON.stringify(one.rows, null, 2);
    saveTextFile(file, text, ending === "csv" ? "text/csv" : "application/json");
    toast.success(`${count} ${count === 1 ? "record" : "records"} saved as ${file}.`);
  };
  return (
    <section className="space-y-2" aria-label={one.title}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="label-xs text-primary">{one.title}</h3>
        <StatusPill
          label={`${count} of ${one.limit}`}
          tone={count >= one.limit ? "warning" : "muted"}
        />
        <span className="ml-auto flex flex-wrap items-center gap-1">
          <Button
            size="sm"
            variant="outline"
            className={SMALL}
            disabled={!count}
            title={count ? undefined : "Nothing is saved yet"}
            aria-label={`Export ${one.title} as CSV`}
            onClick={() => save("csv")}
          >
            <Download className="size-3" />
            CSV
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL}
            disabled={!count}
            title={count ? undefined : "Nothing is saved yet"}
            aria-label={`Export ${one.title} as JSON`}
            onClick={() => save("json")}
          >
            <Download className="size-3" />
            JSON
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL}
            disabled={!count || open.changing}
            title={count ? undefined : "Nothing is saved yet"}
            aria-label={`Clear ${one.title}`}
            onClick={() =>
              ask({
                title: `Clear ${one.title}?`,
                lines: [
                  `${count} ${count === 1 ? "record" : "records"} that ${title} saved ${count === 1 ? "goes" : "go"} for good. Export them first if you may need them.`,
                  "The module itself, its switch and your files are kept.",
                ],
                confirmLabel: "Clear",
                destructive: true,
                run: () => void open.clear(name, one.title),
              })
            }
          >
            <Trash2 className="size-3" />
            Clear
          </Button>
        </span>
      </div>
      <ModuleReport
        views={views}
        busy={open.changing}
        onRemove={(collection, key) =>
          ask({
            title: "Remove this record?",
            lines: [`It goes from ${one.title} for good. Your files are not touched.`],
            confirmLabel: "Remove",
            destructive: true,
            run: () => void open.remove(collection, key),
          })
        }
      />
    </section>
  );
}

export function SavedData({
  app,
  title,
  open,
  ask,
}: {
  app: ModuleApp;
  title: string;
  open: OpenModule;
  ask: (question: Confirm) => void;
}) {
  const kept = Object.entries(app.data ?? {});
  const others = standingViews(app).filter((view) => !(view.type === "table" && view.collection));
  if (!kept.length)
    return (
      <EmptyState
        icon={Database}
        title="This module keeps nothing"
        hint="Each report stands on its own. Export one to keep it."
      />
    );
  return (
    <div className="space-y-5">
      {others.length && kept.some(([, one]) => one.rows.length) ? (
        <ModuleReport views={others} busy={open.changing} />
      ) : null}
      {kept.map(([name, one]) => (
        <Collection
          key={name}
          name={name}
          one={one}
          app={app}
          title={title}
          open={open}
          ask={ask}
        />
      ))}
    </div>
  );
}
