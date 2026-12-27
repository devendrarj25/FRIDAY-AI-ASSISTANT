/** FRIDAY Status: is every part of her up, what needs a look, and where to go for it. */
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Cable, Gauge, Loader2, MonitorCog, Network, RefreshCw, Terminal } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { ConnectivityPanel } from "@/components/friday/ConnectivityPanel";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { SettleStrip, type SettleItem } from "@/components/friday/capability/SettleStrip";
import { SummaryTiles } from "@/components/friday/capability/SummaryTiles";
import { HudPanel } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { useCapabilityCards } from "@/lib/friday/capability-trees";
import { staggerEffects } from "@/lib/friday/defer-effect";
import { doctor, isProblemCheck, isWarning } from "@/lib/friday/doctor-engine";
import { DOCTOR_ADDRESS } from "@/lib/friday/doctor-sections";
import { refreshEnvironment } from "@/lib/friday/environment";
import { routeTarget } from "@/lib/friday/notifications";
import { healthView } from "@/lib/friday/pc-status";
import { statsFor } from "@/lib/friday/self/mastery";
import { useLedger, useMemory } from "@/lib/friday/self/use-self";
import { useStartup } from "@/lib/friday/startup";
import { brainCoreStatus, modelsPresence, presenceLabel } from "@/lib/friday/status-presentation";
import { STATUS_ADDRESS, type StatusSection } from "@/lib/friday/status-sections";
import { systemMap } from "@/lib/friday/system-map";
import { useDoctor } from "@/lib/friday/use-doctor";
import { useKernelLive, useKernelStatus } from "@/lib/friday/use-kernel-status";
import { useModels } from "@/lib/friday/use-models";
import { usePageSection } from "@/lib/friday/use-page-section";
import { usePcStatus } from "@/lib/friday/use-pc-status";
import { useServiceHealth } from "@/lib/friday/use-service-health";
import { useSystemMap } from "@/lib/friday/use-system-map";
import { wiringPanel } from "@/lib/friday/wiring-panel";
import { OverviewSection, type KindCount } from "./OverviewSection";
import { PartsList } from "./PartsList";
import { RuntimesSection } from "./RuntimesSection";
import { isPartProblem } from "./parts-model";
import { isCoreService } from "./service-view";
import { statusRows } from "./status-rows";
import { usePartsAddress } from "./use-parts-address";

const ICONS = { overview: Gauge, subsystems: Network, runtimes: Terminal, wiring: Cable };

const KINDS = [
  ["agents", "Agents"],
  ["skills", "Skills"],
  ["plugins", "Plugins"],
  ["modules", "Modules"],
  ["workflows", "Workflows"],
] as const;

const PC = {
  ok: { value: "Healthy", tone: "accent" },
  tight: { value: "Tight", tone: "warning" },
  critical: { value: "Critical", tone: "destructive" },
} as const;

