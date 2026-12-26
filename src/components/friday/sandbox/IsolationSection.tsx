/** Where a project's commands run: the engines of this PC, which one is in use, and how to get the ones that are not. */
import { Boxes, Download, Loader2, Play, RefreshCw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import type { SandboxEngine } from "@/lib/friday/sandbox-lab";
import { cn } from "@/lib/utils";
import { engineState, plainWarning } from "./sandbox-model";
import type { Sandbox } from "./use-sandbox";

function EngineRow({ engine, sandbox }: { engine: SandboxEngine; sandbox: Sandbox }) {
  const { project, engines, progress } = sandbox;
  const inUse =
    project?.engine && project.engine !== "auto"
      ? project.engine
      : (engines?.selected?.id ?? "process");
  const used = inUse === engine.id;
  const state = engineState(engine);
  const busy = sandbox.busy(`engine:${engine.id}`);
  const usable = engine.eligible !== false;
  return (
    <li
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-ctl border border-border bg-surface px-3 py-2",
        used && "border-primary/50 bg-primary/5",
      )}
    >
      <div className="min-w-[14rem] flex-1">
        <p className="flex flex-wrap items-center gap-2 text-xs text-foreground">
          {engine.label}
          <StatusPill label={state.word} tone={state.tone} />
          {used && project ? <StatusPill label={`in use: ${project.name}`} tone="primary" /> : null}
        </p>
        <p className="mt-0.5 text-note text-muted-foreground">{engine.summary}</p>
        <p className="text-meta-sm text-muted-foreground" title={engine.detail}>
          {engine.isolation}
          {state.says ? ` · ${state.says}` : ""}
        </p>
        {busy && progress?.id === engine.id ? (
          <p role="status" className="text-meta-sm text-primary">
            {progress.text}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {usable && engine.installed && !engine.ready && engine.canStartService ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => sandbox.startEngine(engine.id, engine.label)}
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
            {busy ? "Starting…" : "Start service"}
          </Button>
        ) : null}
        {usable && !engine.installed ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy || engine.awaitingRestart}
            title={engine.sources[0] ? `From ${engine.sources[0]}` : undefined}
            onClick={() => sandbox.installEngine(engine.id)}
          >
            {busy ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Download className="size-3.5" />
            )}
            {busy ? "Installing…" : engine.awaitingRestart ? "Restart Windows" : "Install"}
          </Button>
        ) : null}
        {usable && engine.installed && engine.launchOnly ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => sandbox.launchEngine(engine.id)}
          >
            <Play className="size-3.5" /> Launch session
          </Button>
        ) : null}
        {usable && engine.installed && !engine.launchOnly ? (
          <Button
            size="sm"
            variant={used ? "default" : "outline"}
            disabled={!engine.ready || !project || used || sandbox.busy(`pick:${engine.id}`)}
            title={
              used
                ? "This project uses it now"
                : !project
                  ? "Create a sandbox project first"
                  : !engine.ready
                    ? "It does not answer yet"
                    : `Run ${project.name} in it`
            }
            onClick={() => sandbox.pickEngine(engine.id, engine.label)}
          >
            <Boxes className="size-3.5" /> {used ? "In use" : "Use for project"}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

export function IsolationSection({ sandbox }: { sandbox: Sandbox }) {
  const { engines } = sandbox;
  const selected = engines?.selected;
  const edition = engines?.edition;
  const rows = engines?.engines ?? [];
  // What works stands first; what this PC cannot run stands last.
  const rank = (engine: SandboxEngine) =>
    engine.ready ? 0 : engine.eligible === false ? 3 : engine.installed ? 1 : 2;
  return (
    <HudPanel
      title="Isolation engines"
      icon={ShieldCheck}
      hint={`${rows.filter((e) => e.ready).length} of ${rows.length} ready`}
      actions={
        <Button
          size="sm"
          variant="ghost"
          disabled={sandbox.busy("engines")}
          onClick={() => sandbox.detectEngines()}
        >
          <RefreshCw className={cn("size-3.5", sandbox.busy("engines") && "animate-spin")} /> Detect
        </Button>
      }
    >
      <p className="mb-2 text-xs text-muted-foreground">
        Every command of a project runs inside the engine it uses. FRIDAY takes the strongest one
        that is ready, and uses the same lab in Auto mode for her own checks and tests.
      </p>
      {selected ? (
        <p className="mb-2 text-xs text-muted-foreground">
          Taken now: <span className="text-foreground">{selected.label}</span>
          {selected.isolated
            ? ", kept apart from this PC."
            : ", watched but not kept apart from this PC."}{" "}
          {plainWarning(selected.warning)}
        </p>
      ) : null}
      {edition?.platform === "win32" && !edition.windowsSandboxEligible ? (
        <p className="mb-2 text-xs text-muted-foreground">
          Windows Sandbox is not offered
          {edition.home
            ? ": this PC has Windows Home, which cannot run it."
            : ": this Windows edition cannot run it."}
        </p>
      ) : null}
      {engines === null ? (
        <LoadingState label="Looking for engines on this PC…" rows={4} />
      ) : rows.length ? (
        <ul className="space-y-1.5">
          {[...rows]
            .sort((a, b) => rank(a) - rank(b))
            .map((engine) => (
              <EngineRow key={engine.id} engine={engine} sandbox={sandbox} />
            ))}
        </ul>
      ) : (
        <EmptyState title="No engine could be read" hint="Press Detect to look again." />
      )}
    </HudPanel>
  );
}
