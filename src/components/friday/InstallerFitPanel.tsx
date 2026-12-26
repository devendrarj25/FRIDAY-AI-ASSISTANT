import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, Download, RefreshCw, Search, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { EmptyState, FilterTabs, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import type { InstallerCatalog, InstallerCatalogRow } from "@/lib/friday/desktop";
import { installer, isJobActive as isInstallerJobActive } from "@/lib/friday/installer-engine";
import {
  catalogNotices,
  catalogPhase,
  consentWording,
  dialOf,
  doctorRowsFor,
  doctorView,
  FIT_KINDS,
  groupRows,
  INSTALLER_SCOPES,
  windowRows,
  installTargetOf,
  lastCheckedLine,
  refreshLabel,
  refreshOutcomeText,
  refreshWaitMs,
  rowActions,
  rowsInScope,
  setupNoticeViews,
  updateOutcome,
  type AutonomyDial,
  type FitGroup,
  type FitKind,
  type FitState,
  type InstallerScope,
  type InstallTarget,
  type RowView,
  type SetupNoticeView,
  type TargetLookups,
} from "@/lib/friday/installer-fit";
import { onVisibleSecond } from "@/lib/friday/frame-clock";
import { modelById, modelByTag } from "@/lib/friday/model-catalog";
import { isJobActive as isModelJobActive, models } from "@/lib/friday/models-engine";
import { autonomy } from "@/lib/friday/self/autonomy";
import { useInstaller } from "@/lib/friday/use-installer";
import { useInstallerCatalog, type CatalogState } from "@/lib/friday/use-installer-catalog";
import { useModels } from "@/lib/friday/use-models";
import { cn } from "@/lib/utils";

const FIT_TONE = { supported: "accent", limited: "warning", unsupported: "muted" } as const;
const LEVEL_TONE = {
  block: "text-destructive",
  limit: "text-warning",
  info: "text-muted-foreground",
} as const;

type Pending = {
  title: string;
  lines: string[];
  confirmLabel: string;
  run: () => void;
  /** Runs when the owner closes the dialog without saying yes (Cancel, Escape, a click outside). */
  dismiss?: () => void;
  /** The no button's word ("Decline" when closing says no to a waiting job). */
  cancelLabel?: string;
};

/** A yes given in a row's confirm dialog: the owner's OK for that one job, so the autonomy gate does not ask again. */
export type InstallConsent = { consent?: boolean };

export type InstallerFitViewProps = {
  scope: InstallerScope;
  title: string;
  hint?: string;
  /** `state.offline` is the browser preview: the catalogue only exists in the installed app. */
  state: CatalogState;
  now: number;
  /** Groups open at the start; the unsupported one is folded unless named here. */
  initiallyOpen?: readonly FitState[];
  lookups: TargetLookups;
  /** Is a download or an update of this row already running. */
  isBusy: (row: InstallerCatalogRow, target: InstallTarget | null) => boolean;
  /**
   * `consent` only after the owner said yes in this panel's confirm dialog; a plain click carries none. When the job then
   * waits for the owner's OK anyway, the answer is the dialog to show (its dismissal declines that job).
   */
  onInstall: (
    row: InstallerCatalogRow,
    target: InstallTarget,
    opts?: InstallConsent,
  ) => void | null | Promise<Pending | null>;
  onUpdate: (row: InstallerCatalogRow) => Promise<Pending | null>;
  onRepair: (id: string, action: "install" | "repair") => void;
  onRefresh: () => Promise<void> | void;
  onRetry: () => void;
};

/** "Refresh list": disabled with a countdown while the main process rate-limits it, painted by the shared one-second clock. */
function RefreshListButton({
  catalog,
  busy,
  now,
  onRefresh,
}: {
  catalog: InstallerCatalog | null;
  busy: boolean;
  now: number;
  onRefresh: () => Promise<void> | void;
}) {
  const textRef = useRef<HTMLSpanElement>(null);
  const refreshing = busy || Boolean(catalog?.refreshing);
  const [locked, setLocked] = useState(() => refreshWaitMs(catalog, now) > 0);
  useEffect(() => {
    const paint = (t: number): boolean => {
      const wait = refreshWaitMs(catalog, t);
      if (textRef.current) textRef.current.textContent = refreshLabel(wait, refreshing);
      setLocked(wait > 0);
      return wait > 0;
    };
    if (!paint(Date.now())) return undefined;
    const off = onVisibleSecond((t) => {
      if (!paint(t)) off();
    });
    return off;
  }, [catalog, refreshing]);
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={locked || refreshing}
      title="Ask the official sources for the newest versions. The saved list stays on screen meanwhile."
      onClick={() => onRefresh()}
    >
      <RefreshCw className={cn("size-4", refreshing && "animate-spin")} />
      <span ref={textRef}>{refreshLabel(refreshWaitMs(catalog, now), refreshing)}</span>
    </Button>
  );
}

