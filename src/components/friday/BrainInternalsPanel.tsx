/**
 * Brain internals, read straight from the live stores: what the forges drafted for a missing ability, how many
 * modules and tools the last route scored, the source-health result, the dev baseline, the last turn's durable
 * mark. A small tool sits here as well: "which skill would take this request". Nothing here changes anything.
 * (Her own source is read under Health, in self/SourceBrowser.tsx.)
 */
import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HudPanel, StatusPill } from "@/components/friday/ui";
import { recentAgentGapDrafts } from "@/lib/friday/brain/agent-forge";
import { baselineAlreadyInstalled } from "@/lib/friday/brain/cognitive-baseline";
import { lastMark } from "@/lib/friday/brain/cognitive-runtime";
import { lastModuleScoredCount } from "@/lib/friday/brain/module-router";
import { recentModuleGapDrafts } from "@/lib/friday/brain/module-forge";
import { pluginForgeAvailable, recentPluginGapDrafts } from "@/lib/friday/brain/plugin-forge";
import { lastSourceHealth } from "@/lib/friday/brain/self-diagnosis";
import { routeSkill, type SkillRun } from "@/lib/friday/brain/skill-router";
import { lastToolScoredCount } from "@/lib/friday/brain/tool-router";
import { recentWorkflowGapDrafts, workflowForgeAvailable } from "@/lib/friday/brain/workflow-forge";
import { devBaseline } from "@/lib/friday/self/dev-pipeline";
import { useBrain } from "@/lib/friday/use-brain";

const when = (at: number) => (at ? new Date(at).toLocaleTimeString() : "never");

export function BrainInternalsPanel() {
  const brain = useBrain();
  const [tick, setTick] = useState(0);
  const [request, setRequest] = useState("");
  const [skill, setSkill] = useState<SkillRun | null | "none">(null);
  void tick;

  const forges = [
    { name: "agents", drafts: recentAgentGapDrafts(3), ready: true },
    { name: "modules", drafts: recentModuleGapDrafts(3), ready: true },
    { name: "plugins", drafts: recentPluginGapDrafts(3), ready: pluginForgeAvailable() },
    { name: "workflows", drafts: recentWorkflowGapDrafts(3), ready: workflowForgeAvailable() },
  ];
  const health = lastSourceHealth();
  const baseline = devBaseline();
  const latestRunId = brain.runs[0]?.id ?? "";
  const mark = latestRunId ? lastMark(latestRunId) : null;
  const passing = baseline ? Object.values(baseline.checks).filter(Boolean).length : 0;
  const total = baseline ? Object.keys(baseline.checks).length : 0;

  const ask = async () => {
    const text = request.trim();
    if (!text) return;
    try {
      setSkill((await routeSkill(text)) ?? "none");
    } catch (failure) {
      setSkill(null);
      toast.error(failure instanceof Error ? failure.message : String(failure));
    }
  };

  return (
    <HudPanel
      title="Brain internals"
      hint="live, read only"
      actions={
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setTick((n) => n + 1);
            toast.message("Read again from the live stores.");
          }}
        >
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      }
    >
      <div className="grid gap-3 text-sm">
        <div className="grid gap-1">
          <p className="label-xs text-primary/70">Drafts for abilities she lacked</p>
          {forges.map((forge) => (
            <div key={forge.name} className="flex flex-wrap items-center gap-2 text-meta-sm">
              <span className="w-20 text-muted-foreground">{forge.name}</span>
              <StatusPill
                label={forge.ready ? `${forge.drafts.length} drafts` : "needs the desktop app"}
                tone={forge.ready ? (forge.drafts.length ? "accent" : "muted") : "warning"}
              />
              {forge.drafts[0] ? (
                <span className="min-w-0 truncate">
                  {forge.drafts[0].goal} · {forge.drafts[0].stage}
                </span>
              ) : null}
            </div>
          ))}
        </div>

        <div className="flex flex-wrap gap-x-6 gap-y-1 text-meta-sm text-muted-foreground">
          <span>
            last route scored <span className="text-primary">{lastModuleScoredCount()}</span>{" "}
            modules and <span className="text-primary">{lastToolScoredCount()}</span> tools
          </span>
          <span>
            cognitive baseline{" "}
            <span className="text-primary">
              {baselineAlreadyInstalled() ? "installed" : "not yet"}
            </span>
          </span>
          <span>
            last turn mark{" "}
            <span className="text-primary">
              {mark ? `${mark.state} · v${mark.version}` : "none yet"}
            </span>
          </span>
        </div>

        <div className="flex flex-wrap gap-x-6 gap-y-1 text-meta-sm text-muted-foreground">
          <span>
            source health{" "}
            <span className="text-primary">
              {health
                ? `${health.inspected ? "inspected" : "not inspected"} at ${when(health.at)}, ${health.problems.length} problems`
                : "not checked this session"}
            </span>
          </span>
          <span>
            dev baseline{" "}
            <span className="text-primary">
              {baseline ? `${passing}/${total} checks passed (${baseline.version})` : "none stored"}
            </span>
          </span>
        </div>

        <div className="grid gap-1">
          <p className="label-xs text-primary/70">Which skill would take this?</p>
          <div className="flex gap-2">
            <Input
              value={request}
              onChange={(event) => setRequest(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void ask();
              }}
              placeholder="Type a request"
              className="h-8 font-mono text-xs"
              aria-label="Request to route"
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!request.trim()}
              title={request.trim() ? undefined : "Type a request first"}
              onClick={() => ask()}
            >
              Route
            </Button>
          </div>
          {skill === "none" ? (
            <p className="text-meta-sm text-muted-foreground">No installed skill matches that.</p>
          ) : skill ? (
            <p className="text-meta-sm">
              <span className="text-primary">{skill.name}</span> · {skill.detail}
            </p>
          ) : null}
        </div>
      </div>
    </HudPanel>
  );
}
