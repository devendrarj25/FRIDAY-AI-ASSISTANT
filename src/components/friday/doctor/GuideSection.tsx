/** Setting FRIDAY up, step by step: what to do, what usually goes wrong, and which steps this PC has behind it. */
import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, BookOpen, Mic, ShieldCheck, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HudPanel, StatusPill } from "@/components/friday/ui";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { isHealthy, isProblemCheck, type DoctorCheck } from "@/lib/friday/doctor-engine";
import { ownerWave7Steps } from "@/lib/friday/free-board";
import type { NavPath } from "@/lib/friday/navigation";

type Checks = readonly DoctorCheck[];
/** The check is healthy; null when the scan holds no such check. */
const well = (checks: Checks, id: string): boolean | null => {
  const check = checks.find((one) => one.id === id);
  return check ? isHealthy(check.status) : null;
};

const INSTALL_STEPS: readonly {
  title: string;
  body: string;
  issue: string;
  open?: { label: string; to: NavPath };
  /** Read from the last scan; null: cannot be told. */
  done: (checks: Checks) => boolean | null;
}[] = [
  {
    title: "1 · Download the installer",
    body: "Grab FRIDAY-Setup-x.y.z.exe from the Import & Build page (Build EXE) or from your release folder. Keep the .exe and the checksum file together.",
    issue:
      "SmartScreen blocks the file → More info → Run anyway (the build is unsigned by default).",
    open: { label: "Open Import & Build", to: "/import" },
    done: (checks) => well(checks, "friday-core"),
  },
  {
    title: "2 · Approve the installer",
    body: "Approve elevation for the installer when Windows asks. The installed FRIDAY app itself runs as your signed-in user. Choose a data folder on a fast drive (e.g. D:\\FRIDAY).",
    issue:
      "Error 1603 usually means an old FRIDAY is still running — close it from the tray, then retry.",
    done: (checks) => well(checks, "friday-core"),
  },
  {
    title: "3 · Pick your primary folder",
    body: "On first launch FRIDAY asks for one root folder. Everything under it is scanned, indexed into local vector memory and watched for changes.",
    issue: "Folder not writable → pick a path outside OneDrive and outside Program Files.",
    open: { label: "Open Folders", to: "/workspace" },
    done: (checks) => well(checks, "workspace"),
  },
  {
    title: "4 · Install the runtime pieces",
    body: "Open Install Manager and install Python kernel deps, the local model runtime (llama.cpp first, then Ollama) and the vector database. FRIDAY verifies each one.",
    issue: "Port 8765 already in use → change bridge.port in config/kernel.yaml and restart.",
    open: { label: "Open Install Manager", to: "/install-manager" },
    done: (checks) => well(checks, "kernel"),
  },
  {
    title: "5 · Pull your models",
    body: "Models page → pull the brain, coder and embedding models. GPU acceleration is selected automatically when CUDA is available.",
    issue:
      "Model loads on CPU → update the NVIDIA driver, then re-run the hardware detection on this page.",
    open: { label: "Open Models", to: "/models" },
    done: (checks) => well(checks, "models"),
  },
  {
    title: "6 · Verify",
    body: "Come back here and run Deep Doctor. Every check must be green before FRIDAY takes autonomous actions.",
    issue: "Any red check shows its cause, the dependency it needs and the exact fix command.",
    done: (checks) => (checks.length ? !checks.some((check) => isProblemCheck(check)) : null),
  },
];

export function GuideSection({ checks, live }: { checks: Checks; live: boolean }) {
  const navigate = useNavigate();
  return (
    <>
      <HudPanel title="Installation guide" icon={BookOpen} hint="Windows · step by step">
        <ol className="grid gap-2 lg:grid-cols-2">
          {INSTALL_STEPS.map((step) => {
            const done = live ? step.done(checks) : null;
            const { open } = step;
            return (
              <li
                key={step.title}
                className="flex flex-col rounded-ctl border border-border bg-surface px-3 py-2"
              >
                <p className="flex flex-wrap items-center gap-2 text-sm text-primary">
                  {step.title}
                  {done === null ? null : (
                    <StatusPill
                      label={done ? "done" : "to do"}
                      tone={done ? "accent" : "warning"}
                    />
                  )}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">{step.body}</p>
                <p className="mt-1.5 flex gap-1.5 text-note text-warning">
                  <Wrench className="mt-0.5 size-3 shrink-0" />
                  {step.issue}
                </p>
                {open ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className={`mt-2 self-start ${SMALL_BUTTON}`}
                    onClick={() => navigate({ to: open.to })}
                  >
                    {open.label} <ArrowRight className="size-3.5" />
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ol>
        <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
          <ShieldCheck className="size-3.5 text-success" />
          FRIDAY never uploads your files — every check above runs on this PC.
        </p>
      </HudPanel>
      <HudPanel title="Windows voice and free-model check" icon={Mic} hint="try it yourself once">
        <ol className="list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
          {ownerWave7Steps().map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            onClick={() => navigate({ to: "/settings", search: { section: "voice" } as never })}
          >
            Open voice settings <ArrowRight className="size-3.5" />
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            onClick={() => navigate({ to: "/models" })}
          >
            Open Models <ArrowRight className="size-3.5" />
          </Button>
        </div>
      </HudPanel>
    </>
  );
}