export function StatusPage() {
  const navigate = useNavigate();
  const [section, setSection] = usePageSection<StatusSection>(STATUS_ADDRESS);
  const [parts, goParts] = usePartsAddress(STATUS_ADDRESS, { section: "subsystems" });
  const caps = useCapabilityCards();
  const models = useModels();
  const { tasks } = useLedger();
  const mem = useMemory();
  const startup = useStartup();
  const services = useServiceHealth();
  const kernel = useKernelStatus();
  const kernelLive = useKernelLive();
  const pc = usePcStatus();
  const map = useSystemMap();
  const { checks, scanning } = useDoctor();
  const [refreshing, setRefreshing] = useState(false);
  const refreshCaps = caps.refresh;

  // Opening the board is an explicit "show me now": every owner re-reads its
  // source once. The live samplers keep it current from there.
  // They run one after another, 150 ms apart, after the first paint: four IPC-heavy reads and four re-renders of a
  // large page in one frame was a 0.7 to 1.2 s stall on a two-core PC.
  useEffect(
    () =>
      staggerEffects([
        { run: () => refreshCaps() },
        { run: () => refreshEnvironment() },
        { run: () => systemMap.refresh() },
        { run: () => doctor.scan({ deep: false }) },
      ]),
    [refreshCaps],
  );

  const refresh = async () => {
    setRefreshing(true);
    try {
      const [listed] = await Promise.all([
        refreshCaps(),
        refreshEnvironment(),
        doctor.scan({ deep: false }),
      ]);
      const next = systemMap.refresh();
      const wrong = next.entries.filter(isPartProblem).length;
      if (listed.ok)
        toast.success(
          `${next.entries.length} parts read again, ${wrong ? `${wrong} need${wrong === 1 ? "s" : ""} attention` : "all healthy"}.`,
        );
      else toast.error(listed.error ?? "The list of capabilities could not be read.");
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setRefreshing(false);
    }
  };

  const enabled = (tree: string) => caps.counts[tree]?.enabled ?? 0;
  const installedModels = useMemo(
    () => Object.values(models.installed).filter(Boolean).length,
    [models.installed],
  );
  const running = tasks.filter((task) => task.status === "running").length;
  const failed = tasks.filter((task) => ["failed", "timeout"].includes(task.status)).length;
  const brain = brainCoreStatus(kernel.connected, running);
  const kinds: KindCount[] = [
    { key: "brains", label: "Brains", count: 1, state: brain.status, to: "/brain" },
    {
      key: "models",
      label: "Models",
      count: installedModels,
      state: modelsPresence(installedModels).state,
      to: "/models",
    },
    ...KINDS.map(([key, label]) => ({
      key,
      label,
      count: enabled(key),
      // Some are there but switched off: that is not "none installed".
      state: !enabled(key) && caps.counts[key]?.total ? "all off" : presenceLabel(enabled(key)),
      to: `/${key}`,
    })),
  ];
  const faults = checks.filter(isProblemCheck);
  const rows = statusRows({
    connected: kernel.connected,
    running,
    failed,
    faults: faults.length,
    memories: mem.items.length,
    installedModels,
    modelsAt: models.lastScanAt,
    kernelAt: kernelLive.at,
    caps,
    startup: startup.supported ? startup.state : null,
  });
  const skillStats = caps.items
    .filter((item) => item.tree === "skills")
    .map((item) => statsFor(tasks, item.id, item.name));

  const problems = map.entries.filter(isPartProblem);
  const used = map.entries.filter((entry) => entry.status !== "idle");
  const working = used.filter((entry) => entry.status === "ready" || entry.status === "running");
  const notes = checks.filter((check) => isWarning(check.status));
  const health = healthView(pc.view.phase === "ready" ? pc.view.facts : null);
  const pcTile = health.level === "unknown" ? null : PC[health.level];
  const core = (services.health?.services ?? []).filter(isCoreService);
  const engines = (services.health?.services ?? []).filter((one) => !isCoreService(one));
  const coreUp = core.filter((one) => one.state === "online").length;
  const enginesUp = engines.filter((one) => one.state === "online").length;
  const down = core.filter((one) => one.state !== "online");
  const openDoctor = () => void navigate(DOCTOR_ADDRESS.link({ section: "now" }) as never);

  const settle: SettleItem[] = [
    ...(startup.supported && kernelLive.at && !kernel.connected
      ? [
          {
            id: "kernel",
            text: "The FRIDAY kernel is not connected.",
            ...(kernelLive.error ? { detail: kernelLive.error } : {}),
            tone: "destructive" as const,
            action: { label: "Open Doctor", run: openDoctor },
          },
        ]
      : []),
    ...down
      .filter((one) => one.id !== "kernel")
      .map((one) => ({
        id: `service:${one.id}`,
        text: `${one.name}: ${one.detail}`,
        tone: "destructive" as const,
        action: { label: "Open Doctor", run: openDoctor },
      })),
    ...(startup.state?.blockers ?? []).map((line) => ({
      id: `start:${line}`,
      text: `The start was not complete: ${line}`,
      tone: "destructive" as const,
      action: { label: "Open Doctor", run: openDoctor },
    })),
    ...(faults.length
      ? [
          {
            id: "faults",
            text:
              faults.length === 1
                ? `${faults[0]!.label}: ${faults[0]!.status.toLowerCase()}`
                : `${faults.length} checks of this PC failed.`,
            detail: faults.map((check) => `${check.label}: ${check.detail}`).join("\n"),
            tone: "destructive" as const,
            action: { label: "Open Doctor", run: openDoctor },
            why: () => setSection("runtimes"),
          },
        ]
      : []),
    ...(failed
      ? [
          {
            id: "tasks",
            text: `${failed} ${failed === 1 ? "task" : "tasks"} failed.`,
            tone: "warning" as const,
            action: {
              label: "Show them",
              run: () => void navigate(routeTarget("/tasks?section=activity") as never),
            },
          },
        ]
      : []),
  ];

  return (
    <AppShell
      title="FRIDAY Status"
      subtitle="Subsystem board · every FRIDAY capability reporting in"
      live={{
        at: kernelLive.at,
        everyMs: kernelLive.everyMs,
        error: kernel.connected ? null : kernelLive.error,
        offline: !kernel.connected,
      }}
      actions={
        <>
          <Button size="sm" variant="outline" onClick={() => wiringPanel.open()}>
            <Cable className="size-4" /> System wiring
          </Button>
          <Button size="sm" variant="outline" onClick={() => navigate({ to: "/system" })}>
            <MonitorCog className="size-4" /> Open Hardware →
          </Button>
          <Button size="sm" variant="outline" disabled={refreshing} onClick={() => refresh()}>
            {refreshing ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <RefreshCw className="size-4" />
            )}
            Refresh
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <SummaryTiles
          label="Status at a glance"
          tiles={[
            {
              key: "kernel",
              label: "Kernel",
              value: kernel.connected ? "On" : kernelLive.at || !startup.supported ? "Off" : null,
              state: kernel.connected
                ? kernel.version
                : startup.supported
                  ? "not connected"
                  : "desktop app only",
              tone: kernel.connected ? "accent" : startup.supported ? "destructive" : "muted",
              // On, it has nothing to open: then it is a fact, not a button.
              ...(startup.supported && !kernel.connected
                ? { does: "Open Setup & Doctor", onPress: openDoctor }
                : {}),
            },
            {
              key: "services",
              label: "Services",
              value: services.health ? `${coreUp}/${core.length}` : services.supported ? null : "—",
              state: !services.supported
                ? "desktop app only"
                : enginesUp
                  ? `${enginesUp} local ${enginesUp === 1 ? "engine" : "engines"} on`
                  : "no local engine on",
              tone: !services.health ? "muted" : down.length ? "destructive" : "accent",
              on: section === "overview",
              does: "Show the live services",
              onPress: () => setSection("overview"),
            },
            {
              key: "parts",
              label: "Parts working",
              value: map.entries.length ? `${working.length}/${used.length}` : null,
              state: `${map.entries.length - used.length} not set up`,
              tone: "primary",
              on: section === "subsystems" && parts.status !== "problems",
              does: "Show the parts in use",
              onPress: () => goParts({}),
            },
            {
              key: "problems",
              label: "Needs attention",
              value: map.entries.length ? problems.length : null,
              state: problems.length ? (problems.length === 1 ? "part" : "parts") : "nothing",
              tone: problems.length ? "warning" : "accent",
              on: section === "subsystems" && parts.status === "problems",
              does: "Show the parts that need attention",
              onPress: () => goParts({ status: "problems" }),
            },
            {
              key: "runtimes",
              label: "Runtimes",
              value: checks.length
                ? `${checks.filter((check) => check.status === "Ready").length}/${checks.length}`
                : startup.supported
                  ? null
                  : "—",
              state: scanning
                ? "looking…"
                : startup.supported
                  ? `ready${notes.length ? ` · ${notes.length} notes` : ""}`
                  : "desktop app only",
              tone: faults.length ? "warning" : checks.length ? "accent" : "muted",
              on: section === "runtimes",
              does: "Show the runtimes",
              onPress: () => setSection("runtimes"),
            },
            {
              key: "pc",
              label: "This PC",
              value: pcTile?.value ?? (pc.view.phase === "loading" ? null : "—"),
              state: health.reasons[0] ?? (pcTile ? "open Hardware" : health.title.toLowerCase()),
              tone: pcTile?.tone ?? "muted",
              does: "Open Hardware",
              onPress: () => void navigate({ to: "/system" }),
            },
          ]}
        />
        <SettleStrip items={settle} />
        <SectionPageTabs
          address={STATUS_ADDRESS}
          icons={ICONS}
          value={section}
          onChange={setSection}
          label="Sections of FRIDAY Status"
          badges={{
            subsystems: {
              count: used.length,
              ...(problems.length ? { warning: `${problems.length} need attention` } : {}),
            },
            runtimes: {
              count: checks.length,
              ...(faults.length ? { warning: `${faults.length} failed` } : {}),
            },
          }}
        />
        <SectionPanel address={STATUS_ADDRESS} value={section}>
          {section === "overview" ? (
            <OverviewSection
              kinds={kinds}
              rows={rows}
              tasks={tasks}
              services={services}
              skills={{
                total: skillStats.length,
                learning: skillStats.filter((s) => s.executions > 0 && s.mastery < 55).length,
                ready: skillStats.filter((s) => s.mastery >= 55).length,
                mastery: skillStats.length
                  ? Math.round(
                      skillStats.reduce((sum, s) => sum + s.mastery, 0) / skillStats.length,
                    )
                  : 0,
              }}
            />
          ) : section === "subsystems" ? (
            <PartsList title="FRIDAY Subsystems" at={parts} go={goParts} />
          ) : section === "runtimes" ? (
            <RuntimesSection />
          ) : (
            <>
              <ConnectivityPanel />
              <HudPanel
                title="System wiring"
                icon={Cable}
                actions={
                  <Button size="sm" variant="outline" onClick={() => wiringPanel.open()}>
                    Open the wiring chart
                  </Button>
                }
              >
                <p className="text-xs text-muted-foreground">
                  The chart draws every box of FRIDAY from your request to the answer, what each one
                  is bound to now, and the switches that may be turned there.
                </p>
              </HudPanel>
            </>
          )}
          <AskFridayPanel
            page="status"
            about="FRIDAY can see which of her parts are up, what needs attention and what failed last. Ask why something is off, or what to do first."
            placeholder="What needs attention? · Kya band hai?"
            extra={() =>
              [
                "FRIDAY STATUS PAGE (live, from her own registry)",
                `kernel: ${brain.status}, ${brain.details}`,
                `parts in use: ${used.length}, working: ${working.length}`,
                ...problems.slice(0, 20).map((p) => `needs attention: ${p.label}: ${p.detail}`),
                ...faults.slice(0, 10).map((c) => `PC check failed: ${c.label}: ${c.detail}`),
                ...down.map((s) => `service off: ${s.name}: ${s.detail}`),
              ].join("\n")
            }
            shape={(text) =>
              /friday|status|system|kernel|service/i.test(text)
                ? text
                : `${text} (about FRIDAY's own status)`
            }
          />
        </SectionPanel>
      </div>
    </AppShell>
  );
}
