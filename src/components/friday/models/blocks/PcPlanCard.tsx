import { useSyncExternalStore } from "react";
import { Download } from "lucide-react";
import { StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { modelByTag } from "@/lib/friday/model-catalog";
import { formatGb, isJobActive, models as engine, tagJobId } from "@/lib/friday/models-engine";
import { pcModelPlan } from "@/lib/friday/pc-model-plan";
import { useModelsPage } from "../use-models-page";

const nameOf = (tag: string) => modelByTag(tag)?.name ?? tag;

/**
 * The brains FRIDAY plans for this PC, from the one plan setup, the Doctor and the router read (`models:pc-plan`): who
 * writes in chat, who speaks, and the better one this PC could still have. Nothing downloads before he presses Get.
 */
export function PcPlanCard() {
  const plan = useSyncExternalStore(
    pcModelPlan.subscribe,
    pcModelPlan.getSnapshot,
    pcModelPlan.getSnapshot,
  );
  const { state } = useModelsPage();
  if (!plan?.ok) return null;
  const { chat, voice } = plan;
  const speed =
    voice?.inUse && voice.firstWordMs
      ? `first word in about ${(voice.firstWordMs / 1000).toFixed(1)} s (estimate)`
      : "";
  const rows = [
    { role: "Chat", ...chat, detail: "" },
    ...(voice ? [{ role: "Voice", ...voice, detail: speed }] : []),
  ];
  return (
    <section
      aria-label="FRIDAY's plan for this PC"
      data-pc-plan=""
      className="hud-tile space-y-2 rounded-surface p-3"
    >
      <p className="label-xs text-primary/80">FRIDAY&apos;s plan for this PC</p>
      <ul className="space-y-2">
        {rows.map((row) => {
          const offer = row.offer;
          const job = offer
            ? state.jobs.find((j) => j.modelId === tagJobId(offer.tag) && isJobActive(j.phase))
            : undefined;
          return (
            <li
              key={row.role}
              data-plan-role={row.role}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"
            >
              <span className="w-12 shrink-0 text-muted-foreground">{row.role}</span>
              <span className="font-medium">{nameOf(row.inUse ?? row.planned)}</span>
              <StatusPill
                label={row.inUse ? "In use" : "Not on this PC yet"}
                tone={row.inUse ? "accent" : "warning"}
              />
              {row.detail ? (
                <span className="text-meta text-muted-foreground">{row.detail}</span>
              ) : null}
              {offer ? (
                <span className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
                  {row.inUse
                    ? `${nameOf(offer.tag)} would be better here`
                    : `${nameOf(offer.tag)} fits this PC`}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={Boolean(job)}
                    aria-label={`Get ${nameOf(offer.tag)} for ${row.role.toLowerCase()}`}
                    onClick={() => engine.installTag(offer.tag)}
                  >
                    <Download className="size-3.5" aria-hidden="true" />
                    {job
                      ? `Downloading ${Math.round(job.progress)}%`
                      : `Get it${offer.sizeGb ? ` (${formatGb(offer.sizeGb)})` : ""}`}
                  </Button>
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
