import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useDeferredValue, useMemo, useState } from "react";
import {
  Boxes,
  Cpu,
  Download,
  ExternalLink,
  FileArchive,
  FlaskConical,
  FolderUp,
  GitBranch,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Wrench,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/friday/AppShell";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  DataTable,
  EmptyState,
  FilterTabs,
  HudPanel,
  LoadingState,
  StatTile,
  StatusPill,
  toneForStatus,
} from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { CapabilityBadge, ResetBuiltinButton } from "@/components/friday/CapabilityBadge";
import { CapabilityMarket } from "@/components/friday/CapabilityMarket";
import { CapabilityImport } from "@/components/friday/CapabilityImport";
import { ConfirmDialog, type Confirm } from "@/components/friday/install/ConfirmDialog";
import { ToolBulkBar } from "@/components/friday/tools/ToolBulkBar";
import { ToolDetails } from "@/components/friday/tools/ToolDetails";
import { CustomToolDialog } from "@/components/friday/tools/CustomToolDialog";
import {
  STATE_LABEL,
  STATE_TONE,
  TIER_TONE,
  actionChange,
  confirmBeforeOn,
  countTools,
  matchesQuery,
  matchesRisk,
  matchesStatus,
  parseArgs,
  planBulk,
  planRestore,
  sampleArgs,
  testInput as testPayload,
  toolkitView,
  type BulkKind,
  type EnableChange,
  type GatedAction,
  type Tier,
  type ToolActionView,
  type ToolkitView,
} from "@/components/friday/tools/tool-model";
import { setCapabilitiesEnabled, useCapabilities } from "@/lib/friday/capability-trees";
import { governance } from "@/lib/friday/self/governance";
import { useInstaller } from "@/lib/friday/use-installer";
import { installer, type JobAction, type JobPhase } from "@/lib/friday/installer-engine";
import {
  describeVerification,
  installToolFolder,
  installToolGit,
  installToolZip,
  uninstallPack,
  verifyCapability,
  type CapabilityVerification,
} from "@/lib/friday/marketplace";
import { forgeTool, invokeToolPack } from "@/lib/friday/brain/tool-forge";

export const Route = createFileRoute("/tools")({
  head: () => ({
    meta: [
      { title: "Tools & Runtimes — FRIDAY" },
      {
        name: "description",
        content:
          "Manage the tools FRIDAY may use and install developer runtimes like Python, Node, Git, CUDA, llama.cpp and Ollama from official sources.",
      },
      { property: "og:title", content: "Tools & Runtimes — FRIDAY" },
      {
        property: "og:description",
        content: "Tool permissions and self-installing developer runtimes.",
      },
    ],
  }),
  component: ToolsPage,
});

const DESKTOP_ONLY = "This change needs the FRIDAY desktop app.";
/** Lines a confirmation lists one by one before it sums up the rest. */
const CONFIRM_LIST = 10;
const TIER_LABEL: Record<Tier, string> = { safe: "Safe", write: "Write", exec: "Exec" };
const FINISHED: JobPhase[] = ["Done", "Failed", "Manual", "Cancelled", "Needs OK"];

function gatedLines(list: GatedAction[]): string[] {
  const lines = list
    .slice(0, CONFIRM_LIST)
    .map((g) => `${g.toolkit} · ${g.action} (${g.risk}) — ${g.prompt || "asks before each call"}`);
  if (list.length > CONFIRM_LIST) lines.push(`…and ${list.length - CONFIRM_LIST} more.`);
  return lines;
}

const skippedLine = (skipped: GatedAction[]) =>
  `${skipped.length} action${skipped.length === 1 ? "" : "s"} stay off because ${skipped.length === 1 ? "it is" : "they are"} off by default (exec, sensitive, or added by you). Turn each on from its Details.`;

type RuntimeRow = {
  name: string;
  installed: string | null;
  latest: string;
  source: string;
  size: string;
  kind: string;
};

