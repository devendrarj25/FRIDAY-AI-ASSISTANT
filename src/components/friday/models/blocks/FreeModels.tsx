import { useMemo, useState } from "react";
import { Clock, ExternalLink, FlaskConical, MessageSquare, RefreshCw, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, LoadingState, MetricBar, StatusPill } from "@/components/friday/ui";
import { costChip } from "@/lib/friday/model-chips";
import { providers } from "@/lib/friday/model-catalog";
import { explainChoice, signupGuide } from "@/lib/friday/free-board";
import { freeBoard, pricingAgeLine, withArticle } from "@/lib/friday/models-cloud";
import { FreeRows } from "../cloud/FreeRows";
import { useFreeTest } from "../cloud/use-free-test";
import { useCatalogueRefresh } from "../limits/use-catalogue-refresh";
import { ModelChipPill } from "../ModelChipPill";
import { ModelPanel } from "../ModelPanel";
import { useModelsJump } from "../use-models-jump";
import { useModelsPage } from "../use-models-page";

const SIGNUP_SHOWN = 4;

/**
 * Cloud > Daily > Free models now: the cloud models that have official proof of a zero price, by provider, with how old
 * the proof is. "Refresh free list" really re-reads the official pricing pages (never in privacy mode, keeping the last
 * good copy when a page does not parse), and "Test my free models" sends one tiny probe to each proven-free model that
 * can answer: privacy first, only free-proof models, never a paid call. Progress and every result stay on screen.
 */