/** Said in a row's confirm dialog: the yes there is the OK for that one install. */
const CONFIRM_OK_LINE =
  "Your yes here is the OK for this install, so the autonomy dial does not ask again.";

/** Start an install; when the job then waits for the owner's OK, show its consent dialog. */
function installThen(
  props: InstallerFitViewProps,
  row: InstallerCatalogRow,
  target: InstallTarget,
  askConfirm: (pending: Pending) => void,
  opts?: InstallConsent,
) {
  const answer = opts ? props.onInstall(row, target, opts) : props.onInstall(row, target);
  if (answer && typeof answer.then === "function")
    void answer.then((pending) => {
      if (pending) askConfirm(pending);
    });
}

function RowCard({
  view,
  props,
  askConfirm,
}: {
  view: RowView;
  props: InstallerFitViewProps;
  askConfirm: (pending: Pending) => void;
}) {
  const { row } = view;
  const target = installTargetOf(row, props.lookups);
  const busy = props.isBusy(row, target);
  const actions = rowActions(row, { target, busy });
  // On the Install Manager every Update button wears the download icon its lists use.
  const installManager = props.scope === "installManager";
  const UpdateIcon = installManager ? Download : RefreshCw;
  return (
    <article
      aria-label={view.name}
      data-fit-row={view.id}
      data-fit-state={view.fitState}
      className="space-y-1.5 rounded-surface border border-border/60 bg-muted/20 p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 text-sm font-medium text-foreground">{view.name}</h3>
        {view.recommended ? <StatusPill label="Recommended" tone="primary" /> : null}
        {view.badges.map((badge) => (
          <span key={badge.id} title={badge.title}>
            <StatusPill label={badge.label} tone={badge.tone} />
          </span>
        ))}
        {actions.update ? (
          <Button
            size="sm"
            variant="outline"
            disabled={actions.update.disabled}
            title={actions.update.title}
            onClick={async () => {
              const pending = await props.onUpdate(row);
              if (pending) askConfirm(pending);
            }}
          >
            <UpdateIcon className="size-3.5" /> {actions.update.label}
          </Button>
        ) : null}
        {actions.install && target ? (
          <Button
            size="sm"
            disabled={actions.install.disabled}
            title={actions.install.title}
            onClick={() => {
              const confirm = actions.install?.confirm;
              if (confirm)
                askConfirm({
                  title: confirm.title,
                  lines: [...confirm.lines, CONFIRM_OK_LINE],
                  confirmLabel: actions.install?.label ?? "Install",
                  run: () => installThen(props, row, target, askConfirm, { consent: true }),
                });
              else installThen(props, row, target, askConfirm);
            }}
          >
            <Download className="size-3.5" /> {actions.install.label}
          </Button>
        ) : null}
      </div>
      <p className="font-mono text-meta text-muted-foreground">
        {view.installedText} · {view.latestText} · via {view.sourceText}
        {installManager && view.viaText ? ` (${view.viaText})` : ""} · {view.checkedText}
        {view.upstreamVersion ? ` · host newest ${view.upstreamVersion}` : ""}
      </p>
      <p className="label-xs text-muted-foreground/80">
        {view.category}
        {view.homeText ? ` · ${view.homeText}` : ""}
      </p>
      {/* The Install Manager names the source once, in the line above; the Models page keeps its own line. */}
      {!installManager && view.latestFromText ? (
        <p className="text-meta text-muted-foreground">{view.latestFromText}</p>
      ) : null}
      {view.notifyText ? <p className="text-meta text-warning">{view.notifyText}</p> : null}
      {view.hint ? <p className="text-xs text-primary">{view.hint}</p> : null}
      {view.engineLine ? (
        <p className="text-meta text-muted-foreground">{view.engineLine}</p>
      ) : null}
      {view.servedLine ? (
        <p className="text-meta text-muted-foreground">{view.servedLine}</p>
      ) : null}
      {view.noteLine ? <p className="text-meta text-muted-foreground">{view.noteLine}</p> : null}
      {view.reasons.length > 0 ? (
        <ul className="list-disc space-y-0.5 pl-4 text-xs">
          {view.reasons.map((line) => (
            <li key={line.text} className={LEVEL_TONE[line.level]}>
              {line.text}
            </li>
          ))}
        </ul>
      ) : null}
      {view.needs.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          <span className="text-foreground">What it would need:</span> {view.needs.join("; ")}.
        </p>
      ) : null}
      {view.alternative ? (
        <p className="text-xs text-muted-foreground">
          <span className="text-foreground">Use instead:</span> {view.alternative.name}
        </p>
      ) : null}
      {actions.note ? <p className="text-meta text-muted-foreground">{actions.note}</p> : null}
    </article>
  );
}

