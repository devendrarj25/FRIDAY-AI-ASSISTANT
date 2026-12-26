/**
 * Self-Management: is FRIDAY well, what she wants to improve, how much she may do alone, how good she is, and the record
 * of it. Five sections, each split into parts; every approval is said on top.
 */
import { useEffect, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  Copy,
  Database,
  Download,
  FlaskConical,
  Lightbulb,
  Loader2,
  MoreHorizontal,
  Network,
  ShieldCheck,
  SlidersHorizontal,
  Stethoscope,
} from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { BrainInternalsPanel } from "@/components/friday/BrainInternalsPanel";
import {
  BrainCheckPanel,
  ErrorClinicPanel,
  ModelComparePanel,
  PersonalEvalPanel,
  RetrievalAbPanel,
} from "@/components/friday/ErrorClinicPanels";
import { ExternalReadinessPanel } from "@/components/friday/ExternalReadinessPanel";
import { FinetunePanel } from "@/components/friday/FinetunePanel";
import { FormatAtlasPanel } from "@/components/friday/FormatAtlasPanel";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { SelfAtlasPanels } from "@/components/friday/SelfAtlasPanels";
import { SettleStrip, type SettleItem } from "@/components/friday/capability/SettleStrip";
import { SummaryTiles, type SummaryTile } from "@/components/friday/capability/SummaryTiles";
import { PartsList } from "@/components/friday/status/PartsList";
import { isPartProblem } from "@/components/friday/status/parts-model";
import { usePartsAddress } from "@/components/friday/status/use-parts-address";
import { useNow } from "@/components/friday/tasks/use-desk";
import { useWaiting } from "@/components/friday/tasks/use-waiting";
import { relativeTime } from "@/components/friday/tools/tool-model";
import { SegmentedControl } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { copyText } from "@/lib/friday/clipboard";
import { routeTarget } from "@/lib/friday/notifications";
import {
  SELF_ADDRESS,
  SELF_PARTS,
  selfPartOf,
  type SelfPart,
  type SelfSection,
} from "@/lib/friday/self-management-sections";
import { autonomy } from "@/lib/friday/self/autonomy";
import { latestRegressions } from "@/lib/friday/self/bank-history";
import { self, type HealthSignal } from "@/lib/friday/self/self-manager";
import { currentDiagnosis, diagnoseNow } from "@/lib/friday/self/self-section";
import { useAutonomy, useLedger, useSelf } from "@/lib/friday/self/use-self";
import { systemMap } from "@/lib/friday/system-map";
import { useDoctor } from "@/lib/friday/use-doctor";
import { useLivePoll } from "@/lib/friday/use-live-poll";
import { useDevPipeline, useSystemMap } from "@/lib/friday/use-system-map";
import { AbilityPanel } from "./AbilityPanel";
import { ApprovalsPart } from "./ApprovalsPart";
import { CorePart } from "./CorePart";
import { DevelopPanel } from "./DevelopPanel";
import { DiagnosisPanel } from "./DiagnosisPanel";
import { LedgerPart } from "./LedgerPart";
import { LifecyclesPanel } from "./LifecyclesPanel";
import { MaintenancePanel } from "./MaintenancePanel";
import { PolicyPanel } from "./PolicyPanel";
import { ProposalsPanel } from "./ProposalsPanel";
import { SourceBrowser } from "./SourceBrowser";
import { levelTone } from "./self-tones";

const ICONS = {
  health: Stethoscope,
  improvements: Lightbulb,
  autonomy: SlidersHorizontal,
  tests: FlaskConical,
  ledger: Network,
};

const LEVEL_WORD: Record<HealthSignal["level"], string> = {
  ok: "Healthy",
  unknown: "Unknown",
  warn: "Attention",
  error: "Problem",
};

type Place = { section: SelfSection; part: SelfPart };

/** What the press of a health signal opens. Memory has a page of its own. */
const SIGNAL_OPENS: Record<string, Place | "/memory"> = {
  runtime: { section: "health", part: "atlas" },
  tasks: { section: "ledger", part: "tasks" },
  memory: "/memory",
  diagnostics: { section: "health", part: "diagnosis" },
  source: { section: "health", part: "source" },
};

/** The first fact of a signal, short enough for its tile; the whole sentence is read out with it. */
function shortSignal({ id, level, detail }: HealthSignal): string {
  if (id === "runtime") return level === "ok" ? "connected" : "preview only";
  if (id === "tasks") return `${detail.match(/(\d+) failed/)?.[1] ?? "0"} failed`;
  if (id === "source" && level === "ok") return "no fault found";
  if (level === "unknown") return "not looked yet";
  if (id === "diagnostics" && level === "warn") {
    const notes = detail.match(/(\d+) warning/)?.[1];
    return notes === "1" ? "1 warning" : `${notes ?? "some"} warnings`;
  }
  return detail.split(/,| across /)[0]!.replace("(s)", detail.startsWith("1 ") ? "" : "s");
}

