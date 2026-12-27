/**
 * "Set FRIDAY up": the small offline chat model, the voice engines and any free-tier keys, in one go. A button that opens
 * a dialog, so any page can offer it. It is never a startup gate: FRIDAY opens as soon as a folder exists.
 */
import { useEffect, useState } from "react";
import { CheckCircle2, CircleDashed, Loader2, Sparkles, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  bootstrapModels,
  BOOTSTRAP_VOICE_PACKAGES,
  FREE_TIER_PROVIDERS,
  runFirstRunBootstrap,
  skipFirstRun,
  type BootstrapModel,
  type BootstrapStep,
} from "@/lib/friday/first-run";

const STEP_ICON = {
  pending: <CircleDashed className="mt-0.5 size-4 text-muted-foreground" />,
  skipped: <CircleDashed className="mt-0.5 size-4 text-muted-foreground" />,
  running: <Loader2 className="mt-0.5 size-4 animate-spin text-primary" />,
  done: <CheckCircle2 className="mt-0.5 size-4 text-accent" />,
  failed: <XCircle className="mt-0.5 size-4 text-destructive" />,
};

export function FirstRunSetup({ open, onDone }: { open: boolean; onDone: () => void }) {
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [steps, setSteps] = useState<BootstrapStep[]>([]);
  const [state, setState] = useState<"ask" | "busy" | "end">("ask");
  const [problem, setProblem] = useState("");
  // What this PC gets is read from its plan before he presses, so the press is a yes to exactly that.
  const [wanted, setWanted] = useState<BootstrapModel[] | null>(null);
  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    void bootstrapModels().then((list) => live && setWanted(list));
    return () => {
      live = false;
    };
  }, [open]);
  const failed = steps.filter((step) => step.state === "failed").length;

  const start = async () => {
    setState("busy");
    setProblem("");
    const entries = FREE_TIER_PROVIDERS.filter((p) => (keys[p.id] ?? "").trim()).map((p) => ({
      id: p.id,
      apiKey: keys[p.id] ?? "",
    }));
    try {
      // The dialog names the model and the voice engines before "Set FRIDAY up": the press is the owner's OK for those
      // installs, so Balanced does not stop each one at "Needs OK" again.
      await runFirstRunBootstrap({ keys: entries, onStep: setSteps, consent: true });
      setKeys({});
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : "The setup stopped.");
    }
    // How it went stays on screen: a step that failed is not hidden by a closing window.
    setState("end");
  };
  const skip = async () => {
    setState("busy");
    await skipFirstRun().catch(() => undefined);
    setState("ask");
    onDone();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && state !== "busy" && onDone()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Set FRIDAY up</DialogTitle>
          <DialogDescription>
            {wanted
              ? `Downloads what fits this PC: ${wanted.map((one) => `her ${one.what} (${one.name})`).join(", ")}, and the voice engines (${BOOTSTRAP_VOICE_PACKAGES.join(", ")}), so chat and Auto mode work straight away.`
              : "Reading what fits this PC…"}
          </DialogDescription>
        </DialogHeader>
        {steps.length ? (
          <ul className="space-y-2" aria-live="polite">
            {steps.map((step) => (
              <li key={step.id} className="flex items-start gap-2 text-sm">
                {STEP_ICON[step.state]}
                <span className="min-w-0 flex-1">
                  <span className="text-foreground">{step.label}</span>{" "}
                  <span className="break-words text-muted-foreground">{step.detail}</span>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              A key of a provider with a free plan can be added too. Leave out what you do not have:
              the offline model is installed either way.
            </p>
            {FREE_TIER_PROVIDERS.map((provider) => (
              <label key={provider.id} className="block space-y-1">
                <span className="text-xs text-muted-foreground">
                  {provider.name}: make a key at {provider.keysUrl}
                </span>
                <Input
                  type="password"
                  autoComplete="off"
                  placeholder={`${provider.name} API key (optional)`}
                  value={keys[provider.id] ?? ""}
                  onChange={(e) =>
                    setKeys((current) => ({ ...current, [provider.id]: e.target.value }))
                  }
                  disabled={state === "busy"}
                />
              </label>
            ))}
          </div>
        )}
        {problem ? (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        ) : null}
        <DialogFooter>
          {state === "end" ? (
            <>
              {failed || problem ? (
                <Button variant="outline" onClick={() => start()}>
                  Try again
                </Button>
              ) : null}
              <Button
                onClick={() => {
                  setSteps([]);
                  setState("ask");
                  onDone();
                }}
              >
                Done
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={() => skip()} disabled={state === "busy"}>
                Skip for now
              </Button>
              <Button onClick={() => start()} disabled={state === "busy" || !wanted}>
                {state === "busy" ? "Setting up…" : "Set FRIDAY up"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The button and its dialog together, for a page that offers the setup. */
export function FirstRunSetupButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Sparkles className="size-3.5" /> Set FRIDAY up
      </Button>
      <FirstRunSetup open={open} onDone={() => setOpen(false)} />
    </>
  );
}