/**
 * One item setup could not finish: what it is and why, then the way to finish it. A catalogue row gives its own
 * Install or Download button (the same handler and confirmation as its row below); a Doctor row gives its repair; with
 * neither the card says which command repairs it.
 */
function NoticeCard({
  view,
  props,
  askConfirm,
}: {
  view: SetupNoticeView;
  props: InstallerFitViewProps;
  askConfirm: (pending: Pending) => void;
}) {
  const { row } = view;
  const target = row ? installTargetOf(row, props.lookups) : null;
  const actions = row ? rowActions(row, { target, busy: props.isBusy(row, target) }) : null;
  const install = actions?.install;
  return (
    <article
      aria-label={view.label}
      data-setup-notice={view.id}
      className="min-w-0 space-y-1 rounded-surface border border-warning/40 bg-warning/10 p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 text-sm font-medium text-foreground">{view.label}</h3>
        <StatusPill label="Needs finishing" tone="warning" />
        {row && install && target ? (
          <Button
            size="sm"
            disabled={install.disabled}
            title={install.title}
            onClick={() => {
              if (install.confirm)
                askConfirm({
                  title: install.confirm.title,
                  lines: [...install.confirm.lines, CONFIRM_OK_LINE],
                  confirmLabel: install.label,
                  run: () => installThen(props, row, target, askConfirm, { consent: true }),
                });
              else installThen(props, row, target, askConfirm);
            }}
          >
            <Download className="size-3.5" /> {install.label}
          </Button>
        ) : null}
        {view.repair ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => props.onRepair(view.repair!.id, view.repair!.action)}
          >
            {view.repair.label}
          </Button>
        ) : null}
      </div>
      <p className="break-words text-xs text-muted-foreground">{view.reason}</p>
      {!install && !view.repair ? (
        <p className="break-words text-meta text-muted-foreground">
          Finish it from a terminal with <span className="font-mono">{view.command}</span>.
        </p>
      ) : null}
    </article>
  );
}

