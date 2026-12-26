/**
 * Services the app shell starts once the boot screen is gone.
 *
 * They are not needed to draw the first screen, so the shell loads this module after boot (AppShell.tsx,
 * `whenBootDone`): the engines they read (brain, voice, doctor, library, projects) are then fetched while the owner
 * already sees the interface. Each part is a service, not decoration: it keeps running while the window is minimised.
 */
import { capabilityRegistry, resourceRunnable } from "@/lib/friday/brain/capability-registry";
import { modelRegistry } from "@/lib/friday/brain/model-registry";
import { modelRegistry as usageRegistry } from "@/lib/friday/model-registry";
import { assistantMode } from "@/lib/friday/assistant-mode";
import { doctor, isProblem, isWarning } from "@/lib/friday/doctor-engine";
import { knownConnectors } from "@/lib/friday/connectors";
import { buildCompanionLive } from "@/lib/friday/companion-live";
import { brain } from "@/lib/friday/brain-engine";
import { observeBrain } from "@/lib/friday/brain/observe";
import { memory } from "@/lib/friday/self/memory-engine";
import { backgroundTasks } from "@/lib/friday/self/background-tasks";
import { prefOn } from "@/lib/friday/settings-runtime";
import { taskGraph } from "@/lib/friday/self/task-graph";
import { library } from "@/lib/friday/library-engine";
import { projectWorkspaces } from "@/lib/friday/project-workspace-engine";
import { formatOwnerDeskLine, hydrateOwnerDesk } from "@/lib/friday/owner-desk-hydrate";
import { publishBrowserSession } from "@/lib/friday/browser-awareness";
import { liveBrowserAvailable, loadSettings, loadTabs } from "@/lib/friday/live-browser";
import { companionFeatures } from "@/lib/friday/navigation";
import { desktopApi, type CompanionRemoteState } from "@/lib/friday/desktop";
import { livePoller } from "@/lib/friday/live-poll";

type Stop = () => void;

function reportBusy(): Stop {
  const api = desktopApi() as { reportBusy?: (busy: boolean) => void } | null;
  const send = () => api?.reportBusy?.(taskGraph.busy());
  send();
  const unsub = taskGraph.subscribe(send);
  return () => {
    unsub();
  };
}

function clearWorkingOnQuit(): Stop {
  const onBye = () => {
    if (prefOn("clearWorkingOnQuit", false)) memory.clearTier("working");
  };
  window.addEventListener("beforeunload", onBye);
  return () => window.removeEventListener("beforeunload", onBye);
}

function hydrateDeskAndBrowser(): Stop {
  void hydrateOwnerDesk();
  void (async () => {
    const [saved, settings] = await Promise.all([loadTabs(), loadSettings()]);
    publishBrowserSession({
      desktop: liveBrowserAvailable(),
      mounted: false,
      tabs: (saved.tabs ?? []).map((tab) => ({
        id: tab.id,
        url: tab.url,
        title: tab.title || tab.url,
      })),
      activeId: saved.activeId,
      engine: settings.searchEngine,
      proxyMode: settings.proxyMode,
    });
  })();
  return () => undefined;
}

/**
 * What the companion payload reads of the voice. A caption, an interim transcript or a level tick changes the
 * voice store many times a second without changing any of these, so such a notification builds nothing.
 */
function companionVoiceKey(voice: ReturnType<typeof assistantMode.getSnapshot>): string {
  return `${voice.voiceState}|${voice.listening}|${Boolean(voice.error)}|${voice.mode}`;
}

