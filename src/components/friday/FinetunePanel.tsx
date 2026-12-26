/**
 * Local fine-tuning, in one panel: readiness of this PC, a training run proposed from the owner's own verified
 * successes (it still waits for his approval in the approval gate), the trained adapters, and the switch back to
 * the plain base model. Everything runs on this PC. It needs the installed desktop app.
 */
import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Cpu } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { modelRegistry } from "@/lib/friday/brain/model-registry";
import { askConfirm } from "@/lib/friday/ask-owner";
import { desktopApi } from "@/lib/friday/desktop";
import { kernelApi } from "@/lib/friday/kernel-api";
import { gateFromGovernor, rowsFromExperiences } from "@/lib/friday/learn-from-me";
import { acceptedLearnClasses } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import { experiences } from "@/lib/friday/self/task-ledger";
import {
  MIN_EXAMPLES,
  activateAdapter,
  buildTrainingSet,
  cancelFinetune,
  finetuneAdapters,
  finetuneAvailable,
  finetuneProbe,
  finetuneState,
  onFinetuneActive,
  onFinetuneRun,
  proposeFinetune,
  removeAdapter,
  type FinetuneAdapter,
  type FinetuneReadiness,
  type FinetuneRun,
} from "@/lib/friday/self/finetune";

type View = {
  readiness: FinetuneReadiness;
  runs: FinetuneRun[];
  adapters: FinetuneAdapter[];
  active: string | null;
};