function Group({
  group,
  open,
  toggle,
  props,
  askConfirm,
}: {
  group: FitGroup;
  open: boolean;
  toggle: () => void;
  props: InstallerFitViewProps;
  askConfirm: (pending: Pending) => void;
}) {
  const Chevron = open ? ChevronDown : ChevronRight;
  const [all, setAll] = useState(false);
  const { shown, hidden } = windowRows(group.state, group.rows, all);
  return (
    <section data-fit-group={group.state} className="space-y-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="flex w-full flex-wrap items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <Chevron className="size-4 shrink-0 text-primary" aria-hidden="true" />
        <span className="label-xs text-primary">{group.title}</span>
        <StatusPill label={String(group.rows.length)} tone={FIT_TONE[group.state]} />
        <span className="min-w-0 text-meta text-muted-foreground">{group.hint}</span>
      </button>
      {open ? (
        group.rows.length === 0 ? (
          <p className="pl-6 text-xs text-muted-foreground">Nothing in this list.</p>
        ) : (
          <div className="space-y-2">
            {shown.map((view) => (
              <RowCard key={view.id} view={view} props={props} askConfirm={askConfirm} />
            ))}
            {hidden > 0 ? (
              <Button size="sm" variant="outline" onClick={() => setAll(true)}>
                Show all ({hidden} more)
              </Button>
            ) : null}
          </div>
        )
      ) : null}
    </section>
  );
}

/**
 * Downloads by what THIS PC can run: Ready, Works with limits, Not supported (folded, one click away, never hiding a
 * row), each row with its installed and latest version, source, update badge and the buttons it may have. Drawn from
 * props so every state (loading, offline, error with Retry, empty, ready, stale) shows without a desktop.
 */
