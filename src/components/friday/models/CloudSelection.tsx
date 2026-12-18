import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState, LoadingState } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { Input } from "@/components/ui/input";
import { CLOUD_KINDS, cloudKindOf, countKinds, selectCloud } from "@/lib/friday/model-sections";
import type { RegistryModel } from "@/lib/friday/model-registry";
import { modelNameOf } from "@/lib/friday/model-row-data";
import { cloudRows } from "@/lib/friday/models-cloud";
import { paidView } from "@/lib/friday/models-limits";
import { useBilling } from "@/lib/friday/use-billing";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { AllowRow } from "./cloud/AllowRow";
import { useClock } from "./limits/use-clock";
import { allowlistStore, useAllowlist } from "./cloud/allowlist-store";
import { SELECT_CLASS } from "./chat/chat-bits";
import { ModelRowList } from "./ModelRow";
import { ModelPanel } from "./ModelPanel";

const PAGE = 24;

const IDLE_NOTE = "No selection saved: every connected model your cost policy allows can be used.";

/**
 * Cloud > Manage > Cloud models allowlist: choose which cloud models the router may use. Rows are the shared model
 * row with its own checkbox; Select all free / paid / both, Confirm paid and Save selection are the owner's explicit
 * steps. A paid model in the list still waits for paid access (the Limits tab); the row says so and why. The page
 * writes the list only through the main process's allowlist handler, and never sets a paid flag itself.
 */
