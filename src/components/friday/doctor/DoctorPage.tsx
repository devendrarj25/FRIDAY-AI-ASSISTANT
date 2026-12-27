/** Setup & Doctor: what needs the owner, every check, Windows permissions, what repairs did, and the install guide. */
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  Activity,
  BookOpen,
  ClipboardCopy,
  Copy,
  Download,
  HardDriveDownload,
  History,
  Loader2,
  MoreHorizontal,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Stethoscope,
  UserRound,
  Wand2,
} from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { ErrorState } from "@/components/friday/PageStates";
import { PermissionsPanel } from "@/components/friday/PermissionsPanel";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { SettleStrip, type SettleItem } from "@/components/friday/capability/SettleStrip";
import { SummaryTiles } from "@/components/friday/capability/SummaryTiles";
import { useNow } from "@/components/friday/tasks/use-desk";
import { EmptyState, LoadingState } from "@/components/friday/ui";
import { usePageAsk } from "@/components/friday/use-page-ask";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  formatDoctorExtra,
  publishDoctorSession,
  registerDoctorAsk,
} from "@/lib/friday/doctor-awareness";
import { doctor, type DoctorCheck } from "@/lib/friday/doctor-engine";
import { DOCTOR_ADDRESS, type DoctorFilter } from "@/lib/friday/doctor-sections";
import { autonomy } from "@/lib/friday/self/autonomy";
import { useAutonomy } from "@/lib/friday/self/use-self";
import { useDoctor } from "@/lib/friday/use-doctor";
import { usePageLink } from "@/lib/friday/use-page-section";
import { CheckDetails } from "./CheckDetails";
import { HudPanel } from "@/components/friday/ui";
import { TurnTestCard } from "@/components/friday/settings/voice/TurnTestCard";
import { ChecksSection } from "./ChecksSection";
import { GuideSection } from "./GuideSection";
import { NeedsSection } from "./NeedsSection";
import type { StepGate } from "./NextStepButton";
import { RepairsSection } from "./RepairsSection";
import { doctorCounts, todoOf } from "./doctor-model";
import { useDoctorActions } from "./use-doctor-actions";

const ICONS = {
  now: UserRound,
  checks: Stethoscope,
  permissions: ShieldAlert,
  repairs: History,
  guide: BookOpen,
};