export function InstallerFitView(props: InstallerFitViewProps) {
  const { state, scope, now } = props;
  const kinds = INSTALLER_SCOPES[scope];
  const catalog = state.catalog;
  const phase = catalogPhase({
    desktop: !state.offline,
    catalog,
    error: state.error,
    inScope: catalog ? rowsInScope(catalog, kinds) : 0,
  });
  const [query, setQuery] = useState("");
  const [fitKind, setFitKind] = useState<FitKind | "all">("all");
  const groups = catalog ? groupRows(catalog, { kinds, query, fitKind, now }) : [];
  const found = groups.reduce((sum, group) => sum + group.rows.length, 0);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [pending, setPendingState] = useState<Pending | null>(null);
  // Set when the owner pressed the yes, so the close that follows is not read as a dismissal.
  const answered = useRef(false);
  const setPending = (next: Pending | null) => {
    answered.current = false;
    setPendingState(next);
  };
  const closeDialog = () => {
    const dismiss = answered.current ? undefined : pending?.dismiss;
    answered.current = false;
    setPendingState(null);
    dismiss?.();
  };
  const isOpen = (group: FitGroup) =>
    open[group.state] ??
    (!group.collapsedByDefault || Boolean(props.initiallyOpen?.includes(group.state)));
  const notices = catalog ? catalogNotices(catalog) : [];
  const finishing = catalog ? setupNoticeViews(catalog, scope) : [];
  // The Install Manager's Doctor rows, without the model runners' (the Models page owns those).
  // Only what needs him: the whole list of checks is on Setup & Doctor.
  const doctor = doctorRowsFor(catalog, scope)
    .map(doctorView)
    .filter((item) => item.repair || item.tone === "warning" || item.tone === "destructive");

  return (
    <HudPanel
      title={props.title}
      hint={catalog ? `${lastCheckedLine(catalog, now)}` : (props.hint ?? "what this PC can run")}
      actions={
        <RefreshListButton
          catalog={catalog}
          busy={state.refreshing}
          now={now}
          onRefresh={props.onRefresh}
        />
      }
    >
      <div className="space-y-3" data-fit-panel={scope} data-fit-phase={phase}>
        {phase === "loading" ? (
          <LoadingState label="Reading what this PC can run…" rows={4} />
        ) : phase === "offline" ? (
          <EmptyState
            title="The fit list appears in the installed FRIDAY app"
            hint="It reads this PC's hardware, so it has nothing to show in a browser preview."
          />
        ) : phase === "error" ? (
          <ErrorState
            title="The download list could not be read"
            error={state.error}
            onRetry={props.onRetry}
          />
        ) : (
          <>
            {notices.map((notice) => (
              <p
                key={notice.id}
                role="status"
                data-fit-notice={notice.id}
                className={cn(
                  "text-meta",
                  notice.tone === "warning" ? "text-warning" : "text-muted-foreground",
                )}
              >
                {notice.text}
              </p>
            ))}
            {state.error ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-surface border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning"
              >
                <span>The last read failed ({state.error}). The saved list is shown.</span>
                <Button size="sm" variant="outline" onClick={props.onRetry}>
                  <RefreshCw className="size-3" /> Retry
                </Button>
              </div>
            ) : null}
            {finishing.length > 0 ? (
              <section data-setup-notices aria-live="polite" className="space-y-2">
                <p className="label-xs text-primary">Needs finishing</p>
                <p className="text-meta text-muted-foreground">
                  Setup could not finish these. They do not stop FRIDAY; finish them here when you
                  are ready.
                </p>
                {finishing.map((view) => (
                  <NoticeCard key={view.id} view={view} props={props} askConfirm={setPending} />
                ))}
              </section>
            ) : null}
            {phase === "empty" ? (
              <EmptyState
                title="Nothing to list yet"
                hint="The catalogue has no downloads for this page."
              />
            ) : (
              <div className="flex flex-wrap items-center gap-2" data-fit-toolbar="">
                <div className="relative min-w-[14rem] max-w-sm flex-1">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search this list..."
                    aria-label={`Search: ${props.title}`}
                    className="h-8 pl-8 text-sm"
                  />
                </div>
                {scope === "models" ? (
                  <FilterTabs
                    label="Kind"
                    value={fitKind}
                    onChange={(key) => setFitKind(key as FitKind | "all")}
                    tabs={[...FIT_KINDS]}
                  />
                ) : null}
              </div>
            )}
            {phase !== "empty" && found === 0 ? (
              <EmptyState
                title="Nothing matches."
                hint="Clear the search or choose another kind."
                action={
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setQuery("");
                      setFitKind("all");
                    }}
                  >
                    Clear filters
                  </Button>
                }
              />
            ) : phase === "empty" ? null : (
              groups.map((group) => (
                <Group
                  key={group.state}
                  group={group}
                  open={isOpen(group)}
                  toggle={() => setOpen((prev) => ({ ...prev, [group.state]: !isOpen(group) }))}
                  props={props}
                  askConfirm={setPending}
                />
              ))
            )}
            {doctor.length > 0 ? (
              <section data-fit-doctor className="space-y-2">
                <p className="label-xs text-primary">Doctor</p>
                {doctor.map((item) => (
                  <div
                    key={item.id}
                    data-doctor-row={item.id}
                    className="flex flex-wrap items-center gap-2 rounded-surface border border-border/60 bg-muted/20 px-3 py-2"
                  >
                    <Wrench className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 flex-1 text-sm text-foreground">{item.label}</span>
                    <StatusPill label={item.statusLabel} tone={item.tone} />
                    <span className="w-full text-meta text-muted-foreground">{item.detail}</span>
                    {item.repair ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => props.onRepair(item.repair!.id, item.repair!.action)}
                      >
                        {item.repair.label}
                      </Button>
                    ) : null}
                  </div>
                ))}
              </section>
            ) : null}
          </>
        )}
      </div>
      <AlertDialog open={pending !== null} onOpenChange={(next) => !next && closeDialog()}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pending?.title}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-1.5">
                {pending?.lines.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{pending?.cancelLabel ?? "Cancel"}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const run = pending?.run;
                answered.current = true;
                setPendingState(null);
                run?.();
              }}
            >
              {pending?.confirmLabel ?? "OK"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </HudPanel>
  );
}

/** "Checked 3 min ago" moves on the shared one-second clock, and the panel re-renders at most every 30 s. */
function useAgeClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => onVisibleSecond((t) => setNow((prev) => (t - prev >= 30_000 ? t : prev))), []);
  return now;
}

