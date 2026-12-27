import { useEffect, useRef, useState } from "react";
import { Link2, RadioTower, Trash2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HudPanel, StatusPill } from "@/components/friday/ui";
import { billing, type AccessTier } from "@/lib/friday/billing";
import { modelRegistry } from "@/lib/friday/model-registry";
import { providerById, providers, type ProviderId } from "@/lib/friday/model-catalog";
import {
  buildProviderCard,
  connectFormFor,
  keyStatusWords,
  withArticle,
} from "@/lib/friday/models-cloud";
import { models as engine } from "@/lib/friday/models-engine";
import { useBilling } from "@/lib/friday/use-billing";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import type { useModels } from "@/lib/friday/use-models";
import { useConnectIntent } from "./cloud/connect-intent";
import { SELECT_CLASS } from "./chat/chat-bits";
import { useModelsJump } from "./use-models-jump";

const cloud = providers.filter((p) => p.kind === "cloud");
const connectable = cloud.filter((p) => !connectFormFor(p).unsupported);
const withoutConnector = cloud.filter((p) => connectFormFor(p).unsupported);

/** `live` marks the line of a Test: while the check runs it says so, and after it the card's own result replaces it. */
type Outcome = { tone: "ok" | "error" | "info"; text: string; live?: boolean };

const TIER_WORDS: Record<AccessTier, string> = {
  auto: "automatic free and paid detection",
  free: "free models only",
  paid: "paid models only (still needs paid access on)",
};

/**
 * Cloud > Connect a cloud provider: pick a provider from the registry, give your key (and, if you run your own
 * gateway, its base URL), and connect. The key field is write-only: it is sent to Windows secure storage by the main
 * process, cleared from this form the moment you press Connect, and never shown again. Every outcome is a sentence
 * under the buttons, not a pop-up, and a stored key never authorises spending (paid access is the Limits tab).
 */
