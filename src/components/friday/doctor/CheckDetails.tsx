/** One check in full: what was found, why, what to do, what was measured and what a repair of it did. */
import { useState } from "react";
import { ClipboardCopy, Copy, ExternalLink, MessageSquare, RefreshCw, Wrench } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import { DetailsSheet } from "@/components/friday/capability/DetailsSheet";
import { openExternal } from "@/lib/friday/live-browser";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { toneText } from "@/components/friday/tones";
import {
  isHealthy,
  needOf,
  ownSteps,
  type DoctorCheck,
  type DoctorLog,
} from "@/lib/friday/doctor-engine";
import { DOCTOR_ADDRESS } from "@/lib/friday/doctor-sections";
import { checkPill, checkText, logOf, measuredOf, nextStep } from "./doctor-model";
import { LogLines } from "./RepairsSection";
import { NextStepButton, type StepGate } from "./NextStepButton";

const NEED_LINE = {
  problem: "This needs to be settled.",
  decision: "FRIDAY works, and this makes it better.",
  note: "A note: nothing to do.",
  addon: "Optional: FRIDAY works without it.",
  none: "All is well here.",
};

const openDocs = async (url: string) => {
  const answer = await openExternal(url);
  if (!answer?.ok) toast.error(answer?.error || "The page could not be opened.");
};

export function CheckDetails({
  check,
  log,
  gate,
  onCopy,
  onAsk,
  onClose,
}: {
  check: DoctorCheck;
  log: readonly DoctorLog[];
  gate: StepGate;
  onCopy: (text: string, what: string) => void;
  onAsk: (check: DoctorCheck) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState("overview");
  const need = needOf(check);
  const healthy = isHealthy(check.status);
  const measured = measuredOf(check);
  const own = logOf(log, check);
  const steps = healthy ? [] : ownSteps(check);
  const main = nextStep(check);
  const docs = /^https:\/\/\S+$/.test(check.docs ?? "") ? check.docs! : "";
  return (
    <DetailsSheet
      title={check.label}
      badges={<StatusPill {...checkPill(check)} />}
      summary={`${check.group}. ${NEED_LINE[need]}`}
      idPrefix="doctor-check"
      backTo={`[data-check="${CSS.escape(check.id)}"]`}
      tabs={DOCTOR_ADDRESS.details
        .filter((one) => one.key !== "measured" || measured.length)
        .map((one) => ({
          ...one,
          ...(one.key === "log" ? { count: own.length } : {}),
        }))}
      value={tab}
      onTab={setTab}
      onClose={onClose}
      header={
        <div className="flex flex-wrap gap-2">
          {need !== "none" && need !== "note" ? <NextStepButton check={check} gate={gate} /> : null}
          {check.fixable && !healthy && main.kind !== "repair" ? (
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              disabled={gate.busy || Boolean(gate.held)}
              {...(gate.held ? { title: gate.held } : {})}
              onClick={() => gate.onRepair(check)}
            >
              <Wrench className="size-3.5" /> Try the repair again
            </Button>
          ) : null}
          {main.kind !== "recheck" || need === "none" || need === "note" ? (
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              disabled={gate.busy}
              title="Runs a quick scan"
              onClick={gate.onRecheck}
            >
              <RefreshCw className={`size-3.5 ${gate.busy ? "animate-spin" : ""}`} /> Re-check
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            onClick={() => onCopy(checkText(check), "The check")}
          >
            <Copy className="size-3.5" /> Copy
          </Button>
          <Button size="sm" variant="outline" className={SMALL_BUTTON} onClick={() => onAsk(check)}>
            <MessageSquare className="size-3.5" /> Ask FRIDAY about it
          </Button>
        </div>
      }
    >
      {tab === "overview" ? (
        <dl className="space-y-3 text-sm">
          <div>
            <dt className="label-xs text-muted-foreground">Found</dt>
            <dd className="mt-1 whitespace-pre-wrap break-words text-foreground">{check.detail}</dd>
          </div>
          {check.cause && check.cause !== check.detail ? (
            <div>
              <dt className={`label-xs ${toneText("warning")}`}>Cause</dt>
              <dd className="mt-1 break-words text-foreground">{check.cause}</dd>
            </div>
          ) : null}
          {check.before && check.before !== check.status ? (
            <div>
              <dt className="label-xs text-muted-foreground">Since the last scan</dt>
              <dd className={`mt-1 ${toneText("primary")}`}>
                {check.before} → {check.status}
              </dd>
            </div>
          ) : null}
          {steps.length ? (
            <div>
              <dt className="label-xs text-muted-foreground">What to do</dt>
              <dd className="mt-1">
                <ol className="list-decimal space-y-1 pl-5 text-foreground">
                  {steps.map((step) => (
                    <li key={step} className="break-words">
                      {step}
                    </li>
                  ))}
                </ol>
              </dd>
            </div>
          ) : null}
          {docs ? (
            <div>
              <dt className="label-xs text-muted-foreground">Read more</dt>
              <dd className="mt-1">
                <Button
                  size="sm"
                  variant="outline"
                  className={`max-w-full ${SMALL_BUTTON}`}
                  title={docs}
                  onClick={() => openDocs(docs)}
                >
                  <ExternalLink className="size-3.5" />
                  <span className="truncate">{new URL(docs).hostname}</span>
                </Button>
              </dd>
            </div>
          ) : null}
          {check.command ? (
            <div>
              <dt className="label-xs text-muted-foreground">Command</dt>
              <dd className="mt-1">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-auto max-w-full whitespace-normal break-all font-mono text-xs"
                  title="Copy this command"
                  onClick={() => onCopy(check.command!, "The command")}
                >
                  <ClipboardCopy className="size-3.5" /> {check.command}
                </Button>
              </dd>
            </div>
          ) : null}
        </dl>
      ) : tab === "measured" ? (
        <dl className="space-y-3 text-sm">
          {measured.map(([name, value]) => (
            <div key={name}>
              <dt className="label-xs text-muted-foreground">{name}</dt>
              <dd className="mt-1 whitespace-pre-wrap break-words font-mono text-xs">{value}</dd>
            </div>
          ))}
        </dl>
      ) : own.length ? (
        <LogLines rows={own} />
      ) : (
        <p className="text-meta text-muted-foreground">
          No repair of this ran since FRIDAY opened.
        </p>
      )}
    </DetailsSheet>
  );
}