// Single source of truth for the phone: the sections here AND the one
// capability registry the brain routes with (models, tools, skills, agents,
// modules, plugins, workflows) are published to the companion. A capability
// added anywhere shows up on the phone with no companion-specific wiring.
// Coarse live facts (voice state, doctor totals, connectors, cloud health)
// ride in the same file so a desktop change reaches an already-open phone
// without a refresh or restart.
function publishCompanion(): Stop {
  // The registry notifies on every live health tick, and most ticks carry an
  // identical list. Publishing each one rewrote the companion file and made
  // the "config reloaded" toast reappear, so an unchanged snapshot is simply
  // not published.
  let lastPublished = "";
  // The capability list is mapped once per registry snapshot; a snapshot is replaced only when the registry changed.
  let mappedSnapshot: ReturnType<typeof capabilityRegistry.getSnapshot> | null = null;
  let mappedCapabilities: Array<Record<string, unknown>> = [];
  let remoteCache: CompanionRemoteState | null = null;
  const publish = () => {
    const snapshot = capabilityRegistry.getSnapshot();
    if (snapshot !== mappedSnapshot) {
      mappedSnapshot = snapshot;
      mappedCapabilities = snapshot.resources.map((r) => ({
        id: r.id,
        type: r.type,
        name: r.name,
        ref: r.ref,
        available: r.available,
        health: r.health,
        detail: r.detail,
        runnable: resourceRunnable(r),
      }));
    }
    const doc = doctor.getSnapshot();
    const voice = assistantMode.getSnapshot();
    const cloud = (() => {
      try {
        return [
          ...new Set(
            modelRegistry
              .list()
              .filter((model) => model.kind === "cloud" && model.available)
              .map((model) => model.provider),
          ),
        ];
      } catch {
        return [] as string[];
      }
    })();
    const usage = (() => {
      try {
        return usageRegistry.getSnapshot();
      } catch {
        return {
          routeMode: "auto",
          qualityTarget: "balanced",
          policy: "free-preferred",
          selected: [] as string[],
          models: [] as Array<{ id: string; coolingDown: boolean }>,
        };
      }
    })();
    const observed = observeBrain();
    const brainSnap = brain.getSnapshot();
    const activeRun = brainSnap.runs.find((run) => run.id === brainSnap.activeRunId);
    const runningStage = activeRun?.stages.find((stage) => stage.state === "running");
    const inFlight = Boolean(activeRun);
    const payload = {
      features: companionFeatures(),
      capabilities: mappedCapabilities,
      live: buildCompanionLive({
        voice: voice.voiceState,
        listening: voice.listening,
        error: Boolean(voice.error),
        mode: voice.mode,
        doctorProblems: doc.checks.filter((c) => isProblem(c.status)).length,
        doctorWarnings: doc.checks.filter((c) => isWarning(c.status)).length,
        doctorScanning: doc.scanning,
        connectors: knownConnectors().map((c) => ({
          id: c.id,
          name: c.name,
          connected: c.connected,
        })),
        cloud,
        routeMode: usage.routeMode,
        qualityTarget: usage.qualityTarget,
        policy: usage.policy,
        selected: usage.selected,
        coolingModelIds: usage.models.filter((model) => model.coolingDown).map((model) => model.id),
        workGoal: inFlight ? observed.goal : null,
        workStep: inFlight ? runningStage?.label || observed.intent?.label || null : null,
        workStatus: inFlight ? activeRun?.state || null : null,
        workTool: inFlight ? observed.tool : null,
        remote: remoteCache,
        ...(formatOwnerDeskLine() ? { desk: formatOwnerDeskLine() } : {}),
      }),
    };
    const signature = JSON.stringify(payload);
    if (signature === lastPublished) return;
    lastPublished = signature;
    void desktopApi()?.publishCompanionFeatures?.(payload);
  };
  const refreshRemote = () => {
    const api = desktopApi();
    if (!api?.companionRemote) {
      remoteCache = null;
      publish();
      return;
    }
    void api
      .companionRemote()
      .then((state) => {
        remoteCache = state ?? null;
        publish();
      })
      .catch(() => {
        remoteCache = null;
        publish();
      });
  };
  // Seven stores notify this on their own schedules (a streaming run, a health tick, a voice level). Building and
  // comparing the whole snapshot for each notification was a steady cost; a burst is published once.
  let publishTimer: ReturnType<typeof setTimeout> | null = null;
  const schedulePublish = () => {
    publishTimer ??= setTimeout(() => {
      publishTimer = null;
      publish();
    }, 250);
  };
  publish();
  refreshRemote();
  const offRemote = livePoller().subscribe(
    "shell.companion-remote",
    refreshRemote,
    15000,
    undefined,
    false,
  );
  const offCap = capabilityRegistry.subscribe(schedulePublish);
  const offDoc = doctor.subscribe(schedulePublish);
  let voiceKey = companionVoiceKey(assistantMode.getSnapshot());
  const offVoice = assistantMode.subscribe(() => {
    const next = companionVoiceKey(assistantMode.getSnapshot());
    if (next === voiceKey) return;
    voiceKey = next;
    schedulePublish();
  });
  const offUsage = usageRegistry.subscribe(schedulePublish);
  const offBrain = brain.subscribe(schedulePublish);
  const offLibrary = library.subscribe(schedulePublish);
  const offProjects = projectWorkspaces.subscribe(schedulePublish);
  return () => {
    if (publishTimer) clearTimeout(publishTimer);
    offRemote();
    offCap();
    offDoc();
    offVoice();
    offUsage();
    offBrain();
    offLibrary();
    offProjects();
  };
}

/** Starts every shell service; the returned function stops them all. */
export function startShellServices(): Stop {
  // Reminders, workflow and agent times and her upkeep share one timer that starts with the app, on whatever page opens
  // first. It is not stopped with the shell: a second shell must never leave the owner without his reminders.
  backgroundTasks.begin();
  const stops = [
    reportBusy(),
    // The start-up update check belongs to the main process alone (scheduleGithubChecks, electron/main.cjs): it honours
    // "Check for updates on startup" (autoCheck), notifies and stages the download. A second check from here used to
    // stamp lastCheck first and throw its answer away, so the main one was skipped and nothing was announced.
    clearWorkingOnQuit(),
    hydrateDeskAndBrowser(),
    publishCompanion(),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