export function CloudSelection({ models }: { models: readonly RegistryModel[] }) {
  const allow = useAllowlist();
  const registry = useModelRegistry();
  const { billing } = useBilling();
  const [draftIds, setDraftIds] = useState<string[] | null>(null);
  const [draftPaid, setDraftPaid] = useState<boolean | null>(null);
  const [kind, setKind] = useState("all");
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [note, setNote] = useState<{ tone: "info" | "error"; text: string } | null>(null);

  const cloud = useMemo(() => cloudRows(models), [models]);
  const savedIds = allow.saved?.saved ? allow.saved.ids : [];
  const ids = draftIds ?? savedIds;
  const paidOn = draftPaid ?? Boolean(allow.saved?.saved && allow.saved.paidEnabled);
  const dirty = draftIds !== null || draftPaid !== null;
  const picked = useMemo(() => new Set(ids), [ids]);

  const kinds = useMemo(() => countKinds(cloud), [cloud]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return cloud
      .filter((model) => kind === "all" || cloudKindOf(model.capabilities) === kind)
      .filter(
        (model) =>
          !q ||
          modelNameOf(model).toLowerCase().includes(q) ||
          (model.providerName || "").toLowerCase().includes(q),
      );
  }, [cloud, kind, query]);
  const visible = filtered.slice(0, shown);

  const now = useClock(billing.grantUntil);
  const paid = paidView(billing, now);
  const ctx = useMemo(
    () => ({
      paidOpen: paid.open,
      killSwitch: billing.killSwitch,
      listPaidConfirmed: paidOn,
      privateTarget: registry.qualityTarget === "private",
    }),
    [paid.open, billing.killSwitch, paidOn, registry.qualityTarget],
  );

  const toggle = (id: string, on: boolean) => {
    setNote(null);
    setDraftIds((prev) => {
      const base = prev ?? savedIds;
      return on ? (base.includes(id) ? [...base] : [...base, id]) : base.filter((x) => x !== id);
    });
  };
  const apply = (mode: "free" | "paid" | "both") => {
    const next = selectCloud(cloud, mode, paidOn);
    setDraftIds(next.ids);
    setNote(
      next.refused
        ? {
            tone: "error",
            text: `${next.refused} Press Confirm paid first to include paid models.`,
          }
        : {
            tone: "info",
            text: `${next.ids.length} ${next.ids.length === 1 ? "model" : "models"} selected. Press Save selection to keep them.`,
          },
    );
  };
  const save = async () => {
    const result = await allowlistStore.save({ ids, paidEnabled: paidOn });
    if (result.ok) {
      setDraftIds(null);
      setDraftPaid(null);
      setNote({
        tone: "info",
        text: result.cleared
          ? "Nothing selected, so no restriction is saved: every connected model your cost policy allows can be used."
          : paidOn
            ? "Saved. A paid model in the list still waits for paid access and a budget."
            : "Saved. Only the selected models are ever used.",
      });
    } else {
      setNote({ tone: "error", text: `Not saved: ${result.error}` });
    }
  };
  const discard = () => {
    setDraftIds(null);
    setDraftPaid(null);
    setNote({ tone: "info", text: "Changes discarded. The saved list is shown." });
  };

  const summary = allow.saved?.saved ? "Only the selected models are ever used." : IDLE_NOTE;

  return (
    <ModelPanel title="Cloud models allowlist" hint="selected models are the allowlist">
      <div className="space-y-3" data-cloud-allowlist="">
        <p className="text-note text-muted-foreground" data-allow-note="">
          {summary}
        </p>

        {allow.phase === "loading" ? (
          <LoadingState label="Reading your allowlist..." rows={2} />
        ) : null}
        {allow.phase === "error" ? (
          <ErrorState
            title="The saved allowlist could not be read"
            error={allow.error ?? "Unknown error"}
            onRetry={() => void allowlistStore.load()}
          />
        ) : null}
        {allow.phase === "offline" ? (
          <p role="status" className="text-meta text-muted-foreground">
            Preview mode: the allowlist is saved by the FRIDAY desktop app, so Save selection is off
            here.
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <label className="text-note text-muted-foreground" htmlFor="cloud-kind">
            Show
          </label>
          <select
            id="cloud-kind"
            className={SELECT_CLASS}
            value={kind}
            onChange={(event) => {
              setKind(event.target.value);
              setShown(PAGE);
            }}
          >
            <option value="all">All kinds ({cloud.length})</option>
            {CLOUD_KINDS.filter((k) => kinds.get(k)).map((k) => (
              <option key={k} value={k}>
                {k} ({kinds.get(k)})
              </option>
            ))}
          </select>
          <Input
            aria-label="Search cloud models"
            placeholder="Search cloud models"
            className="h-8 max-w-60"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setShown(PAGE);
            }}
          />
        </div>

        <div className="flex flex-wrap gap-1.5">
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
            variant={paidOn ? "default" : "outline"}
            aria-label="Confirm paid models"
            aria-pressed={paidOn}
            title="Confirm that paid models in this list may be used once paid access is on"
            onClick={() => {
              setDraftPaid(!paidOn);
              setNote({
                tone: "info",
                text: paidOn
                  ? "Paid models in the list are no longer confirmed."
                  : "Paid is confirmed for the models you select. Paid access (Limits tab) and a budget still apply.",
              });
            }}
          >
            Confirm paid
          </Button>
          <Button
            size="sm"
            disabled={allow.saving || allow.phase === "offline"}
            title={allow.phase === "offline" ? "Saving runs in the FRIDAY desktop app." : undefined}
            onClick={() => void save()}
          >
            {allow.saving ? "Saving..." : "Save selection"}
          </Button>
          {dirty ? (
            <Button size="sm" variant="ghost" onClick={discard}>
              Discard changes
            </Button>
          ) : null}
        </div>

        <p aria-live="polite" className="min-h-4 text-meta" data-allow-status="">
          {note ? (
            <span
              role={note.tone === "error" ? "alert" : "status"}
              className={note.tone === "error" ? "text-destructive" : "text-muted-foreground"}
            >
              {note.text}
            </span>
          ) : dirty ? (
            <span className="text-muted-foreground">
              Unsaved changes. Press Save selection to keep them.
            </span>
          ) : null}
        </p>

        {cloud.length === 0 ? (
          <EmptyState
            title="No cloud models detected yet."
            hint="Connect a key in Connect a cloud provider, then refresh."
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            title="No cloud model matches."
            hint="Clear the search or choose All kinds."
          />
        ) : (
          <ModelRowList
            label="Cloud models you can allow"
            hasSelection
            className="max-h-[32rem] overflow-y-auto pr-1"
          >
            {visible.map((model) => (
              <AllowRow
                key={model.id}
                model={model}
                checked={picked.has(model.id)}
                onToggle={toggle}
                ctx={ctx}
              />
            ))}
          </ModelRowList>
        )}
        {filtered.length > shown ? (
          <Button size="sm" variant="ghost" onClick={() => setShown((count) => count + PAGE)}>
            Show more ({filtered.length - shown} left)
          </Button>
        ) : null}
      </div>
    </ModelPanel>
  );
}
