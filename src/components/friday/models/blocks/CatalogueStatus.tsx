import { useMemo, useState } from "react";
import { RefreshCw, ScanSearch } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { desktopApi } from "@/lib/friday/desktop";
import { modelNameOf } from "@/lib/friday/model-row-data";
import { evidenceRows, evidenceSummary, verifyTargets } from "@/lib/friday/models-limits";
import { knowledgeStore, useKnowledgeRows } from "../limits/knowledge-store";
import { useCatalogueRefresh } from "../limits/use-catalogue-refresh";
import { SELECT_CLASS } from "../chat/chat-bits";
import { ModelPanel } from "../ModelPanel";
import { useModelsPage } from "../use-models-page";

type Check = { tone: "ok" | "error" | "info"; text: string } | null;

/**
 * Limits > Manage > Free proof and catalogue: which official pages prove a model is free and how old each copy is.
 * "Refresh now" re-reads those pages (never in privacy mode, keeping the last good copy when one does not parse) and
 * "Verify capabilities" sends one probe to a model that already has free proof, so it can never spend money. Results
 * stay on screen, with a loading, an offline and an error state with Retry.
 */
export function CatalogueStatus() {
  const { catalogueNote, catalogueChanges, registry, state } = useModelsPage();
  const refresh = useCatalogueRefresh();
  const knowledge = useKnowledgeRows();
  const targets = useMemo(() => verifyTargets(registry.models), [registry.models]);
  const [picked, setPicked] = useState("");
  const [check, setCheck] = useState<Check>(null);
  const [checking, setChecking] = useState(false);
  const modelId = targets.some((row) => row.id === picked) ? picked : (targets[0]?.id ?? "");
  const evidence = useMemo(() => evidenceRows(knowledge.rows), [knowledge.rows]);
  const desktop = state.bridge === "desktop";
  const running = refresh.phase === "running";

  const verify = async () => {
    const api = desktopApi();
    if (!api?.verifyCapabilities) {
      setCheck({ tone: "error", text: "Capability checks run in the FRIDAY desktop app." });
      return;
    }
    const target = targets.find((row) => row.id === modelId);
    if (!target) return;
    setChecking(true);
    setCheck({ tone: "info", text: `Checking ${modelNameOf(target)}...` });
    try {
      const row = await api.verifyCapabilities(target.id);
      setCheck(
        row?.ok
          ? { tone: "ok", text: `${modelNameOf(target)} answered the capability check.` }
          : {
              tone: "error",
              text: row?.reason || `${modelNameOf(target)} did not pass the capability check.`,
            },
      );
    } catch (error) {
      setCheck({ tone: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setChecking(false);
    }
  };

  return (
    <ModelPanel
      title="Free proof and catalogue"
      hint="official pricing pages, re-read on demand"
      actions={
        <Button
          size="sm"
          variant="outline"
          disabled={running}
          title="Re-read the official pricing pages. Never sends a prompt."
          onClick={() => void refresh.run()}
        >
          <RefreshCw className="size-4" />
          {running ? "Refreshing..." : "Refresh now"}
        </Button>
      }
    >
      <div className="space-y-3" data-catalogue-status="">
        <p
          role={refresh.phase === "error" ? "alert" : "status"}
          aria-live="polite"
          className={
            refresh.phase === "error"
              ? "text-meta text-destructive"
              : "text-meta text-muted-foreground"
          }
        >
          {refresh.phase === "idle" ? catalogueNote : refresh.text}
        </p>

        {knowledge.phase === "loading" ? (
          <LoadingState label="Reading the pricing evidence..." rows={2} />
        ) : null}
        {knowledge.phase === "error" ? (
          <ErrorState
            title="The pricing evidence could not be read"
            error={knowledge.error ?? "Unknown error"}
            onRetry={() => void knowledgeStore.load()}
          />
        ) : null}
        {knowledge.phase === "offline" ? (
          <p role="status" className="text-meta text-muted-foreground">
            Preview mode: the pricing evidence is read by the FRIDAY desktop app.
          </p>
        ) : null}
        {knowledge.phase === "ready" ? (
          evidence.length > 0 ? (
            <>
              <p className="text-meta-sm text-muted-foreground">
                {evidenceSummary(knowledge.rows)}
              </p>
              <ul aria-label="Pricing evidence" className="divide-y divide-border/60">
                {evidence.map((row) => (
                  <li
                    key={row.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-meta"
                    data-evidence={row.id}
                  >
                    <span className="min-w-28 font-medium">{row.name}</span>
                    <StatusPill label={row.verdict} tone={row.tone} />
                    <span className="min-w-0 flex-1 text-muted-foreground">{row.source}</span>
                    <span className="text-muted-foreground">checked {row.checked}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-meta text-muted-foreground">
              No pricing source has been read yet. Press Refresh now to read the official pages.
            </p>
          )
        ) : null}

        {catalogueChanges.length > 0 ? (
          <div>
            <p className="label-xs mb-1 text-primary/80">What changed</p>
            <ul
              aria-label="Catalogue changes"
              className="space-y-1 text-meta text-muted-foreground"
            >
              {catalogueChanges.slice(0, 8).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <label className="text-note text-muted-foreground" htmlFor="verify-model">
            Check
          </label>
          <select
            id="verify-model"
            aria-label="Model to check"
            className={`${SELECT_CLASS} max-w-72`}
            value={modelId}
            disabled={targets.length === 0 || checking}
            onChange={(event) => {
              setPicked(event.target.value);
              setCheck(null);
            }}
          >
            {targets.length === 0 ? (
              <option value="">No free-verified model can answer</option>
            ) : null}
            {targets.map((row) => (
              <option key={row.id} value={row.id}>
                {modelNameOf(row)} ({row.providerName || row.providerId})
              </option>
            ))}
          </select>
          <Button
            size="sm"
            variant="outline"
            disabled={!desktop || targets.length === 0 || checking}
            title={
              !desktop
                ? "Capability checks run in the FRIDAY desktop app."
                : targets.length === 0
                  ? "Capability checks run only on a model with official free proof that can answer now."
                  : "Sends one probe to this free-verified model. No paid model is called."
            }
            onClick={() => void verify()}
          >
            <ScanSearch className="size-4" />
            {checking ? "Checking..." : "Verify capabilities"}
          </Button>
        </div>
        <p aria-live="polite" className="min-h-4 text-meta" data-verify-status="">
          {check ? (
            <span
              role={check.tone === "error" ? "alert" : "status"}
              className={check.tone === "error" ? "text-destructive" : "text-muted-foreground"}
            >
              {check.text}
            </span>
          ) : null}
        </p>
      </div>
    </ModelPanel>
  );
}