export function ConnectPanel({ state }: { state: ReturnType<typeof useModels> }) {
  const jump = useModelsJump();
  const intent = useConnectIntent();
  const registry = useModelRegistry();
  const billingSnap = useBilling();
  const [provider, setProvider] = useState<ProviderId>(
    () => cloud.find((p) => p.id === intent.provider)?.id ?? connectable[0]!.id,
  );
  const [key, setKey] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [confirm, setConfirm] = useState(false);
  const keyRef = useRef<HTMLInputElement>(null);
  const seen = useRef(0);

  // "Connect" or "Replace key" on a provider card chooses that provider here (adjusted while rendering, not in an effect).
  const [handled, setHandled] = useState(intent.seq);
  if (handled !== intent.seq) {
    setHandled(intent.seq);
    const wanted = cloud.find((p) => p.id === intent.provider);
    if (wanted) {
      setProvider(wanted.id);
      setEndpoint("");
      setKey("");
      setOutcome(null);
    }
  }
  useEffect(() => {
    if (intent.seq !== seen.current) {
      seen.current = intent.seq;
      keyRef.current?.focus({ preventScroll: true });
    }
  }, [intent.seq]);

  const selected = providerById.get(provider)!;
  const form = connectFormFor(selected);
  const unsupported = form.unsupported;
  const ps = state.providerState[provider];
  const card = buildProviderCard(selected, ps, registry.models);
  const tier = billingSnap.tiers[provider] || "auto";
  const desktop = state.bridge === "desktop";
  const connectedCount = cloud.filter((p) => state.providerState[p.id]?.apiKey).length;
  const busy = Boolean(ps?.checking);

  // A Test line follows the real check: it says "Checking" while it runs, then what the provider answered.
  const shown: Outcome | null =
    outcome?.live && !busy
      ? card.state === "connected"
        ? {
            tone: "ok",
            text: `${selected.name} answered${card.latencyMs ? ` in ${card.latencyMs} ms` : ""}: ${card.found} ${card.found === 1 ? "model" : "models"} found.`,
          }
        : {
            tone: "error",
            text: `${selected.name} did not connect: ${card.error ?? "the provider did not answer"}.`,
          }
      : outcome;

  const connect = () => {
    if (busy) return;
    if (form.needsKey && !key.trim()) {
      setOutcome({
        tone: "error",
        text: `${selected.name} did not connect: enter ${withArticle(form.keyLabel.toLowerCase())} first.`,
      });
      return;
    }
    const name = selected.name;
    const typed = key;
    setKey("");
    setOutcome({
      tone: "info",
      text: `Checking the ${form.keyLabel.toLowerCase()} with ${name}...`,
    });
    void engine
      .connectProvider(provider, typed, endpoint)
      .then((result) => {
        void modelRegistry.refresh(true);
        setOutcome(
          result.ok
            ? {
                tone: "ok",
                text: `${name} connected: ${result.models} ${result.models === 1 ? "model" : "models"} found.`,
              }
            : {
                tone: "error",
                text: `${name} did not connect: ${result.error || "the provider refused the key"}.`,
              },
        );
      })
      .catch((error: unknown) =>
        setOutcome({
          tone: "error",
          text: `${name} did not connect: ${error instanceof Error ? error.message : String(error)}.`,
        }),
      );
  };

  const test = () => {
    setOutcome({ tone: "info", text: `Checking ${selected.name}...`, live: true });
    engine.testProvider(provider);
  };

  const changeTier = (next: AccessTier) => {
    if (!desktop) {
      setOutcome({
        tone: "info",
        text: "Preview mode: the FRIDAY desktop app stores this choice.",
      });
      return;
    }
    void billing
      .setProviderTier(provider, next)
      .then(() => setOutcome({ tone: "ok", text: `${selected.name}: ${TIER_WORDS[next]}.` }))
      .catch((error: unknown) =>
        setOutcome({
          tone: "error",
          text: `The choice was not saved: ${error instanceof Error ? error.message : String(error)}.`,
        }),
      );
  };

  return (
    <HudPanel title="Connect a cloud provider">
      <div className="space-y-3" data-connect-panel="">
        <div>
          <label className="label-xs mb-1 block text-muted-foreground" htmlFor="connect-provider">
            Provider
          </label>
          <select
            id="connect-provider"
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value as ProviderId);
              setEndpoint("");
              setKey("");
              setOutcome(null);
            }}
            className={`${SELECT_CLASS} h-9 w-full font-mono`}
          >
            {connectable.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {state.providerState[p.id]?.apiKey ? " - connected" : ""}
              </option>
            ))}
            <optgroup label="No connector yet">
              {withoutConnector.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} (no connector yet)
                </option>
              ))}
            </optgroup>
          </select>
        </div>
        <div>
          <label className="label-xs mb-1 block text-muted-foreground" htmlFor="connect-endpoint">
            API base URL
          </label>
          <Input
            id="connect-endpoint"
            value={endpoint}
            onChange={(e) => setEndpoint(e.target.value)}
            placeholder={selected.endpoint}
            className="h-9 font-mono text-xs"
          />
          <p className="mt-1 text-meta-sm text-muted-foreground">
            Leave empty to use the provider's own address. Set it only for your own gateway.
          </p>
        </div>
        {form.needsKey ? (
          <div>
            <label className="label-xs mb-1 block text-muted-foreground" htmlFor="connect-key">
              {form.keyLabel}
            </label>
            <Input
              id="connect-key"
              ref={keyRef}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="sk-..."
              {...(selected.id === "cloudflare" ? { placeholder: "account id:token" } : {})}
              className="h-9 font-mono text-xs"
            />
            <p className="mt-1 text-meta-sm text-muted-foreground" data-key-status="">
              {ps?.apiKey
                ? `${keyStatusWords(card)} Type a new one to replace it.`
                : "Kept in Windows secure storage on this PC. It is never shown again."}
            </p>
          </div>
        ) : null}
        <div>
          <label className="label-xs mb-1 block text-muted-foreground" htmlFor="connect-tier">
            Models to use from this provider
          </label>
          <select
            id="connect-tier"
            value={tier}
            onChange={(e) => changeTier(e.target.value as AccessTier)}
            className={`${SELECT_CLASS} h-9 w-full font-mono`}
          >
            <option value="auto">Auto - detect free and paid models</option>
            <option value="free">Free models only</option>
            <option value="paid">Paid models only</option>
          </select>
          <p className="mt-1 text-note text-muted-foreground">
            A stored key is not permission to spend. Paid models stay blocked until paid AI access
            is turned on in the Limits tab.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={unsupported}
            aria-busy={busy}
            title={unsupported ? `${selected.name} has no connector in FRIDAY yet` : undefined}
            onClick={connect}
          >
            <Link2 className="size-4" />
            {busy ? "Checking..." : "Connect"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={unsupported || !ps?.apiKey || busy}
            title={ps?.apiKey ? undefined : "Connect a key first, then test it."}
            onClick={test}
          >
            <RadioTower className="size-4" />
            Test
          </Button>
          {ps?.apiKey ? (
            <Button size="sm" variant="ghost" onClick={() => setConfirm(true)}>
              <Trash2 className="size-4 text-destructive" />
              Disconnect
            </Button>
          ) : null}
          {ps?.apiKey ? (
            <StatusPill
              label={
                card.state === "connected"
                  ? "Connected"
                  : card.state === "checking"
                    ? "Checking"
                    : "Not accepted"
              }
              tone={
                card.state === "connected"
                  ? "accent"
                  : card.state === "checking"
                    ? "muted"
                    : "warning"
              }
            />
          ) : null}
        </div>
        <p aria-live="polite" className="min-h-4 text-meta" data-connect-status="">
          {shown ? (
            <span
              role={shown.tone === "error" ? "alert" : "status"}
              className={shown.tone === "error" ? "text-destructive" : "text-muted-foreground"}
            >
              {shown.text}
            </span>
          ) : ps?.apiKey && card.state === "not-accepted" ? (
            <span role="alert" className="text-destructive">
              {selected.name} did not connect: {card.error ?? "the provider refused the key"}.
            </span>
          ) : null}
        </p>
        {!desktop ? (
          <p role="status" className="text-meta-sm text-muted-foreground">
            Preview mode: keys are stored and checked by the FRIDAY desktop app, so Connect cannot
            reach a provider here.
          </p>
        ) : null}
        <p className="text-note text-muted-foreground">
          {selected.notes} {form.how} Health check:{" "}
          <span className="font-mono">{selected.detect}</span>.
        </p>
        <p className="border-t border-border pt-3 text-meta text-muted-foreground">
          {connectedCount === 0
            ? "No cloud provider is connected yet."
            : `${connectedCount} ${connectedCount === 1 ? "provider is" : "providers are"} connected.`}{" "}
          <Button
            size="sm"
            variant="link"
            className="h-auto p-0 text-meta"
            onClick={() => jump({ section: "cloud", open: "providers" })}
          >
            See them under All cloud providers.
          </Button>
        </p>
      </div>

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect {selected.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The stored key is removed from this PC. Its models stop answering until you connect it
              again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                engine.disconnectProvider(provider);
                void modelRegistry.refresh(true);
                setOutcome({
                  tone: "info",
                  text: `${selected.name} is disconnected. Its key was removed from this PC.`,
                });
              }}
            >
              Disconnect
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </HudPanel>
  );
}