export function FreeModels() {
  const { state, registry } = useModelsPage();
  const jump = useModelsJump();
  const refresh = useCatalogueRefresh();
  const test = useFreeTest();
  const [allLinks, setAllLinks] = useState(false);

  const connectedIds = useMemo(
    () =>
      providers
        .filter((p) => p.kind === "cloud" && state.providerState[p.id]?.apiKey)
        .map((p) => p.id as string),
    [state.providerState],
  );
  const board = useMemo(
    () => freeBoard(registry.models, connectedIds),
    [registry.models, connectedIds],
  );
  const pricing = pricingAgeLine(board.oldestCachedMs);
  const desktop = state.bridge === "desktop";
  const reading = desktop && registry.at === 0 && !registry.error;

  // Sign-up links: providers that are not connected yet come first, so the list points at what is still missing.
  const links = useMemo(() => {
    const guide = signupGuide();
    const open = guide.filter((row) => !connectedIds.includes(row.id));
    const done = guide.filter((row) => connectedIds.includes(row.id));
    return [...open, ...done];
  }, [connectedIds]);
  const visibleLinks = allLinks ? links : links.slice(0, SIGNUP_SHOWN);
  const running = test.phase === "running";

  return (
    <ModelPanel
      title="Free models now"
      hint="free only with official proof"
      actions={
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={refresh.phase === "running"}
            title="Re-read the official pricing pages. Never sends a prompt."
            onClick={() => void refresh.run()}
          >
            <RefreshCw className="size-4" />
            {refresh.phase === "running" ? "Refreshing..." : "Refresh free list"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={running}
            title={
              test.blocked ||
              "Sends one tiny probe to each proven-free model. No paid model is called."
            }
            onClick={() => void test.run()}
          >
            <FlaskConical className="size-4" />
            {running ? "Testing..." : "Test my free models"}
          </Button>
          {running ? (
            <Button size="sm" variant="ghost" onClick={() => test.stop()}>
              <Square className="size-4" />
              Stop testing
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="space-y-3" data-free-models="">
        <p className="text-meta text-muted-foreground">{explainChoice("chat")}</p>

        <div aria-live="polite" className="space-y-2" data-free-status="">
          {refresh.phase !== "idle" ? (
            <p
              role={refresh.phase === "error" ? "alert" : "status"}
              className={
                refresh.phase === "error"
                  ? "text-meta text-destructive"
                  : "text-meta text-muted-foreground"
              }
              data-refresh-phase={refresh.phase}
            >
              {refresh.text}
            </p>
          ) : null}
          {running ? (
            <MetricBar
              label="Testing free models"
              value={test.total > 0 ? Math.round((test.done / test.total) * 100) : 0}
              detail={test.text}
              tone="primary"
            />
          ) : test.phase !== "idle" ? (
            <p
              role={test.phase === "refused" || test.phase === "error" ? "alert" : "status"}
              className={
                test.phase === "refused" || test.phase === "error"
                  ? "text-meta text-destructive"
                  : "text-meta text-muted-foreground"
              }
              data-test-phase={test.phase}
            >
              {test.text}
            </p>
          ) : test.blocked && desktop && board.total > 0 ? (
            <p className="text-meta-sm text-muted-foreground">Testing is off now: {test.blocked}</p>
          ) : null}
          {test.results.length > 0 ? (
            <ul aria-label="Free model test results" className="space-y-1" data-test-results="">
              {test.results.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-2 text-meta">
                  <StatusPill
                    label={r.ok ? "Answered" : "Failed"}
                    tone={r.ok ? "accent" : "destructive"}
                  />
                  <span className="font-medium">{r.label}</span>
                  <span className="text-muted-foreground">{r.line}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        {reading ? <LoadingState label="Reading the free models..." rows={2} /> : null}

        {board.groups.map((group) => (
          <FreeRows key={group.providerId} group={group} />
        ))}

        {board.without.length > 0 ? (
          <ul aria-label="Providers with no proven-free model" className="space-y-1.5">
            {board.without.map((row) => (
              <li
                key={row.providerId}
                data-no-free={row.providerId}
                className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta"
              >
                <ModelChipPill chip={costChip({ access: "unknown" })} />
                <span>
                  <strong>{row.name}</strong>: {row.found} {row.found === 1 ? "model" : "models"},{" "}
                  {row.unknown > 0 ? `${row.unknown} with cost unknown, ` : ""}none with free proof,
                  so none is offered.
                </span>
                <Button
                  size="sm"
                  variant="link"
                  className="h-auto p-0 text-meta"
                  onClick={() => jump({ section: "cloud", open: "providers" })}
                >
                  Mark this model free
                </Button>
              </li>
            ))}
          </ul>
        ) : null}

        {!reading && board.total === 0 && board.without.length === 0 ? (
          <EmptyState
            title="No proven-free cloud model yet."
            hint="Connect a provider with a free tier. A model is called free only with official proof."
          />
        ) : null}

        {pricing ? (
          <p
            className="flex flex-wrap items-center gap-1.5 text-meta text-muted-foreground"
            data-pricing-age=""
          >
            <Clock className="size-3.5 shrink-0" aria-hidden="true" />
            {pricing}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => jump({ section: "chat", open: "usable" })}
          >
            <MessageSquare className="size-4" />
            Choose the answering model in the Chat tab
          </Button>
        </div>

        <ul
          aria-label="Where to get a free key"
          className="space-y-1.5 text-sm text-muted-foreground"
        >
          {visibleLinks.map((row) => (
            <li key={row.id}>
              <a
                className="inline-flex items-center gap-1 text-primary underline"
                href={row.href}
                target="_blank"
                rel="noreferrer"
                aria-label={`Get ${withArticle(row.label)} key`}
              >
                Get {withArticle(row.label)} key
                <ExternalLink className="size-3" aria-hidden="true" />
              </a>
              <span> - {row.dataUse}</span>
            </li>
          ))}
        </ul>
        {links.length > SIGNUP_SHOWN ? (
          <Button size="sm" variant="ghost" onClick={() => setAllLinks((on) => !on)}>
            {allLinks ? "Show fewer sign-up links" : `Show all ${links.length} sign-up links`}
          </Button>
        ) : null}
      </div>
    </ModelPanel>
  );
}
