/** What FRIDAY thinks should be repaired or improved, each with its evidence. Nothing starts without a press here. */
import { Ban, ChevronRight, Lightbulb, RefreshCw, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { EmptyState, HudPanel, StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { doctor } from "@/lib/friday/doctor-engine";
import { self, type Proposal } from "@/lib/friday/self/self-manager";
import { TILE } from "./self-tones";

const RISK = { safe: "accent", review: "warning", risky: "destructive" } as const;

/** Starts one proposal the way its kind asks for. Returns why not, or "". */
function start(proposal: Proposal): string {
  if (proposal.kind === "maintenance")
    return self.adopt(proposal) ? "" : "That change is no longer pending — rescan the project.";
  if (proposal.kind === "repair") {
    const id = proposal.id.slice("repair:".length);
    const check = doctor.getSnapshot().checks.find((one) => one.id === id);
    if (!check) return "That check is no longer reported — re-run the doctor.";
    self.repair(check);
    return "";
  }
  self.grow(proposal);
  return "";
}

export function ProposalsPanel({
  proposals,
  onStarted,
}: {
  proposals: readonly Proposal[];
  /** Opens the list of what runs. */
  onStarted: () => void;
}) {
  return (
    <HudPanel
      title="Improvements FRIDAY proposes"
      icon={Lightbulb}
      hint={proposals.length ? `${proposals.length} open` : "nothing open"}
      actions={
        <>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              self.pulse();
              const open = self.getSnapshot().proposals.filter((p) => p.state === "open").length;
              toast.message(open ? `${open} proposal(s) open` : "Nothing needs a change now.");
            }}
          >
            <RefreshCw className="size-3.5" /> Re-check
          </Button>
          <Button
            size="sm"
            onClick={() => {
              const count = self.autoSafeFix();
              if (count) {
                toast.success(`${count} safe repair(s) started`);
                onStarted();
              } else toast.message("Nothing safe to repair right now");
            }}
          >
            <Wand2 className="size-3.5" /> Auto safe fix
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!proposals.length}
            title={!proposals.length ? "Nothing is proposed" : undefined}
            onClick={() => toast.message(`${self.dismissOpen()} proposal(s) dismissed`)}
          >
            Dismiss all
          </Button>
        </>
      }
    >
      {proposals.length ? (
        <ul className="grid gap-2 xl:grid-cols-2">
          {proposals.map((proposal) => (
            <li key={proposal.id} className={TILE}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium text-foreground">
                    {proposal.title}
                  </p>
                  <p className="mt-1 break-words text-xs text-muted-foreground">
                    {proposal.rationale}
                  </p>
                  <p className="mt-1 break-words text-meta text-muted-foreground/80">
                    evidence · {proposal.evidence}
                  </p>
                </div>
                <StatusPill label={proposal.risk} tone={RISK[proposal.risk]} />
              </div>
              <div className="mt-2 flex gap-2">
                <Button
                  size="sm"
                  aria-label={`Start: ${proposal.title}`}
                  onClick={() => {
                    const problem = start(proposal);
                    if (problem) toast.error(problem);
                    else {
                      toast.success(`Started: ${proposal.title}`);
                      onStarted();
                    }
                  }}
                >
                  Start <ChevronRight className="size-3.5" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Dismiss: ${proposal.title}`}
                  onClick={() => {
                    self.dismiss(proposal.id);
                    toast.message(`Dismissed: ${proposal.title}`);
                  }}
                >
                  <Ban className="size-3.5" /> Dismiss
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={Lightbulb}
          title="No proposals"
          hint="FRIDAY only suggests changes when a real signal — a failed task, a broken check, a missing dependency — justifies one."
        />
      )}
    </HudPanel>
  );
}
