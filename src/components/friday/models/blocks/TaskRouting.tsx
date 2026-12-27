import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { desktopApi } from "@/lib/friday/desktop";
import { HudPanel, StatusPill } from "@/components/friday/ui";
import { modelCatalog, providerById, specById, type RoutingTask } from "@/lib/friday/model-catalog";
import {
  MODEL_JOB_GROUPS,
  MODEL_JOBS,
  jobEffectLabel,
  jobsInGroup,
  type ModelJob,
} from "@/lib/friday/model-jobs";
import { jobModelOptions } from "@/lib/friday/models-chat";
import { models as engine } from "@/lib/friday/models-engine";
import { useModelsJump } from "../use-models-jump";
import { useModelsPage } from "../use-models-page";

/** The groups this block owns. The voice jobs (ear and voice) live in the Voice tab, not here. */
const GROUPS = MODEL_JOB_GROUPS.filter((group) => group.id !== "voice");
const VOICE_JOB_COUNT = MODEL_JOBS.filter((job) => job.group === "voice").length;

/**
 * Block "jobs" (Chat): one model per chat or memory job, from the jobs registry (model-jobs.ts). Each select writes
 * the same assignment the quick job chips in Answering chat now write. What reads an assignment is the pill beside the
 * job (`jobEffectLabel`): a job nothing reads says "not used yet" instead of pretending. An assignment is a preference:
 * the router still applies the mode and both firewalls, and only a model on this PC or a proven-free cloud model is used.
 */
export function TaskRouting() {
  const { state, statuses } = useModelsPage();
  const jump = useModelsJump();
  // His own models can be given a job like any other one on this PC.
  const catalog = [...modelCatalog, ...state.ownSpecs];
  const [checkpoints, setCheckpoints] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    void desktopApi()
      ?.comfyuiStatus?.()
      .then((row) => live && setCheckpoints(row?.checkpoints ?? []))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const row = (task: ModelJob) => {
    const options = jobModelOptions(task, catalog, (id) => statuses.get(id) ?? engine.statusOf(id));
    const current = state.routing[task.key];
    if (task.key === "image")
      return (
        <ImageJob key={task.key} job={task} current={current ?? ""} checkpoints={checkpoints} />
      );
    const effect = jobEffectLabel(task);
    const missing = current && !options.some((m) => m.id === current);
    return (
      <div
        key={task.key}
        data-job={task.key}
        className="hud-tile grid grid-cols-[minmax(0,1fr)_minmax(0,14rem)] items-center gap-3 rounded-surface px-3 py-2"
      >
        <div className="min-w-0">
          <p className="flex items-center gap-2 truncate text-sm">
            {task.label}
            <StatusPill label={effect.label} tone={effect.tone} />
          </p>
          <p className="text-meta-sm text-muted-foreground">{task.hint}</p>
        </div>
        <select
          aria-label={`Model for ${task.label}`}
          value={current ?? ""}
          onChange={(e) => engine.assign(task.key as RoutingTask, e.target.value || null)}
          className="h-8 w-full rounded-ctl border border-border bg-surface px-2 text-meta text-foreground outline-none focus:border-primary/50"
        >
          <option value="">— unassigned —</option>
          {missing ? (
            <option value={current}>{specById(current)?.name ?? current} (not available)</option>
          ) : null}
          {options.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} ({providerById.get(m.provider)?.name})
            </option>
          ))}
        </select>
      </div>
    );
  };
  return (
    <HudPanel title="Task routing" hint="one model per job">
      <div className="space-y-4">
        {GROUPS.map((group) => (
          <section key={group.id} aria-label={group.label} className="space-y-2">
            <div>
              <h4 className="label-xs text-primary/80">{group.label}</h4>
              <p className="text-meta-sm text-muted-foreground">{group.hint}</p>
            </div>
            {jobsInGroup(group.id).map(row)}
          </section>
        ))}
        <p className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
          <span>
            A job is a preference. Only a model on this PC or a proven-free cloud model is used for
            it, and privacy and billing rules still apply.
          </span>
          <Button
            size="sm"
            variant="link"
            className="h-auto p-0"
            onClick={() => jump({ section: "voice", open: "ears" })}
          >
            Ear and voice jobs ({VOICE_JOB_COUNT}) are in the Voice tab
          </Button>
        </p>
      </div>
    </HudPanel>
  );
}

const COMFY = "comfyui:";

/** The Image job: who draws. ComfyUI's checkpoints are read when the block opens; the cloud model stays the router's pick. */
function ImageJob({
  job,
  current,
  checkpoints,
}: {
  job: ModelJob;
  current: string;
  checkpoints: readonly string[];
}) {
  const effect = jobEffectLabel(job);
  const own = current.startsWith(COMFY) ? current.slice(COMFY.length) : "";
  return (
    <div
      data-job={job.key}
      className="hud-tile grid grid-cols-[minmax(0,1fr)_minmax(0,14rem)] items-center gap-3 rounded-surface px-3 py-2"
    >
      <div className="min-w-0">
        <p className="flex items-center gap-2 truncate text-sm">
          {job.label}
          <StatusPill label={effect.label} tone={effect.tone} />
        </p>
        <p className="text-meta-sm text-muted-foreground">
          {job.hint}
          {checkpoints.length ? "" : " Start ComfyUI to choose one of its models here."}
        </p>
      </div>
      <select
        aria-label={`Model for ${job.label}`}
        value={own ? current : ""}
        onChange={(event) => engine.assign("image", event.target.value || null)}
        className="h-8 w-full rounded-ctl border border-border bg-surface px-2 text-meta text-foreground outline-none focus:border-primary/50"
      >
        <option value="">Automatic (a connected cloud provider)</option>
        {own && !checkpoints.includes(own) ? (
          <option value={current}>{own} (ComfyUI does not answer)</option>
        ) : null}
        {checkpoints.map((name) => (
          <option key={name} value={`${COMFY}${name}`}>
            ComfyUI: {name}
          </option>
        ))}
      </select>
    </div>
  );
}