const lookups: TargetLookups = {
  installerHas: (id) => installer.entries().some((entry) => entry.pkg === id),
  voiceModelId: (catalogId) => (modelById.has(catalogId) ? catalogId : null),
  modelIdForTag: (tag) => modelByTag(tag)?.id ?? null,
};

const TITLES: Record<InstallerScope, string> = {
  installManager: "Downloads for this PC",
  models: "Models this PC can run",
  modelEngines: "Engines this PC can run",
};

/**
 * The connected panel: the Install Manager passes `scope="installManager"` (tools, engines, runtime packs), the Models
 * page `scope="modelEngines"` (the engines it owns; its models are in Get models). Both read the one catalogue store.
 */
export function InstallerFitPanel({ scope, title }: { scope: InstallerScope; title?: string }) {
  const catalogState = useInstallerCatalog();
  const clock = useAgeClock();
  const installerState = useInstaller();
  const modelsState = useModels();

  /**
   * A job that stopped at "Needs OK": the dial's own words. Approve runs it with the OK; closing the dialog any other
   * way declines it, so nothing waits on a question nobody sees.
   */
  const waitingConsent = (id: string, name: string): Pending | null => {
    const settings = autonomy.getSnapshot();
    const words = installer.consentRequest(id, dialOf(settings.approvalLevel, settings.halted));
    if (!words) return null;
    return {
      ...words,
      confirmLabel: "Approve install",
      cancelLabel: "Decline",
      run: () => {
        if (installer.approve(id)) toast(`${name} · install approved`);
      },
      dismiss: () => {
        if (installer.decline(id)) toast(`${name} · install not approved`);
      },
    };
  };

  const onUpdate = async (row: InstallerCatalogRow): Promise<Pending | null> => {
    const settings = autonomy.getSnapshot();
    const dial: AutonomyDial = dialOf(settings.approvalLevel, settings.halted);
    const first = await catalogState.update(row.id, dial);
    const outcome = updateOutcome(first, row.name);
    if (outcome.kind === "consent") {
      const words = consentWording(row, dial);
      return {
        ...words,
        confirmLabel: "Update",
        run: () => {
          void catalogState.update(row.id, dial, { granted: true }).then((result) => {
            const done = updateOutcome(result, row.name);
            if (done.kind === "started") toast.success(done.text);
            else toast.error(done.text);
          });
        },
      };
    }
    if (outcome.kind === "started") toast.success(outcome.text);
    else toast.error(outcome.text);
    return null;
  };

  return (
    <InstallerFitView
      scope={scope}
      title={title ?? TITLES[scope]}
      state={catalogState}
      now={Math.max(clock, catalogState.catalog?.generatedAt ?? 0)}
      lookups={lookups}
      isBusy={(_row, target) =>
        target?.via === "installer"
          ? installerState.jobs.some((j) => j.pkg === target.id && isInstallerJobActive(j.phase))
          : target?.via === "models"
            ? modelsState.jobs.some((j) => j.modelId === target.id && isModelJobActive(j.phase))
            : false
      }
      onInstall={(row, target, opts) => {
        if (target.via === "installer") {
          const job = opts?.consent
            ? installer.enqueue(target.id, "install", { consent: true })
            : installer.enqueue(target.id, "install");
          if (!job) {
            toast.error(`${row.name} is not in the installer list yet`);
            return null;
          }
          toast(`${row.name} · install queued`);
          return installer
            .whenSettled(job.id)
            .then((settled) => (settled ? waitingConsent(settled.id, row.name) : null));
        }
        models.install(target.id);
        toast(`${row.name} · download started`);
        return null;
      }}
      onUpdate={onUpdate}
      onRepair={(id, action) => {
        const job = installer.enqueue(id, action);
        if (job) toast(`${id} · ${action} queued`);
        else
          toast.error(
            `${id} cannot be ${action === "install" ? "installed" : "repaired"} from here yet`,
          );
      }}
      onRefresh={async () => {
        toast(refreshOutcomeText(await catalogState.refreshList()));
      }}
      onRetry={() => void catalogState.load()}
    />
  );
}