const MORE = [
  { label: "Open Doctor →", route: "/doctor", icon: Stethoscope },
  { label: "Open Updates →", route: "/settings?section=updates", icon: Download },
  { label: "Open Tasks →", route: "/tasks", icon: Network },
  { label: "Open Memory →", route: "/memory", icon: Database },
];

function usePlace() {
  const navigate = useNavigate();
  const link = SELF_ADDRESS.parse(
    (useSearch({ strict: false, shouldThrow: false }) ?? {}) as Record<string, unknown>,
  );
  const section: SelfSection = link.section ?? SELF_ADDRESS.defaultSection;
  return {
    section,
    part: selfPartOf(section, link.part),
    go: (to: { section: SelfSection; part?: SelfPart }) =>
      void navigate({
        to: SELF_ADDRESS.path,
        search: SELF_ADDRESS.parse(to) as never,
        resetScroll: false,
      }),
    open: (route: string) => void navigate(routeTarget(route) as never),
  };
}

export function SelfPage() {
  const { section, part, go, open } = usePlace();
  const [parts, goParts] = usePartsAddress(SELF_ADDRESS, { section: "ledger", part: "map" });
  const now = useNow();
  const state = useSelf();
  const doc = useDoctor();
  const waiting = useWaiting();
  const map = useSystemMap();
  const { runs } = useDevPipeline();
  const { tasks } = useLedger();
  const { halted } = useAutonomy();
  const [diagnosing, setDiagnosing] = useState(false);

  useLivePoll(
    "self.management",
    () => {
      self.pulse();
      systemMap.refresh();
    },
    8_000,
  );
  useEffect(() => {
    self.pulse();
  }, [doc.lastScanAt]);

  const diagnose = async () => {
    setDiagnosing(true);
    try {
      const { problems } = await diagnoseNow();
      go({ section: "health", part: "diagnosis" });
      if (problems) toast.message(`${problems} issue(s) — see proposals and Setup & Doctor`);
      else toast.success("Nothing flagged on this pass");
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setDiagnosing(false);
    }
  };
  const copyReport = async () =>
    (await copyText(currentDiagnosis()))
      ? toast.success("Diagnosis copied")
      : toast.error("Copying was blocked");

  const proposals = state.proposals.filter((proposal) => proposal.state === "open");
  const problems = map.entries.filter(isPartProblem);
  const running = tasks.filter((task) => task.status === "running").length;
  const worse = latestRegressions();
  const mine = waiting.some((item) => item.source === "gate" || item.source === "task");
  const answer = () =>
    mine || !waiting.length
      ? go({ section: "autonomy", part: "approvals" })
      : open("/tasks?section=waiting");

  const tiles: SummaryTile[] = [
    ...state.signals.map((signal) => {
      const to = SIGNAL_OPENS[signal.id] ?? {
        section: "health" as const,
        part: "diagnosis" as const,
      };
      return {
        key: signal.id,
        label: signal.label,
        value: LEVEL_WORD[signal.level],
        state: shortSignal(signal),
        tone: levelTone[signal.level] ?? "muted",
        on: to !== "/memory" && to.section === section && to.part === part,
        does: `${signal.detail}. ${to === "/memory" ? "Open Memory" : "Show it"}`,
        onPress: () => (to === "/memory" ? open(to) : go(to)),
      };
    }),
    {
      key: "waiting",
      label: "Waiting for you",
      value: waiting.length,
      state: waiting.length ? (waiting.length === 1 ? "question" : "questions") : "nothing",
      tone: waiting.length ? "warning" : "accent",
      on: section === "autonomy" && part === "approvals",
      does: "Show the approvals",
      onPress: answer,
    },
  ];

  const settle: SettleItem[] = [
    ...(halted
      ? [
          {
            id: "halted",
            text: "Stop everything is on: FRIDAY changes nothing.",
            tone: "destructive" as const,
            action: {
              label: "Resume FRIDAY",
              run: () => {
                autonomy.resume();
                toast.success("FRIDAY works again.");
              },
            },
          },
        ]
      : []),
    ...(waiting.length && !(section === "autonomy" && part === "approvals")
      ? [
          {
            id: "waiting",
            text:
              waiting.length === 1
                ? `One question waits for your yes: ${waiting[0]!.title.slice(0, 70)}`
                : `${waiting.length} questions wait for your yes.`,
            detail: waiting.map((item) => item.title).join("\n"),
            tone: "approval" as const,
            action: { label: "Answer", run: answer },
          },
        ]
      : []),
    ...(worse.length
      ? [
          {
            id: "worse",
            text: `The last Brain check scored worse on ${worse.length} ${worse.length === 1 ? "part" : "parts"}.`,
            detail: worse.join(", "),
            tone: "warning" as const,
            action: {
              label: "Show the check",
              run: () => go({ section: "tests", part: "check" }),
            },
          },
        ]
      : []),
  ];

  const content: Record<SelfPart, () => React.ReactNode> = {
    diagnosis: () => (
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <DiagnosisPanel at={state.lastPulseAt} now={now} />
        <ErrorClinicPanel />
      </div>
    ),
    atlas: () => <SelfAtlasPanels />,
    source: () => (
      <>
        <MaintenancePanel now={now} />
        <SourceBrowser />
      </>
    ),
    proposals: () => (
      <ProposalsPanel
        proposals={proposals}
        onStarted={() => go({ section: "improvements", part: "lifecycles" })}
      />
    ),
    develop: () => <DevelopPanel now={now} />,
    lifecycles: () => <LifecyclesPanel rows={state.lifecycles} now={now} />,
    approvals: () => <ApprovalsPart now={now} />,
    policy: () => <PolicyPanel />,
    core: () => <CorePart now={now} />,
    check: () => <BrainCheckPanel />,
    brain: () => <BrainInternalsPanel />,
    abilities: () => (
      <>
        <AbilityPanel now={now} />
        <FormatAtlasPanel />
      </>
    ),
    models: () => (
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <ModelComparePanel />
        <RetrievalAbPanel />
      </div>
    ),
    mine: () => <PersonalEvalPanel />,
    training: () => (
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <FinetunePanel />
        <ExternalReadinessPanel />
      </div>
    ),
    map: () => <PartsList title="Application map" at={parts} go={goParts} />,
    tasks: () => <LedgerPart now={now} />,
  };

  return (
    <AppShell
      title="Self-Management"
      subtitle={`Diagnosis · repair · upgrade · growth — pulsed ${relativeTime(state.lastPulseAt, now)}`}
      actions={
        <>
          <Button size="sm" disabled={diagnosing} onClick={() => diagnose()}>
            {diagnosing ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <ShieldCheck className="size-4" />
            )}
            Diagnose now
          </Button>
          <Button size="sm" variant="outline" onClick={() => copyReport()}>
            <Copy className="size-4" /> Copy report
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline">
                <MoreHorizontal className="size-4" /> More
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {MORE.map(({ label, route, icon: Icon }) => (
                <DropdownMenuItem key={route} onSelect={() => open(route)}>
                  <Icon className="size-3.5" /> {label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      }
    >
      <div className="space-y-3">
        <SummaryTiles label="FRIDAY's health at a glance" tiles={tiles} />
        <SettleStrip items={settle} />
        <SectionPageTabs
          address={SELF_ADDRESS}
          icons={ICONS}
          value={section}
          onChange={(next) => go({ section: next })}
          label="Sections of Self-Management"
          badges={{
            improvements: proposals.length ? { count: proposals.length } : {},
            autonomy: waiting.length
              ? { count: waiting.length, warning: `${waiting.length} waiting for you` }
              : {},
            ledger: running ? { count: running } : {},
          }}
        />
        <SectionPanel address={SELF_ADDRESS} value={section}>
          <SegmentedControl
            label={`Parts of ${SELF_ADDRESS.sections.find((one) => one.key === section)!.label}`}
            className="flex-wrap"
            value={part}
            onChange={(next) => go({ section, part: next })}
            options={SELF_PARTS[section].map((one) => ({
              id: one.key as SelfPart,
              label: one.label,
            }))}
          />
          {content[part]()}
          <AskFridayPanel
            page="self-management"
            about="FRIDAY can see her last diagnosis, what she proposes, what waits for you and what ran. Ask what is wrong with her, or tell her what to improve."
            placeholder="What is wrong with you? · Apne aap ko theek karo"
            extra={() =>
              [
                "SELF-MANAGEMENT PAGE (live, from her own stores)",
                currentDiagnosis().slice(0, 2500),
                ...proposals.slice(0, 10).map((p) => `proposal (${p.risk}): ${p.title}`),
                ...waiting.slice(0, 10).map((w) => `waits for a yes: ${w.who}: ${w.title}`),
                ...runs.slice(0, 5).map((r) => `development (${r.state}): ${r.request}`),
                ...problems.slice(0, 12).map((p) => `needs attention: ${p.label}: ${p.detail}`),
              ].join("\n")
            }
          />
        </SectionPanel>
      </div>
    </AppShell>
  );
}
