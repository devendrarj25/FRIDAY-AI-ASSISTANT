import { useState } from "react";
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
import { billing } from "@/lib/friday/billing";
import type { ProviderId } from "@/lib/friday/model-catalog";
import { pinManualModel } from "@/lib/friday/model-modes";
import { modelRegistry } from "@/lib/friday/model-registry";
import { isOwnerDeclared } from "@/lib/friday/models-cloud";
import { models as engine } from "@/lib/friday/models-engine";
import type { useModelRegistry } from "@/lib/friday/use-model-registry";
import { allowlistStore } from "./cloud/allowlist-store";
import { useModelsPage } from "./use-models-page";

type Note = { tone: "ok" | "error" | "info"; text: string };
type Ask = "free-tier" | "allow-paid" | "mark-free" | null;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function ProviderUse({
  providerId,
  name,
  connected,
  checking = false,
  found,
  models,
  cloud,
}: {
  providerId: string;
  name: string;
  connected: boolean;
  checking?: boolean;
  found: number;
  models: ReturnType<typeof useModelRegistry>["models"];
  cloud: boolean;
}) {
  const { state, registry } = useModelsPage();
  // A test sends one line to the provider: while the Private target keeps chat on this PC, nothing is sent.
  const keptHere = cloud && registry.qualityTarget === "private";
  const [note, setNote] = useState<Note | null>(null);
  const [ask, setAsk] = useState<Ask>(null);
  // Test chat and Test selected models report through the engine log; this shows the newest line after a press.
  const [watchFrom, setWatchFrom] = useState<string | null | undefined>(undefined);
  const newest = state.log[0];
  const latest = watchFrom !== undefined && newest && newest.id !== watchFrom ? newest : null;

  const rows = models.filter((model) => model.providerId === providerId);
  const usable = rows.filter(
    (model) => model.visibility === "show" || (model.visibility == null && model.eligible),
  );
  const cooling = rows.filter((model) => model.visibility === "disabled");
  const hidden = rows.filter((model) => model.visibility === "hide");
  const declared = rows.filter(isOwnerDeclared);
  const reasons = new Map<string, number>();
  for (const row of [...hidden, ...cooling]) {
    const reason = row.disabledReason || row.reason || "hidden";
    reasons.set(reason, (reasons.get(reason) || 0) + 1);
  }
  const localWhy = !cloud && !connected ? "engine not running" : "";
  const reasonLine = [...reasons.entries()]
    .map(([reason, count]) => `${reason} ×${count}`)
    .join(", ");
  const pick = usable[0];
  // Mark this model free applies to one model: the first one that is not already free, else the first that can answer.
  const markTarget = rows.find((model) => model.access !== "free") || pick;
  const markId = markTarget
    ? markTarget.id.includes(":")
      ? markTarget.id.split(":").slice(1).join(":")
      : markTarget.id
    : "";

  const markFree = () =>
    billing
      .setOwnerDeclaration(providerId, { modelId: markId, mark: "free" })
      .then(() => {
        void modelRegistry.refresh(true);
        setNote({ tone: "ok", text: `${name}: ${markId} is marked free for this account.` });
      })
      .catch((error: unknown) =>
        setNote({ tone: "error", text: `Not saved: ${messageOf(error)}` }),
      );

  const treatAsFree = () =>
    billing
      .setOwnerDeclaration(providerId, { ownerFreeTier: true })
      .then(() => {
        void modelRegistry.refresh(true);
        setNote({ tone: "ok", text: `${name}: this key is treated as the free tier.` });
      })
      .catch((error: unknown) =>
        setNote({ tone: "error", text: `Not saved: ${messageOf(error)}` }),
      );

  const allowPaid = () =>
    billing
      .setPaidAccess(true)
      .then(() => {
        void modelRegistry.refresh(true);
        setNote({
          tone: "ok",
          text: "Paid access is on. Paid and cost-unknown models can appear.",
        });
      })
      .catch((error: unknown) =>
        setNote({ tone: "error", text: `Paid access was not turned on: ${messageOf(error)}` }),
      );

  const removeMarks = async () => {
    try {
      await billing.setOwnerDeclaration(providerId, { ownerFreeTier: false });
      for (const row of declared) {
        const modelId = row.id.includes(":") ? row.id.split(":").slice(1).join(":") : row.id;
        await billing.setOwnerDeclaration(providerId, { modelId, mark: "auto" });
      }
      void modelRegistry.refresh(true);
      setNote({
        tone: "ok",
        text: `${name}: your free-tier marks are removed. Official proof decides again.`,
      });
    } catch (error) {
      setNote({ tone: "error", text: `Not removed: ${messageOf(error)}` });
    }
  };

  return (
    <div className="mt-2 space-y-1.5">
      <p className="text-meta-sm text-muted-foreground">
        {checking ? "checking the connection…" : connected ? "connected" : "not connected"} ·{" "}
        {found} found · USABLE NOW {usable.length} · HIDDEN {hidden.length}
        {cooling.length ? ` · limited ${cooling.length}` : ""}
        {reasonLine ? ` · ${reasonLine}` : ""}
        {localWhy ? ` · ${localWhy}` : ""}
      </p>
      {providerId === "groq" ? (
        <p className="text-meta-sm text-muted-foreground">
          Groq publishes Developer prices, not a free-model list. If this account is on the Free
          plan (no payment method added), press Treat key as free tier: FRIDAY then uses every Groq
          model inside its free limits, and a model that hits a limit rests only for the wait Groq
          names before another one answers. Do not press it on a paid account.
        </p>
      ) : null}
      {cloud ? (
        <div className="flex flex-wrap gap-1">
          <Button
            size="sm"
            variant="outline"
            title="You tell FRIDAY this account is on the provider's free plan"
            onClick={() => setAsk("free-tier")}
          >
            Treat key as free tier
          </Button>
          {rows.some((model) => model.reason === "pricing-stale") ? (
            <p className="text-meta-sm text-muted-foreground">pricing info is stale, refresh now</p>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={!markTarget}
            title="You tell FRIDAY this one model costs nothing on this account"
            onClick={() => setAsk("mark-free")}
          >
            Mark this model free
          </Button>
          {declared.length > 0 ? (
            <Button size="sm" variant="outline" onClick={() => removeMarks()}>
              Remove my free-tier marks
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            title="Turns paid AI access on. The same switch is in the Limits tab."
            onClick={() => setAsk("allow-paid")}
          >
            Allow paid
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!pick}
            title="Pins this model and switches chat to Manual"
            onClick={() => {
              if (!pick) return;
              void pinManualModel(pick.id)
                .then(() =>
                  setNote({
                    tone: "ok",
                    text: `${pick.choiceLabel || pick.label} is the manual pick. Chat is on Manual.`,
                  }),
                )
                .catch((error: unknown) =>
                  setNote({ tone: "error", text: `Not pinned: ${messageOf(error)}` }),
                );
            }}
          >
            Pick model
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={keptHere}
            title={
              keptHere
                ? "The Private quality target keeps chat on this PC, so nothing is sent."
                : undefined
            }
            onClick={() => {
              setNote(null);
              setWatchFrom(newest?.id ?? null);
              engine.testProviderChat(providerId as ProviderId);
            }}
          >
            Test chat
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={keptHere}
            title={
              keptHere
                ? "The Private quality target keeps chat on this PC, so nothing is sent."
                : undefined
            }
            onClick={() => {
              // The models picked for chat, else the saved allowlist: the two lists an owner "selects" models in.
              const forProvider = (ids: readonly string[]) =>
                ids.filter((id) => id.startsWith(`${providerId}:`));
              const picked = forProvider(modelRegistry.selectedIds());
              const saved = allowlistStore.getSnapshot().saved;
              const selected = picked.length ? picked : forProvider(saved?.saved ? saved.ids : []);
              if (!selected.length) {
                setWatchFrom(undefined);
                setNote({
                  tone: "info",
                  text: "Pick models in Chat or save a Cloud models allowlist, then test them. No model was called.",
                });
                return;
              }
              setNote(null);
              setWatchFrom(newest?.id ?? null);
              engine.testSelectedModels(selected);
            }}
          >
            Test selected models
          </Button>
        </div>
      ) : null}
      <div aria-live="polite" className="min-h-4 text-meta-sm">
        {note ? (
          <p
            role={note.tone === "error" ? "alert" : "status"}
            className={note.tone === "error" ? "text-destructive" : "text-muted-foreground"}
          >
            {note.text}
          </p>
        ) : latest ? (
          <p
            role={latest.level === "error" ? "alert" : "status"}
            className={latest.level === "error" ? "text-destructive" : "text-muted-foreground"}
          >
            {latest.line}
          </p>
        ) : null}
      </div>

      <AlertDialog open={ask !== null} onOpenChange={(open) => (open ? undefined : setAsk(null))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {ask === "allow-paid"
                ? "Turn paid AI access on?"
                : ask === "mark-free"
                  ? `Mark ${markId} as free?`
                  : `Treat the ${name} key as free tier?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {ask === "allow-paid"
                ? "Paid and cost-unknown models can answer, and they can spend money. The budget and the emergency kill switch stay."
                : ask === "mark-free"
                  ? "Press this only if you know this model costs nothing on this account. If it is billed, FRIDAY can spend money on it."
                  : "Press this only if the account is on the provider's free plan with no payment method. On a paid account it can spend money."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                void (ask === "allow-paid"
                  ? allowPaid()
                  : ask === "mark-free"
                    ? markFree()
                    : treatAsFree())
              }
            >
              {ask === "allow-paid"
                ? "Turn paid access on"
                : ask === "mark-free"
                  ? "Mark as free"
                  : "Treat as free tier"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