export function FinetunePanel() {
  const prefs = usePreferences();
  const adaptersEnabled = prefs.toggles["brainLearnAdapters"] === true;
  const classesAccepted = acceptedLearnClasses(prefs.fields["brainLearnClasses"]);
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [base, setBase] = useState("");
  const [busy, setBusy] = useState(false);
  // Read again on every reload, which a finished run or a switched adapter triggers.
  const examples = reload >= 0 ? buildTrainingSet().length : 0;
  const bases = useMemo(
    () => modelRegistry.available().map((record) => ({ id: record.id, name: record.name })),
    [],
  );

  useEffect(() => {
    let alive = true;
    Promise.all([finetuneProbe(), finetuneState(), finetuneAdapters()])
      .then(([readiness, state, adapters]) => {
        if (!alive) return;
        setView({
          readiness,
          runs: state.runs.slice(0, 5),
          adapters: adapters.adapters,
          active: adapters.activeAdapter ?? state.activeAdapter,
        });
        setError(null);
      })
      .catch((failure) => {
        if (alive) setError(failure instanceof Error ? failure.message : String(failure));
      });
    const offRun = onFinetuneRun(() => setReload((n) => n + 1));
    const offActive = onFinetuneActive(() => setReload((n) => n + 1));
    return () => {
      alive = false;
      offRun?.();
      offActive?.();
    };
  }, [reload]);

  const refresh = () => setReload((n) => n + 1);

  // No base chosen: proposeFinetune trains this PC's own plan base (the best chat model that fits its card).
  const planned = view?.readiness.plan?.chat;
  const canPropose = Boolean(base || planned?.base);

  const propose = async () => {
    if (!canPropose) return;
    setBusy(true);
    try {
      // The rails: the owner's opt-in and data classes, rows tagged with their provenance, the kernel's one privacy
      // classifier, and what the resource governor says about this PC right now.
      const status = await desktopApi()
        ?.governorStatus?.()
        .catch(() => null);
      const out = await proposeFinetune({
        ...(base ? { base } : {}),
        adaptersEnabled,
        gate: gateFromGovernor(status),
        rows: rowsFromExperiences(experiences.successes(300)),
        classesAccepted,
        classify: async (text) => {
          const verdict = await kernelApi.privacy.classify(text);
          if (!verdict) throw new Error("the privacy classifier is offline");
          return verdict;
        },
      });
      if (out.started) toast.success("Training started on this PC");
      else toast.message(out.reason ?? "Training did not start");
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
      refresh();
    }
  };

  const act = async (label: string, run: () => Promise<{ ok: boolean; error?: string }>) => {
    try {
      const out = await run();
      if (out.ok) toast.success(label);
      else toast.error(out.error ?? "That did not work");
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : String(failure));
    }
    refresh();
  };

  const remove = async (adapter: FinetuneAdapter) => {
    const yes = await askConfirm({
      title: "Delete this adapter?",
      lines: [adapter.id, "Its files go from this PC. The base model stays."],
      confirmLabel: "Delete",
      destructive: true,
    });
    if (yes) await act("Adapter removed", () => removeAdapter(adapter.id));
  };

  return (
    <HudPanel title="Local fine-tune" hint="train on your own verified runs, on this PC">
      {!finetuneAvailable() ? (
        <EmptyState
          icon={Cpu}
          title="Needs the desktop app"
          hint="Local training runs in the installed FRIDAY app, with its own Python environment."
        />
      ) : error ? (
        <ErrorState title="Fine-tune status could not be read" error={error} onRetry={refresh} />
      ) : !view ? (
        <LoadingState label="Checking this PC…" rows={3} />
      ) : (
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill
              label={view.readiness.ready ? "ready" : "not ready"}
              tone={view.readiness.ready ? "accent" : "warning"}
            />
            <span className="text-meta-sm text-muted-foreground">{view.readiness.detail}</span>
          </div>
          <p className="text-data text-foreground">
            {examples} verified run(s) recorded; {MIN_EXAMPLES} safe ones are needed. Corrections,
            unchecked runs, anything with tool or web content and anything SENSITIVE are never used.
          </p>
          {adaptersEnabled && classesAccepted.length ? null : (
            <p className="text-meta-sm text-muted-foreground">
              Training is off. Turn on learning and allow a data class under{" "}
              <Link
                to="/settings"
                search={{ section: "brain" } as never}
                className="text-primary underline-offset-2 hover:underline"
              >
                Settings, Learn from me
              </Link>
              .
            </p>
          )}
          <label className="flex flex-wrap items-center gap-2 text-meta-sm text-muted-foreground">
            Base model
            <select
              value={base}
              onChange={(event) => setBase(event.target.value)}
              className="rounded-md border border-border bg-background px-1 text-data"
              aria-label="Base model to train an adapter for"
            >
              <option value="">choose one</option>
              {bases.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              disabled={
                !canPropose ||
                busy ||
                !view.readiness.ready ||
                !adaptersEnabled ||
                classesAccepted.length === 0 ||
                examples < MIN_EXAMPLES
              }
              title="Files the training in the approval gate; it starts after your yes"
              onClick={() => propose()}
            >
              Propose training
            </Button>
          </label>
          {!base && planned ? (
            <p className="text-meta-sm text-muted-foreground">
              {planned.base
                ? `No base chosen: this PC's plan trains a ${planned.adapterType.toUpperCase()} adapter. ${planned.reason}.`
                : `No base chosen, and ${planned.reason}.`}
            </p>
          ) : null}
          {view.runs.length ? (
            <ul className="grid gap-1">
              {view.runs.map((run) => (
                <li
                  key={run.id}
                  className="flex items-center justify-between gap-2 text-data text-muted-foreground"
                >
                  <span>
                    {run.base} · {run.examples} examples · {run.state}
                    {run.state === "running" ? ` ${Math.round(run.progress * 100)}%` : ""}
                    {run.loss !== null ? ` · loss ${run.loss.toFixed(3)}` : ""}
                  </span>
                  {run.state === "running" ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => act("Training stopped", cancelFinetune)}
                    >
                      Stop
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          {view.adapters.length ? (
            <ul className="grid gap-1" aria-label="Trained adapters">
              {view.adapters.map((adapter) => (
                <li key={adapter.id} className="flex items-center justify-between gap-2 text-data">
                  <span className="text-foreground">
                    {adapter.id}
                    {adapter.base ? ` · ${adapter.base}` : ""}
                    {adapter.id === view.active ? " · in use" : ""}
                  </span>
                  <span className="flex gap-1">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={adapter.id === view.active}
                      onClick={() => act("Adapter switched on", () => activateAdapter(adapter.id))}
                    >
                      Use
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => remove(adapter)}>
                      Remove
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-meta-sm text-muted-foreground">No adapter trained yet.</p>
          )}
          {view.active ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => act("Back on the plain base model", () => activateAdapter(null))}
            >
              Switch back to the plain base model
            </Button>
          ) : null}
        </div>
      )}
    </HudPanel>
  );
}
