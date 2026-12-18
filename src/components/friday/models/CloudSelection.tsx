import { useEffect, useState } from "react";
import { ModelPanel } from "./ModelPanel";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { desktopApi } from "@/lib/friday/desktop";
import {
  CLOUD_KINDS,
  capabilityLine,
  cloudKindOf,
  countKinds,
  selectCloud,
} from "@/lib/friday/model-sections";

export function CloudSelection({
  models,
}: {
  models: {
    id: string;
    type?: string;
    access?: string;
    displayName?: string;
    modelName?: string;
    capabilities?: Record<string, unknown>;
  }[];
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [kindFilter, setKindFilter] = useState("all");
  const [paidOn, setPaidOn] = useState(false);
  const [note, setNote] = useState(
    "No selection saved: every connected model your cost policy allows can be used.",
  );
  // Show what is really saved, so Save never replaces it with an empty page.
  useEffect(() => {
    let live = true;
    void desktopApi()
      ?.modelAllowlist?.()
      .then((saved) => {
        if (!live || !saved?.saved) return;
        setPicked(saved.ids);
        setPaidOn(saved.paidEnabled);
        setNote("Only the selected models are ever used.");
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const [shown, setShown] = useState(24);
  const cloud = models
    .filter((model) => model.type === "cloud")
    .filter((model) => kindFilter === "all" || cloudKindOf(model.capabilities) === kindFilter);
  const kinds = countKinds(models);
  const visible = cloud.slice(0, shown);
  const apply = (mode: "free" | "paid" | "both") => {
    const next = selectCloud(models, mode, paidOn);
    setPicked(next.ids);
    setNote(next.refused || "Only the selected models are ever used.");
  };
  return (
    <ModelPanel title="Cloud models" hint="selected models are the allowlist">
      <p className="mb-2 text-note text-muted-foreground">{note}</p>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <label className="text-note text-muted-foreground" htmlFor="cloud-kind">
          Show
        </label>
        <select
          id="cloud-kind"
          className="rounded-surface border border-input bg-background px-2 py-1 text-sm"
          value={kindFilter}
          onChange={(event) => {
            setKindFilter(event.target.value);
            setShown(24);
          }}
        >
          <option value="all">All kinds ({[...kinds.values()].reduce((a, b) => a + b, 0)})</option>
          {CLOUD_KINDS.filter((kind) => kinds.get(kind)).map((kind) => (
            <option key={kind} value={kind}>
              {kind} ({kinds.get(kind)})
            </option>
          ))}
        </select>
      </div>
      <div className="mb-2 flex flex-wrap gap-1">
        <Button size="sm" variant="outline" onClick={() => apply("free")}>
          Select all free
        </Button>
        <Button size="sm" variant="outline" onClick={() => apply("paid")}>
          Select all paid
        </Button>
        <Button size="sm" variant="outline" onClick={() => apply("both")}>
          Select both
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-label="Confirm paid models"
          onClick={() => {
            setPaidOn(true);
            setNote("Paid is on for the models you select. A budget cap still applies.");
          }}
        >
          Confirm paid
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            desktopApi()
              ?.setModelAllowlist?.({ ids: picked, paidEnabled: paidOn })
              .then((saved) =>
                setNote(
                  saved.cleared
                    ? "Nothing selected, so no restriction is saved: every connected model your cost policy allows can be used."
                    : paidOn
                      ? "Saved. Paid models you selected still need a budget."
                      : "Saved. Only the selected models are ever used.",
                ),
              )
              .catch((err: Error) => setNote(`Not saved — ${err.message}`))
          }
        >
          Save selection
        </Button>
      </div>
      {cloud.length === 0 ? (
        <p className="py-4 text-center text-sm text-muted-foreground">
          No cloud models detected yet. Connect a key, then refresh.
        </p>
      ) : (
        <ul className="max-h-80 space-y-1.5 overflow-y-auto pr-1">
          {visible.map((model) => {
            const label = model.displayName || model.modelName || model.id;
            return (
              <li key={model.id} className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm" title={label}>
                    {label}
                  </p>
                  <p
                    className="truncate text-meta-sm text-muted-foreground"
                    title={capabilityLine(model.capabilities)}
                  >
                    {[
                      model.access || "unknown",
                      cloudKindOf(model.capabilities),
                      capabilityLine(model.capabilities),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <Switch
                  checked={picked.includes(model.id)}
                  onCheckedChange={() =>
                    setPicked((prev) =>
                      prev.includes(model.id)
                        ? prev.filter((id) => id !== model.id)
                        : [...prev, model.id],
                    )
                  }
                  aria-label={`Use ${label}`}
                  title={
                    model.access === "paid" && !paidOn
                      ? "Confirm paid before this model is used"
                      : label
                  }
                />
              </li>
            );
          })}
        </ul>
      )}
      {cloud.length > shown ? (
        <Button
          size="sm"
          variant="ghost"
          className="mt-2"
          onClick={() => setShown((count) => count + 24)}
        >
          More
        </Button>
      ) : null}
    </ModelPanel>
  );
}