export function DoctorPage() {
  const state = useDoctor();
  const { halted } = useAutonomy();
  const act = useDoctorActions();
  const navigate = useNavigate();
  const now = useNow();
  const [link, go] = usePageLink(DOCTOR_ADDRESS);
  const section = link.section ?? DOCTOR_ADDRESS.defaultSection;
  const filter: DoctorFilter = link.status ?? "all";
  const [picked, setPicked] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [follow, setFollow] = useState(true);
  const searchRef = useRef<HTMLInputElement>(null);
  const { ask, place, asked } = usePageAsk("doctor", formatDoctorExtra);

  const { checks, desktop, scanError } = state;
  const counts = useMemo(() => doctorCounts(checks), [checks]);
  const todo = useMemo(() => todoOf(checks), [checks]);
  const needs = todo.repairs.length + todo.yours.length;
  const busy = state.scanning || state.repairing.length > 0 || act.work !== null;
  const read = state.lastScanAt !== null;
  const held = halted ? "Stop everything is on: no repair runs" : "";
  const open = checks.find((check) => check.id === link.item);
  const count = (value: number) => (read ? value : null);

  useEffect(() => {
    registerDoctorAsk(ask);
    return () => registerDoctorAsk(null);
  }, [ask]);
  useEffect(() => {
    publishDoctorSession({
      desktop: state.desktop,
      follow,
      filter,
      query,
      selectedIds: picked,
      scanning: state.scanning,
      mode: state.mode,
      lastScanAt: state.lastScanAt,
      lastDeep: state.lastDeep,
      durationMs: state.durationMs,
      checks: state.checks,
      log: state.log,
      repairing: state.repairing,
      rollbacks: state.rollbacks.length,
    });
  }, [state, follow, filter, query, picked]);

  const here = { section, status: link.status };
  const openCheck = (check: DoctorCheck) => go({ ...here, item: check.id });
  const showChecks = (status: DoctorFilter) => {
    // A tile counts every check, so a search that narrows the list goes with the press.
    setQuery("");
    go({ section: "checks", status });
  };
  const gate: StepGate = {
    busy,
    held,
    repairing: state.repairing,
    onRepair: (check) => void act.repair(check),
    onRecheck: () => void act.scan(false),
    onPermissions: () => go({ section: "permissions" }),
  };
  const lastScan = state.lastScanAt
    ? `last ${state.lastDeep ? "deep" : "quick"} scan ${new Date(state.lastScanAt).toLocaleTimeString()} · ${state.durationMs} ms · ${desktop ? "live system" : "preview"}`
    : "no scan yet";

  const settle: SettleItem[] = [
    ...(halted
      ? [
          {
            id: "halted",
            text: "Stop everything is on: no repair runs.",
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
    ...(scanError && checks.length
      ? [
          {
            id: "scan",
            text: "The last scan did not finish; what you see is older.",
            detail: scanError,
            tone: "destructive" as const,
            action: {
              label: "Scan again",
              busy: state.scanning,
              disabled: busy,
              run: () => void act.scan(state.lastDeep),
            },
          },
        ]
      : []),
    ...(section !== "now" && todo.repairs.length
      ? [
          {
            id: "repairs",
            text:
              todo.repairs.length === 1
                ? `FRIDAY can repair ${todo.repairs[0]!.label}.`
                : `FRIDAY can repair ${todo.repairs.length} things safely.`,
            detail: todo.repairs.map((check) => check.label).join("\n"),
            tone: "warning" as const,
            action: {
              label: "Fix safe issues",
              busy: act.work === "fix",
              disabled: busy || Boolean(held),
              run: () => void act.fixAll(),
            },
            why: () => go({ section: "now" }),
          },
        ]
      : []),
    ...(section !== "now" && todo.yours.length
      ? [
          {
            id: "yours",
            text: `${todo.yours.length} ${todo.yours.length === 1 ? "thing needs" : "things need"} you.`,
            detail: todo.yours.map((check) => check.label).join("\n"),
            tone: "warning" as const,
            action: { label: "Show them", run: () => go({ section: "now" }) },
          },
        ]
      : []),
  ];

  const icon = (kind: typeof act.work, still: typeof Activity) => {
    const Icon = act.work === kind ? Loader2 : still;
    return <Icon className={act.work === kind ? "size-4 animate-spin" : "size-4"} />;
  };
  const windowsAsks = checks.find((check) => check.id === "permissions");

  return (
    <AppShell
      title="Setup & Doctor"
      subtitle="What needs you, real diagnosis, guarded repairs and the install guide"
      live={{ at: state.lastScanAt, everyMs: 300_000, verb: "scanned" }}
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            title="Reads this PC again; takes a few seconds"
            onClick={() => act.scan(false)}
            disabled={busy}
          >
            {icon("quick", Stethoscope)} Quick Doctor
          </Button>
          <Button
            size="sm"
            variant="outline"
            title="Also checks versions, Python and the start-up of every service"
            onClick={() => act.scan(true)}
            disabled={busy}
          >
            {icon("deep", Activity)} Deep Doctor
          </Button>
          <Button
            size="sm"
            title={held || "A deep scan, then every safe repair"}
            onClick={() => act.autoDiagnose()}
            disabled={busy || Boolean(held)}
          >
            {icon("auto", Wand2)} Auto Diagnose
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="ghost">
                {act.work === "verify" ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <MoreHorizontal className="size-3.5" />
                )}{" "}
                More
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={busy} onSelect={() => void act.scan(state.lastDeep)}>
                <RefreshCw className="size-3.5" /> Refresh the last{" "}
                {state.lastDeep ? "deep" : "quick"} scan
              </DropdownMenuItem>
              <DropdownMenuItem disabled={busy || !desktop} onSelect={() => void act.verify()}>
                <ShieldCheck className="size-3.5" /> Verify all packs
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!read}
                onSelect={() => void act.copy(doctor.report(), "The diagnostic report")}
              >
                <ClipboardCopy className="size-3.5" /> Copy report
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!read} onSelect={() => void act.exportReport()}>
                <Download className="size-3.5" /> Export report
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => void act.copy(formatDoctorExtra(), "The live doctor session")}
              >
                <Copy className="size-3.5" /> Copy the live session
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void navigate({ to: "/install-manager" })}>
                <HardDriveDownload className="size-3.5" /> Install Manager
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      }
    >
      <div className="mb-3">
        <SummaryTiles
          label="Doctor at a glance"
          tiles={[
            {
              key: "needs",
              label: "Needs you",
              value: count(needs),
              state: todo.repairs.length
                ? `${todo.repairs.length} by FRIDAY`
                : needs
                  ? "yours to settle"
                  : "all settled",
              tone: needs ? "warning" : "accent",
              on: section === "now",
              does: "Show what needs you",
              onPress: () => go({ section: "now" }),
            },
            {
              key: "problems",
              label: "Problems",
              value: count(counts.fail),
              state: counts.fail ? "fix before use" : "none",
              tone: counts.fail ? "destructive" : "muted",
              on: section === "checks" && filter === "problems",
              does: "Show the problems",
              onPress: () => showChecks("problems"),
            },
            {
              key: "warnings",
              label: "Warnings",
              value: count(counts.warn),
              state: counts.warn ? "non-blocking" : "none",
              tone: counts.warn ? "warning" : "muted",
              on: section === "checks" && filter === "warnings",
              does: "Show the warnings",
              onPress: () => showChecks("warnings"),
            },
            {
              key: "fixable",
              label: "Safe repairs",
              value: count(counts.fixable),
              state: counts.fixable ? "one press" : "none waiting",
              tone: "primary",
              on: section === "checks" && filter === "fixable",
              does: "Show what FRIDAY can repair",
              onPress: () => showChecks("fixable"),
            },
            {
              key: "healthy",
              label: "Healthy",
              value: count(counts.ok),
              state: `of ${checks.length} checks`,
              tone: "accent",
              on: section === "checks" && filter === "healthy",
              does: "Show the healthy checks",
              onPress: () => showChecks("healthy"),
            },
            {
              key: "optional",
              label: "Optional",
              value: count(counts.optional),
              state: counts.optional ? "not installed" : "all installed",
              tone: "muted",
              on: section === "checks" && filter === "optional",
              does: "Show the optional parts that are not installed",
              onPress: () => showChecks("optional"),
            },
          ]}
        />
      </div>
      {settle.length ? (
        <div className="mb-3">
          <SettleStrip items={settle} />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <SectionPageTabs
          address={DOCTOR_ADDRESS}
          icons={ICONS}
          value={section}
          onChange={(next) => go({ section: next })}
          badges={{
            ...(read ? { now: { count: needs }, checks: { count: checks.length } } : {}),
            ...(windowsAsks?.status === "Warning"
              ? { permissions: { warning: windowsAsks.detail } }
              : {}),
            ...(state.rollbacks.length ? { repairs: { count: state.rollbacks.length } } : {}),
          }}
          label="Sections of Setup & Doctor"
        />
        <p className="text-meta-sm text-muted-foreground" role="status">
          {state.scanning ? "Scanning your system…" : lastScan}
        </p>
      </div>
      <SectionPanel address={DOCTOR_ADDRESS} value={section} className="mt-3 space-y-4">
        {section === "now" || section === "checks" ? (
          <>
            {!desktop ? (
              <EmptyState
                title="The doctor works in the desktop app"
                hint="A browser cannot look at your PC. Open FRIDAY on your PC and run the doctor there."
              />
            ) : scanError && !read ? (
              <ErrorState
                title="The scan did not finish"
                error={scanError}
                onRetry={() => void act.scan(false)}
              />
            ) : !read ? (
              <LoadingState label="Scanning your system…" rows={6} />
            ) : section === "now" ? (
              <NeedsSection
                todo={todo}
                gate={gate}
                onFixAll={() => void act.fixAll()}
                onOpen={openCheck}
                onOptional={() => showChecks("optional")}
              />
            ) : (
              <ChecksSection
                checks={checks}
                filter={filter}
                onFilter={(status) => go({ section: "checks", status })}
                query={query}
                onQuery={setQuery}
                searchRef={searchRef}
                picked={picked}
                onPicked={setPicked}
                gate={gate}
                fixing={act.work === "fix"}
                onFixPicked={() => void act.fixSelected(picked).then(() => setPicked([]))}
                onFixAll={() => void act.fixAll()}
                onCopyReport={() => void act.copy(doctor.report(), "The diagnostic report")}
                onExport={() => void act.exportReport()}
                onOpen={openCheck}
              />
            )}
            {section === "checks" ? (
              <HudPanel title="Voice test" hint="hearing, thinking and speaking, with their times">
                <TurnTestCard />
              </HudPanel>
            ) : null}
          </>
        ) : null}
        {section === "permissions" ? <PermissionsPanel /> : null}
        {section === "repairs" ? (
          <RepairsSection
            log={state.log}
            rollbacks={state.rollbacks}
            checks={checks}
            now={now}
            busy={busy}
            follow={follow}
            onFollow={setFollow}
            onClear={() => {
              doctor.clearLog();
              toast.success("The repair log is empty. Checks and rollback points stay.");
            }}
            onCopy={(text, what) => void act.copy(text, what)}
            onRollback={(point, label) => void act.rollback(point, label)}
          />
        ) : null}
        {section === "guide" ? <GuideSection checks={checks} live={desktop && read} /> : null}
        <div ref={place}>
          <AskFridayPanel
            key={asked}
            open={asked > 0}
            page="doctor"
            about="FRIDAY can see this live scan: the checks, their causes, the safe repairs, your steps and the repair log. Say quick doctor, deep doctor, auto diagnose, or what did the doctor find; those run the same engine."
            placeholder="Quick doctor · deep doctor · auto diagnose"
            extra={formatDoctorExtra}
            shape={(text) =>
              /doctor|setup|scan|repair|diagnos/i.test(text) ? text : `${text} in the doctor`
            }
          />
        </div>
      </SectionPanel>
      {open ? (
        <CheckDetails
          check={open}
          log={state.log}
          gate={gate}
          onCopy={(text, what) => void act.copy(text, what)}
          onAsk={(check) => {
            go(here);
            ask(`explain ${check.label} on setup and doctor`);
          }}
          onClose={() => go(here)}
        />
      ) : null}
    </AppShell>
  );
}