function ToolsPage() {
  const navigate = useNavigate();
  const { supported, loading, error, items, refresh } = useCapabilities("tools");
  const state = useInstaller();
  const [tab, setTab] = useState("all");
  const [source, setSource] = useState("all");
  const [category, setCategory] = useState("all");
  const [riskTab, setRiskTab] = useState("all");
  const [query, setQuery] = useState("");
  // Filtering a long list follows typing at low priority, so the field never lags.
  const deferredQuery = useDeferredValue(query);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState<BulkKind | "restore" | null>(null);
  const [pending, setPending] = useState<Confirm | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [importBusy, setImportBusy] = useState<"zip" | "folder" | "git" | "forge" | "test" | null>(
    null,
  );
  const [gitUrl, setGitUrl] = useState("");
  const [forgeGoal, setForgeGoal] = useState("");
  const [forgeCategory, setForgeCategory] = useState("custom");
  const [forgeRisk, setForgeRisk] = useState<Tier>("safe");
  const [testAction, setTestAction] = useState("");
  const [testText, setTestText] = useState("");
  const [forgeLog, setForgeLog] = useState("");
  const [runsVersion, setRunsVersion] = useState(0);

  const toolkits = useMemo<ToolkitView[]>(
    () => (supported ? items.map(toolkitView) : []),
    [supported, items],
  );
  const counts = useMemo(() => countTools(toolkits), [toolkits]);
  const categories = useMemo(
    () => [...new Set(toolkits.map((t) => t.category).filter(Boolean))].sort(),
    [toolkits],
  );

  const rows = toolkits.filter(
    (t) =>
      matchesStatus(t, tab) &&
      (category === "all" || t.category === category) &&
      (source === "all" ||
        (source === "builtin" ? t.origin === "app" : t.origin === "workspace")) &&
      matchesRisk(t, riskTab) &&
      matchesQuery(t, deferredQuery),
  );
  const filtered =
    tab !== "all" || source !== "all" || category !== "all" || riskTab !== "all" || Boolean(query);
  const clearFilters = () => {
    setTab("all");
    setSource("all");
    setCategory("all");
    setRiskTab("all");
    setQuery("");
  };

  const openRow = openId ? (toolkits.find((t) => t.id === openId) ?? null) : null;
  const testRow = openRow;
  const testActionView =
    testRow?.actions.find((a) => a.name === testAction) ?? testRow?.actions[0] ?? undefined;

  /** Open a toolkit's details and point the test box at one of its actions. */
  const openTool = (t: ToolkitView, action?: ToolActionView) => {
    const pick = action ?? t.actions.find((a) => a.enabled) ?? t.actions[0];
    setOpenId(t.id);
    setTestAction(pick?.name ?? "");
    setTestText(sampleArgs(pick));
  };

  const onTestShortcut = (t: ToolkitView, action?: ToolActionView) => {
    openTool(t, action);
    // After the details render (a task, not a frame loop of its own).
    window.setTimeout(() => document.getElementById("tool-test-input")?.focus(), 0);
  };

  const selectedRows = toolkits.filter((t) => selected.has(t.id));
  const allShownSelected = rows.length > 0 && rows.every((t) => selected.has(t.id));
  const selectShown = (checked: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      for (const t of rows) {
        if (checked) next.add(t.id);
        else next.delete(t.id);
      }
      return next;
    });
  const selectOne = (id: string, checked: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });

  /** One batch write; the main process broadcasts the change once and the list re-reads itself. */
  const apply = async (changes: EnableChange[], done: string): Promise<boolean> => {
    if (!supported) {
      toast.error(DESKTOP_ONLY);
      return false;
    }
    if (!changes.length) {
      toast.info("Nothing to change: those switches are already set.");
      return false;
    }
    const result = await setCapabilitiesEnabled(changes);
    if (!result.ok && !result.applied.length) {
      toast.error(result.error || "The switches could not be saved. Nothing was changed.", {
        action: { label: "Retry", onClick: () => void apply(changes, done) },
      });
      return false;
    }
    if (result.refused.length) {
      toast.warning(
        `${result.refused.length} switch${result.refused.length === 1 ? " was" : "es were"} refused.`,
        {
          duration: 12000,
          description: result.refused
            .slice(0, 4)
            .map((r) => `${r.id}: ${r.reason}`)
            .join("\n"),
        },
      );
    }
    if (result.applied.length) toast.success(done);
    return true;
  };

  /** Bulk and toolkit switches: a write or exec action newly turned on waits for the owner's yes first. */
  const runPlan = (kind: BulkKind, targets: ToolkitView[], busyKey: string | null) => {
    const plan = planBulk(kind, targets);
    const turningOn = kind === "on-selected" || kind === "on-safe";
    const what =
      targets.length === 1
        ? targets[0]!.name
        : kind === "on-safe" || kind === "off-all"
          ? "every toolkit"
          : `${targets.length} toolkits`;
    const go = async () => {
      if (busyKey) setBusyId(busyKey);
      else setBulkBusy(kind);
      try {
        if (!plan.changes.length && plan.skipped.length) {
          toast.info(skippedLine(plan.skipped));
          return;
        }
        await apply(
          plan.changes,
          `${what}: ${plan.changes.length} action${plan.changes.length === 1 ? "" : "s"} turned ${turningOn ? "on" : "off"}.`,
        );
        if (plan.skipped.length && plan.changes.length) toast.info(skippedLine(plan.skipped));
        if (busyKey === null) setSelected(new Set());
      } finally {
        setBusyId(null);
        setBulkBusy(null);
      }
    };
    if (turningOn && plan.confirm.length) {
      setPending({
        title: `Turn on ${plan.confirm.length} action${plan.confirm.length === 1 ? "" : "s"} that change things?`,
        lines: [
          "These actions write files or settings, or run programs. FRIDAY still asks before each call unless autonomy is Full, and Stop everything halts them.",
          ...gatedLines(plan.confirm),
          ...(plan.skipped.length ? [skippedLine(plan.skipped)] : []),
        ],
        confirmLabel: "Turn on",
        run: () => void go(),
      });
      return;
    }
    if (kind === "off-all") {
      setPending({
        title: "Turn off every tool?",
        lines: [
          `${plan.changes.length} action${plan.changes.length === 1 ? "" : "s"} turn off. FRIDAY will not use any tool in chat or voice until you turn some back on.`,
        ],
        confirmLabel: "Turn off all",
        destructive: true,
        run: () => void go(),
      });
      return;
    }
    void go();
  };

  const onToolkitSwitch = (t: ToolkitView) => {
    const anyOn = t.actions.some((a) => a.enabled);
    runPlan(anyOn ? "off-selected" : "on-selected", [t], t.id);
  };

  /** The per-action switch in Details: an off-by-default, sensitive, write or exec action asks first. */
  const onActionSwitch = (t: ToolkitView, a: ToolActionView, next: boolean) => {
    const label = t.single ? t.name : `${t.name} · ${a.name}`;
    const go = async () => {
      setBusyId(t.id);
      try {
        await apply([actionChange(a, next)], `${label} turned ${next ? "on" : "off"}.`);
      } finally {
        setBusyId(null);
      }
    };
    if (!next || !confirmBeforeOn(a)) {
      void go();
      return;
    }
    setPending({
      title: `Turn on ${label}?`,
      lines: [
        `Risk: ${TIER_LABEL[a.risk]}${a.kernelTool ? ` (runs ${a.kernelTool})` : ""}.`,
        a.approvalPrompt || t.approvalPrompt || "FRIDAY asks before each call.",
        ...(a.default === "off" ? ["This action ships off. Only you can turn it on, here."] : []),
        ...(a.sensitive
          ? ["Sensitive: its output is never sent to a model; you see it only in the Test log."]
          : []),
        a.risk === "safe"
          ? "It runs without asking once it is on."
          : "FRIDAY still asks before each call unless autonomy is Full.",
      ],
      confirmLabel: "Turn on",
      run: () => void go(),
    });
  };

  const onRestore = () => {
    const changes = planRestore(toolkits);
    setPending({
      title: "Restore every tool to its defaults?",
      lines: [
        "Safe actions go back on, write actions go back to asking, and exec and sensitive actions go back off.",
        "Tools you installed keep their switches. Your Allow, Ask and Deny permissions are kept.",
      ],
      confirmLabel: "Restore defaults",
      destructive: true,
      run: () => {
        setBulkBusy("restore");
        void apply(changes, "Every tool is back to its defaults.").finally(() => setBulkBusy(null));
      },
    });
  };

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await refresh();
      toast.success("Tool list refreshed.");
    } catch {
      toast.error("Could not read the tool folders.", {
        action: { label: "Retry", onClick: () => void onRefresh() },
      });
    } finally {
      setRefreshing(false);
    }
  };

  const addFrom = async (kind: "zip" | "folder" | "git") => {
    if (kind === "git" && !gitUrl.trim()) return;
    setImportBusy(kind);
    try {
      const result =
        kind === "zip"
          ? await installToolZip()
          : kind === "folder"
            ? await installToolFolder()
            : await installToolGit(gitUrl.trim());
      if (result?.ok) {
        if (kind === "git") setGitUrl("");
        await refresh();
        const list = (result as { verification?: CapabilityVerification[] }).verification ?? [];
        if (!list.length) toast.success("Imported tool pack(s).");
        for (const item of list) {
          if (item.ok) toast.success(`${item.id ?? "tool"} — ${describeVerification(item)}`);
          else
            toast.error(describeVerification(item), {
              duration: 20000,
              description: item.id
                ? `${item.id} stays off until this passes. The reason stays in its Details.`
                : undefined,
              action: item.id
                ? {
                    label: "Retry",
                    onClick: async () => {
                      const retry = await verifyCapability(item.id as string);
                      await refresh();
                      if (retry.ok) toast.success(`${item.id} — ${describeVerification(retry)}`);
                      else toast.error(describeVerification(retry), { duration: 20000 });
                    },
                  }
                : undefined,
            });
        }
      } else if (result?.error && result.error !== "cancelled") {
        toast.error(result.error);
      }
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : "The import failed.");
    } finally {
      setImportBusy(null);
    }
  };

  const onRemove = async (t: ToolkitView) => {
    if (!supported || t.origin !== "workspace") return;
    if (confirmId !== t.id) {
      setConfirmId(t.id);
      return;
    }
    setBusyId(t.id);
    try {
      toast.message("This change waits for your approval in Self-management.");
      const item = await governance.submit({
        kind: "install",
        title: `Remove tool — ${t.name}`,
        rationale: `Deletes the installed pack ${t.id} from this workspace. Tools that ship with FRIDAY are refused. This cannot be undone from the Tools page.`,
        risk: "risky",
        evidence: [`capability:${t.id}`],
        apply: async () => {
          const result = await uninstallPack(t.id);
          if (!result?.ok) return { ok: false, detail: result?.error || "Uninstall failed." };
          return { ok: true, detail: `removed ${t.id}` };
        },
      });
      if (item.stage === "rejected") toast.error("You did not approve this change.");
      else if (item.stage !== "completed")
        toast.error(item.error || "The change did not complete.");
      else {
        toast.success(`${t.name} removed.`);
        setConfirmId(null);
        if (openId === t.id) setOpenId(null);
        await refresh();
      }
    } finally {
      setBusyId(null);
    }
  };

  const onForge = async () => {
    if (!forgeGoal.trim()) return;
    setImportBusy("forge");
    setForgeLog("");
    const render = (log: { ok: boolean; text: string }[]) =>
      log.map((line) => `${line.ok ? "ok" : "fail"} — ${line.text}`).join("\n");
    try {
      const run = await forgeTool(
        { goal: forgeGoal.trim(), category: forgeCategory, risk: forgeRisk },
        { onProgress: (current) => setForgeLog(render(current.log)) },
      );
      setForgeLog(render(run.log));
      if (run.stage === "done") {
        toast.success(run.summary || `Installed ${run.toolId}. Review it in its Details.`);
        setForgeGoal("");
        await refresh();
      } else if (run.error) {
        toast.error(run.error);
      }
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : "The tool could not be created.");
    } finally {
      setImportBusy(null);
    }
  };

  const onTest = async () => {
    if (!testRow || !testActionView) return;
    const parsed = parseArgs(testText);
    if (!parsed.ok) {
      toast.error(parsed.error);
      return;
    }
    setImportBusy("test");
    const label = testRow.single ? testRow.name : `${testRow.name} · ${testActionView.name}`;
    try {
      const result = await invokeToolPack(
        testRow.id,
        testPayload(testRow, testActionView.name, parsed.args),
        { allowDisabled: true },
      );
      if (result?.ok) {
        const value = (result as { value?: unknown }).value;
        const preview =
          typeof value === "string"
            ? value.slice(0, 2000)
            : JSON.stringify(value, null, 2)?.slice(0, 2000);
        const ms = (result as { ms?: number }).ms;
        toast.success(`${label} ran${ms ? ` in ${ms} ms` : ""}.`);
        setForgeLog(preview || "(no output)");
      } else {
        const message = String((result as { error?: string })?.error || "The tool test failed.");
        setForgeLog(`fail — ${message}`);
        toast.error(message);
      }
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "The tool test failed.";
      setForgeLog(`fail — ${message}`);
      toast.error(message);
    } finally {
      setImportBusy(null);
      setRunsVersion((n) => n + 1);
    }
  };

  // Runtime rows follow the live installer store on the desktop; the browser preview shows none.
  const runtimes: RuntimeRow[] = supported
    ? installer
        .entries()
        .filter((entry) => state.probed.includes(entry.pkg))
        .map((entry) => ({
          name: entry.pkg,
          installed: state.installed[entry.pkg] ?? null,
          latest: installer.latestOf(entry),
          source: entry.source,
          size: entry.size,
          kind: entry.category,
        }))
    : [];
  const jobFor = (pkg: string) => [...state.jobs].reverse().find((job) => job.pkg === pkg);
  const runtimeCounts = {
    probed: runtimes.length,
    installed: runtimes.filter((r) => r.installed).length,
    updates: runtimes.filter((r) => r.installed && r.latest !== "—" && r.installed !== r.latest)
      .length,
  };

  const onRuntime = (rt: RuntimeRow) => {
    if (!supported) {
      toast.error(DESKTOP_ONLY);
      return;
    }
    const outdated = rt.installed !== null && rt.installed !== rt.latest;
    const action: JobAction = rt.installed ? (outdated ? "update" : "repair") : "install";
    const job = installer.enqueue(rt.name, action);
    if (!job) {
      toast.error(`Unknown package: ${rt.name}. Nothing was queued.`);
      return;
    }
    if (job.phase === "Needs OK") {
      toast.warning("Waiting for your OK in Install Manager", {
        action: { label: "Open", onClick: () => void navigate({ to: "/install-manager" }) },
      });
      return;
    }
    toast.info(
      `${action === "install" ? "Installing" : action === "update" ? "Updating" : "Reinstalling"} ${rt.name}… Follow it in Install Manager.`,
    );
  };

  const scanRuntimes = () => {
    if (!supported) {
      toast.error(DESKTOP_ONLY);
      return;
    }
    installer.scanAll();
    toast.info("Scanning installed runtimes…");
  };

  const busyAny = Boolean(busyId) || bulkBusy !== null;

  return (
    <AppShell
      title="Tools & Runtimes"
      subtitle="What FRIDAY is allowed to do, and what it keeps installed for you"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!supported || refreshing}
            onClick={() => onRefresh()}
          >
            {refreshing ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <RefreshCw className="size-4" />
            )}
            Refresh
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          <StatTile
            icon={<Boxes className="size-4" />}
            label="Toolkits"
            value={counts.toolkits}
            state="tools"
          />
          <StatTile label="Actions" value={counts.actions} state="in all toolkits" tone="muted" />
          <StatTile label="On" value={counts.on} state="safe, ready" tone="accent" />
          <StatTile label="Asks" value={counts.asks} state="write or exec" tone="warning" />
          <StatTile label="Off" value={counts.off} state="not used" tone="muted" />
          <StatTile
            label="Installed"
            value={counts.installed}
            state="added by you"
            tone="primary"
          />
          <StatTile
            label="Needs attention"
            value={counts.attention}
            state="failed a check"
            tone={counts.attention ? "destructive" : "muted"}
          />
        </div>

        <HudPanel title="Add a tool" hint="added tools stay off until FRIDAY's sandbox test passes">
          <div className="space-y-3">
            {!supported ? (
              <p className="text-note text-muted-foreground">
                Adding a tool writes into your FRIDAY folder, so it needs the FRIDAY desktop app.
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <span className="label-xs w-28 shrink-0 text-muted-foreground">From a catalogue</span>
              <CapabilityMarket
                tree="tools"
                installedIds={items.map((item) => item.id)}
                onChanged={refresh}
                toolkits={toolkits}
              />
              <CapabilityImport
                tree="tools"
                installedIds={items.map((item) => item.id)}
                onChanged={refresh}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="label-xs w-28 shrink-0 text-muted-foreground">From this PC</span>
              <Button
                size="sm"
                variant="outline"
                disabled={!supported || importBusy !== null}
                onClick={() => addFrom("zip")}
              >
                {importBusy === "zip" ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <FileArchive className="size-4" />
                )}
                Zip
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!supported || importBusy !== null}
                onClick={() => addFrom("folder")}
              >
                {importBusy === "folder" ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <FolderUp className="size-4" />
                )}
                Folder
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="label-xs w-28 shrink-0 text-muted-foreground">Git clone</span>
              <Input
                value={gitUrl}
                onChange={(event) => setGitUrl(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void addFrom("git");
                }}
                placeholder="https://github.com/owner/tools-repo"
                aria-label="Git repository URL"
                className="h-8 min-w-[16rem] flex-1 font-mono text-xs"
                disabled={!supported || importBusy !== null}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={!supported || importBusy !== null || !gitUrl.trim()}
                onClick={() => addFrom("git")}
              >
                {importBusy === "git" ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <GitBranch className="size-4" />
                )}
                Clone repo
              </Button>
              {gitUrl ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 px-2"
                  aria-label="Clear the repository URL"
                  title="Clear the repository URL"
                  disabled={importBusy === "git"}
                  onClick={() => setGitUrl("")}
                >
                  <X className="size-3.5" />
                </Button>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="label-xs w-28 shrink-0 text-muted-foreground">Write your own</span>
              <CustomToolDialog onDone={refresh} />
            </div>
            <p className="text-note text-muted-foreground">
              Zip, folder and git clone accept tool packs (tool.json with index.cjs) only. Added
              tools stay off until FRIDAY&apos;s sandbox test passes; then only their safe actions
              turn on, and write and exec actions wait for you in Details. A tool FRIDAY writes
              herself is under “Create and test” below.
            </p>
          </div>
        </HudPanel>

        <HudPanel
          title="Tool permissions"
          hint={supported ? `${rows.length} shown` : "risk gated"}
          actions={
            <FilterTabs
              value={tab}
              onChange={setTab}
              tabs={[
                { key: "all", label: `All (${toolkits.length})` },
                {
                  key: "on",
                  label: `On (${toolkits.filter((t) => matchesStatus(t, "on")).length})`,
                },
                {
                  key: "asks",
                  label: `Asks (${toolkits.filter((t) => matchesStatus(t, "asks")).length})`,
                },
                {
                  key: "off",
                  label: `Off (${toolkits.filter((t) => matchesStatus(t, "off")).length})`,
                },
                { key: "attention", label: `Needs attention (${counts.attention})` },
              ]}
            />
          }
        >
          <div className="mb-3 flex flex-col gap-2">
            <div className="relative max-w-md">
              <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search tools, actions, or old tool names…"
                aria-label="Search tools"
                className="h-8 pl-8 font-mono text-xs"
              />
            </div>
            <FilterTabs
              value={source}
              onChange={setSource}
              tabs={[
                { key: "all", label: "Any source" },
                {
                  key: "builtin",
                  label: `Built-in (${toolkits.filter((t) => t.origin === "app").length})`,
                },
                { key: "installed", label: `Installed (${counts.installed})` },
              ]}
            />
            <FilterTabs
              value={category}
              onChange={setCategory}
              wrap
              tabs={[
                { key: "all", label: "All categories" },
                ...categories.map((key) => ({
                  key,
                  label: `${key} (${toolkits.filter((t) => t.category === key).length})`,
                })),
              ]}
            />
            <FilterTabs
              value={riskTab}
              onChange={setRiskTab}
              tabs={[
                { key: "all", label: "Any risk" },
                { key: "safe", label: "Safe" },
                { key: "write", label: "Write" },
                { key: "exec", label: "Exec" },
              ]}
            />
            {supported && toolkits.length ? (
              <ToolBulkBar
                shown={rows.length}
                selected={selectedRows.length}
                allShownSelected={allShownSelected}
                onSelectShown={selectShown}
                onBulk={(kind) =>
                  runPlan(
                    kind,
                    kind === "on-selected" || kind === "off-selected" ? selectedRows : toolkits,
                    null,
                  )
                }
                onRestore={onRestore}
                busy={bulkBusy}
                disabled={Boolean(busyId) || loading}
              />
            ) : null}
          </div>

          {!supported ? (
            <EmptyState
              icon={Wrench}
              title="Tools run in the desktop app"
              hint="Open FRIDAY on your PC to see, switch on and add tools."
            />
          ) : loading ? (
            <LoadingState label="Reading your tool folders…" rows={4} />
          ) : error ? (
            <ErrorState
              title="Your tools could not be listed"
              error={error}
              onRetry={() => void refresh()}
            />
          ) : rows.length ? (
            <>
              <DataTable
                pinLast
                rowKey={(index) => rows[index]?.id || index}
                columns={["", "Toolkit", "Category", "Actions", "State", "Source", "Do"]}
                rows={rows.map((t) => {
                  const tiers = (["safe", "write", "exec"] as const).map(
                    (tier) => [tier, t.actions.filter((a) => a.risk === tier).length] as const,
                  );
                  const onCount = t.actions.filter((a) => a.enabled).length;
                  const anyOn = onCount > 0;
                  return [
                    <Checkbox
                      key="sel"
                      checked={selected.has(t.id)}
                      onCheckedChange={(next) => selectOne(t.id, next === true)}
                      disabled={busyAny}
                      aria-label={`Select ${t.name}`}
                    />,
                    <span key="n" className="flex min-w-[14rem] max-w-[26rem] flex-col gap-0.5">
                      <span className="flex items-center gap-2 text-foreground">
                        <Wrench className="size-3.5 shrink-0 text-primary" />
                        {t.name}
                        {t.version ? (
                          <span className="font-mono text-note text-muted-foreground">
                            v{t.version}
                          </span>
                        ) : null}
                      </span>
                      <span className="truncate text-note text-muted-foreground" title={t.summary}>
                        {t.summary}
                      </span>
                    </span>,
                    <span key="c" className="text-muted-foreground">
                      {t.category}
                    </span>,
                    <span key="a" className="flex flex-wrap items-center gap-1">
                      {tiers
                        .filter(([, n]) => n > 0)
                        .map(([tier, n]) => (
                          <StatusPill key={tier} label={`${n} ${tier}`} tone={TIER_TONE[tier]} />
                        ))}
                      <span className="text-note text-muted-foreground">{onCount} on</span>
                    </span>,
                    <StatusPill key="s" label={STATE_LABEL[t.state]} tone={STATE_TONE[t.state]} />,
                    <CapabilityBadge key="b" status={t.layer} origin={t.origin} />,
                    <span key="do" className="flex items-center gap-1">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-note"
                        disabled={busyAny}
                        onClick={() => onToolkitSwitch(t)}
                      >
                        {busyId === t.id ? <Loader2 className="size-3 animate-spin" /> : null}
                        {anyOn ? "Turn off" : "Turn on"}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-note"
                        onClick={() => (openId === t.id ? setOpenId(null) : openTool(t))}
                      >
                        {openId === t.id ? "Hide" : "Details"}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-note"
                        disabled={busyAny || importBusy !== null}
                        title="Open the details and try this tool with its example"
                        onClick={() => onTestShortcut(t)}
                      >
                        <FlaskConical className="size-3" />
                        Test
                      </Button>
                      <ResetBuiltinButton
                        id={t.id}
                        name={t.name}
                        status={t.layer}
                        refresh={refresh}
                        disabled={Boolean(busyId)}
                      />
                      {t.origin === "workspace" ? (
                        <>
                          <Button
                            size="sm"
                            variant={confirmId === t.id ? "destructive" : "outline"}
                            className="h-7 px-2 text-note"
                            disabled={busyAny}
                            title="Delete this installed tool from your FRIDAY folder"
                            onClick={() => onRemove(t)}
                          >
                            {confirmId === t.id ? "Confirm remove" : "Remove"}
                          </Button>
                          {confirmId === t.id ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-note"
                              onClick={() => setConfirmId(null)}
                            >
                              Cancel
                            </Button>
                          ) : null}
                        </>
                      ) : null}
                    </span>,
                  ];
                })}
              />
              {openRow ? (
                <ToolDetails
                  tool={openRow}
                  busy={busyAny}
                  runsVersion={runsVersion}
                  onToggleAction={(a, next) => onActionSwitch(openRow, a, next)}
                  onTestAction={(a) => onTestShortcut(openRow, a)}
                />
              ) : null}
            </>
          ) : (
            <EmptyState
              icon={Wrench}
              title={toolkits.length ? "No tools match this filter." : "No tools installed yet"}
              hint={
                toolkits.length
                  ? "Change the filters or the search."
                  : "Add one above: marketplace, zip, folder, git clone, or write your own."
              }
              action={
                filtered ? (
                  <Button size="sm" variant="outline" onClick={clearFilters}>
                    Clear filters
                  </Button>
                ) : undefined
              }
            />
          )}
        </HudPanel>

        <HudPanel title="Create and test" hint="sandbox then owner approval — tools only">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={forgeGoal}
                onChange={(event) => setForgeGoal(event.target.value)}
                placeholder="Describe a new tool FRIDAY should write…"
                aria-label="What the new tool should do"
                className="h-8 min-w-[16rem] flex-1 font-mono text-xs"
                disabled={importBusy !== null}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void onForge();
                }}
              />
              <select
                aria-label="Category of the new tool"
                value={forgeCategory}
                onChange={(event) => setForgeCategory(event.target.value)}
                disabled={importBusy !== null}
                className="h-8 rounded-ctl border border-border bg-surface px-2 text-meta text-foreground outline-none focus:border-primary/50"
              >
                {[...new Set(["custom", ...categories])].map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <select
                aria-label="Risk of the new tool"
                title="FRIDAY may raise this after reading the code"
                value={forgeRisk}
                onChange={(event) => setForgeRisk(event.target.value as Tier)}
                disabled={importBusy !== null}
                className="h-8 rounded-ctl border border-border bg-surface px-2 text-meta text-foreground outline-none focus:border-primary/50"
              >
                <option value="safe">Safe</option>
                <option value="write">Write</option>
                <option value="exec">Exec</option>
              </select>
              <Button
                size="sm"
                className="h-8"
                disabled={!supported || importBusy !== null || !forgeGoal.trim()}
                onClick={() => onForge()}
              >
                {importBusy === "forge" ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Sparkles className="size-3.5" />
                )}
                Create tool
              </Button>
            </div>
            <p className="text-note text-muted-foreground">
              FRIDAY may raise the risk after reading the code. Only safe actions turn on after the
              sandbox test; the rest wait for you.
            </p>
            <div className="flex flex-wrap items-start gap-2">
              <div className="flex min-w-[16rem] flex-1 flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2 text-meta">
                  <span className="label-xs text-muted-foreground">Testing</span>
                  <span className="text-foreground">{testRow ? testRow.name : "no tool open"}</span>
                  {testRow && !testRow.single ? (
                    <select
                      aria-label="Action to test"
                      value={testActionView?.name ?? ""}
                      onChange={(event) => {
                        const next = testRow.actions.find((a) => a.name === event.target.value);
                        setTestAction(event.target.value);
                        setTestText(sampleArgs(next));
                      }}
                      disabled={importBusy !== null}
                      className="h-7 rounded-ctl border border-border bg-surface px-2 text-meta text-foreground outline-none focus:border-primary/50"
                    >
                      {testRow.actions.map((a) => (
                        <option key={a.name} value={a.name}>
                          {a.name} ({a.risk}
                          {a.enabled ? "" : ", off"})
                        </option>
                      ))}
                    </select>
                  ) : null}
                  {testActionView && testActionView.risk !== "safe" ? (
                    <StatusPill
                      label={`${testActionView.risk}: asks first`}
                      tone={toneForStatus("ask")}
                    />
                  ) : null}
                </div>
                <Textarea
                  id="tool-test-input"
                  value={testText}
                  onChange={(event) => setTestText(event.target.value)}
                  placeholder={
                    testRow
                      ? 'Arguments as JSON, e.g. {"path":"README.md"}'
                      : "Open a tool's Details or press Test on a row first"
                  }
                  aria-label="Test arguments (JSON)"
                  spellCheck={false}
                  className="h-28 font-mono text-xs"
                  disabled={importBusy !== null || !testRow}
                />
              </div>
              <Button
                size="sm"
                variant="outline"
                className="h-8"
                disabled={!supported || importBusy !== null || !testRow || !testActionView}
                onClick={() => onTest()}
              >
                {importBusy === "test" ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <FlaskConical className="size-3.5" />
                )}
                Test selected
              </Button>
            </div>
            {forgeLog ? (
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-ctl bg-background p-2 text-data-sm leading-relaxed">
                {forgeLog}
              </pre>
            ) : (
              <p className="text-note text-muted-foreground">
                A test runs the open tool&apos;s action through the same approval gate as chat and
                voice; a write or exec action asks you first. Output shows here and in the
                tool&apos;s last runs.
              </p>
            )}
          </div>
        </HudPanel>

        <HudPanel
          title="Runtimes & engines"
          hint="official sources only"
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!supported || state.scanning}
                onClick={scanRuntimes}
              >
                {state.scanning ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <RefreshCw className="size-4" />
                )}
                Check for updates
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => navigate({ to: "/install-manager" })}
              >
                <ExternalLink className="size-4" />
                Open Install Manager
              </Button>
            </div>
          }
        >
          {!supported ? (
            <EmptyState icon={Cpu} title="Installed runtimes appear here in the desktop app." />
          ) : runtimes.length ? (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2 text-meta text-muted-foreground">
                <StatusPill label={`${runtimeCounts.installed} installed`} tone="accent" />
                <StatusPill
                  label={`${runtimeCounts.updates} update${runtimeCounts.updates === 1 ? "" : "s"}`}
                  tone={runtimeCounts.updates ? "warning" : "muted"}
                />
                <StatusPill label={`${runtimeCounts.probed} checked`} tone="primary" />
              </div>
              <DataTable
                pinLast
                step={8}
                rowKey={(index) => runtimes[index]?.name || index}
                columns={["Runtime", "Installed", "Latest", "Source", "Action"]}
                rows={runtimes.map((rt) => {
                  const outdated = rt.installed !== null && rt.installed !== rt.latest;
                  const job = jobFor(rt.name);
                  const active = Boolean(job && !FINISHED.includes(job.phase));
                  const waiting = job?.phase === "Needs OK";
                  return [
                    <span key="n" className="flex items-center gap-1.5 text-foreground">
                      {rt.name}
                      <span className="label-xs text-muted-foreground">{rt.kind}</span>
                    </span>,
                    <span key="i" className="font-mono text-xs text-muted-foreground">
                      {rt.installed ?? "not installed"}
                    </span>,
                    <span key="l" className="font-mono text-xs text-muted-foreground">
                      {rt.latest}
                    </span>,
                    <span key="s" className="text-note text-muted-foreground">
                      {rt.source} · {rt.size}
                    </span>,
                    <span key="a" className="flex items-center gap-1">
                      {waiting ? (
                        <StatusPill label="Waiting for your OK" tone="warning" />
                      ) : active && job ? (
                        <StatusPill label={job.phase} tone={toneForStatus("in progress")} />
                      ) : null}
                      <Button
                        size="sm"
                        variant={rt.installed ? "outline" : "default"}
                        className="h-7 px-2 text-note"
                        disabled={!supported || active}
                        onClick={() => onRuntime(rt)}
                      >
                        {active ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Download className="size-3.5" />
                        )}
                        {rt.installed ? (outdated ? "Update" : "Reinstall") : "Install"}
                      </Button>
                    </span>,
                  ];
                })}
              />
            </div>
          ) : (
            <EmptyState
              icon={Cpu}
              title="No runtimes detected yet"
              hint="Press Check for updates, or scan from Install Manager."
            />
          )}
        </HudPanel>
      </div>
      <ConfirmDialog pending={pending} onClose={() => setPending(null)} />
    </AppShell>
  );
}
