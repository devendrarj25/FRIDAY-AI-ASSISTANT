/**
 * One toolkit opened over the Tools page: a wide sheet on the right, so the list stays where it was. The header says
 * what it is, whether it works and what to do when it does not; the sections below hold its actions, the Test box, its
 * runs, code, versions, settings and facts. Closing it returns the focus to the button that opened it.
 */
import { useState, type ReactNode } from "react";
import {
  Download,
  ExternalLink,
  FlaskConical,
  Loader2,
  MessageSquare,
  Pin,
  PinOff,
  ShieldQuestion,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { SectionTabs, StatusPill, type SectionTab } from "@/components/friday/ui";
import { CapabilityBadge, ResetBuiltinButton } from "@/components/friday/CapabilityBadge";
import {
  TOOL_DETAIL_SECTIONS,
  isToolDetailSection,
  type ToolDetailSection,
} from "@/lib/friday/tool-sections";
import { smallButton } from "./tool-button";
import {
  TOOLKIT_SETTING_FIELDS,
  healthPill,
  installTargets,
  pausedActions,
  statePill,
  type ToolActionView,
  type ToolHealth,
  type ToolMissing,
  type ToolReliability,
  type ToolkitView,
} from "./tool-model";
import { ToolAbout } from "./ToolAbout";
import { ToolActionsTable } from "./ToolActionsTable";
import { ToolCodePanel, type EditRequest } from "./ToolCodePanel";
import { ToolPackSettingsFields } from "./ToolPackSettingsFields";
import { ToolRunsList } from "./ToolRunsList";
import { ToolTestPanel } from "./ToolTestPanel";
import { ToolVersionsPanel } from "./ToolVersionsPanel";
import { ToolkitSettingsFields } from "./ToolkitSettingsFields";
import type { ToolLifecycle } from "./use-tool-lifecycle";
import type { ToolTest } from "./use-tool-test";

const SMALL = smallButton();

/** What is wrong with the tool and the steps that settle it, in place, not only in a toast. */
function Trouble({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="space-y-1.5 rounded-ctl border border-destructive/40 bg-destructive/5 p-2.5 text-meta"
    >
      {children}
    </div>
  );
}

export function ToolDetails({
  tool,
  section,
  onSection,
  onClose,
  supported,
  busy,
  pinned,
  onPin,
  runsVersion,
  highlight,
  onToggleAction,
  onToolkitSwitch,
  health,
  reliability,
  online = true,
  onInstall,
  onOpenInstallManager,
  onAsk,
  test,
  onTryAction,
  trying = null,
  lifecycle,
  unsavedCode,
  onUnsavedCode,
  onEdit,
  onReview,
  refresh,
}: {
  tool: ToolkitView;
  section: ToolDetailSection;
  onSection: (section: ToolDetailSection) => void;
  onClose: () => void;
  supported: boolean;
  /** One of this toolkit's switches is being saved. */
  busy: boolean;
  pinned: boolean;
  onPin: () => void;
  /** Rises when a run was journaled, so the run list re-reads. */
  runsVersion: number;
  highlight: string;
  onToggleAction: (action: ToolActionView, next: boolean) => void;
  onToolkitSwitch: () => void;
  /** What `toolpacks:health` says about this toolkit; undefined when the desktop app does not say. */
  health: ToolHealth | undefined;
  reliability: Record<string, ToolReliability>;
  online?: boolean;
  /** Installs a missing program through the Install Manager (asks first). */
  onInstall: (missing: ToolMissing) => void;
  onOpenInstallManager: (catalogId: string) => void;
  /** Opens chat with a question about this toolkit (or one action) in the box. */
  onAsk: (action?: ToolActionView) => void;
  test: ToolTest;
  /** Runs a safe action's example now, through the same gate as chat. */
  onTryAction?: ((action: ToolActionView) => void) | undefined;
  trying?: string | null;
  lifecycle: ToolLifecycle;
  unsavedCode: string | undefined;
  onUnsavedCode: (code: string | undefined) => void;
  onEdit: (request: EditRequest) => void;
  /** Opens the page where an approval is answered. */
  onReview: () => void;
  refresh: () => Promise<unknown>;
}) {
  // The button that opened the sheet: the focus goes back to it, or to the search when it is gone (a removed tool).
  const [opener] = useState(() =>
    typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null),
  );
  const own = tool.origin === "workspace";
  const check = tool.verification;
  const pill = healthPill(health, online);
  const targets = installTargets(health);
  const anyOn = tool.actions.some((a) => a.enabled);
  const paused = pausedActions(tool, reliability);
  const problem = lifecycle.problemOf(tool.id);
  const failed = !tool.draft && (tool.state === "failed" || tool.changedOnDisk);
  const testingAgain = lifecycle.working(tool.id, "test");
  const removing = lifecycle.working(tool.id, "remove");
  const removeAsked = lifecycle.removeAsked === tool.id;
  const tabs: SectionTab[] = TOOL_DETAIL_SECTIONS.filter(
    ({ key }) =>
      (key !== "versions" || own) &&
      (key !== "settings" || own || Boolean(TOOLKIT_SETTING_FIELDS[tool.id])),
  ).map(({ key, label }) => ({
    key,
    label,
    ...(key === "actions" ? { count: tool.actions.length } : {}),
    ...(key === "code" && unsavedCode !== undefined ? { dot: "not saved yet" } : {}),
  }));
  const shown = tabs.some((t) => t.key === section) ? section : "actions";

  return (
    <Sheet open onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        side="right"
        // Opaque: a long working panel stays readable, and its pinned column does not stand out, in light and in dark.
        className="flex w-full flex-col gap-0 bg-card! p-0 sm:max-w-3xl"
        onOpenAutoFocus={(event) => {
          const box = shown === "test" ? document.getElementById("tool-test-input") : null;
          if (!box) return;
          event.preventDefault();
          box.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const back =
            opener?.isConnected && opener !== document.body
              ? opener
              : document.querySelector<HTMLElement>('[aria-label="Search tools"]');
          back?.focus();
        }}
        onInteractOutside={(event) => {
          // A press on a toast (Retry, Open) is not a press on the page behind.
          const target = event.detail.originalEvent.target;
          if (target instanceof Element && target.closest("[data-sonner-toaster]"))
            event.preventDefault();
        }}
      >
        <div
          className="flex min-h-0 flex-1 flex-col"
          data-capability-row
          aria-label={`Details of ${tool.name}`}
          role="group"
        >
          <SheetHeader className="max-h-[55%] shrink-0 space-y-2 overflow-y-auto border-b border-primary/15 p-4 pr-12 text-left">
            <div className="flex flex-wrap items-center gap-2">
              <SheetTitle className="min-w-0 break-words font-display text-base text-primary glow-text">
                {tool.name}
              </SheetTitle>
              {tool.version ? (
                <span className="font-mono text-note text-muted-foreground">v{tool.version}</span>
              ) : null}
              <StatusPill {...statePill(tool)} />
              {pill ? (
                <span title={pill.hint}>
                  <StatusPill label={pill.label} tone={pill.tone} />
                </span>
              ) : null}
              <CapabilityBadge status={tool.layer} origin={tool.origin} />
            </div>
            <SheetDescription className="break-words text-xs">{tool.summary}</SheetDescription>

            {failed ? (
              <Trouble>
                <p className="whitespace-pre-wrap break-words text-destructive">
                  {tool.changedOnDisk
                    ? tool.changedReason ||
                      "The files of this tool changed since its sandbox test, so it stays off until they pass."
                    : check?.error || "The sandbox test failed."}
                </p>
                {check?.steps.length ? (
                  <ol className="list-decimal space-y-0.5 pl-5 text-note text-muted-foreground">
                    {check.steps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                ) : null}
              </Trouble>
            ) : null}
            {tool.draft ? (
              <p role="status" className="flex flex-wrap items-center gap-2 text-meta text-warning">
                This tool has no code yet, so there is nothing to run.
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL}
                  onClick={() => onSection("code")}
                >
                  Write its code
                </Button>
              </p>
            ) : null}
            {tool.warnings.length ? (
              <Trouble>
                <p className="text-foreground">
                  Text in this tool reads like an instruction to FRIDAY, so she does not use the
                  tool on her own until you have read it:
                </p>
                <ul className="list-disc space-y-0.5 pl-5 text-note text-muted-foreground">
                  {tool.warnings.slice(0, 5).map((line) => (
                    <li key={line} className="break-words">
                      {line}
                    </li>
                  ))}
                </ul>
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL}
                  disabled={!supported || lifecycle.working(tool.id, "trust")}
                  onClick={() => lifecycle.trustText(tool)}
                >
                  I read it, let FRIDAY use the tool
                </Button>
              </Trouble>
            ) : null}
            {problem && problem !== check?.error ? (
              <Trouble>
                <p className="whitespace-pre-wrap break-words text-destructive">{problem}</p>
              </Trouble>
            ) : null}
            {removing ? (
              <p role="status" className="flex flex-wrap items-center gap-2 text-meta text-warning">
                <ShieldQuestion className="size-3.5" aria-hidden="true" />
                Removing it waits for your approval.
                <Button size="sm" variant="outline" className={SMALL} onClick={() => onReview()}>
                  Review
                </Button>
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant={anyOn || failed || tool.draft ? "outline" : "default"}
                className={smallButton(anyOn || failed || tool.draft ? "outline" : "default")}
                disabled={!supported || busy || (!anyOn && own && (failed || tool.draft))}
                title={
                  anyOn
                    ? "Turn off every action of this tool"
                    : own && (failed || tool.draft)
                      ? "It can be on once its sandbox test passes"
                      : "Turn on what may be on; the rest keeps its own switch below"
                }
                onClick={() => onToolkitSwitch()}
              >
                {busy ? <Loader2 className="size-3 animate-spin" /> : null}
                {anyOn ? "Turn off tool" : "Turn on tool"}
              </Button>
              {own ? (
                <Button
                  size="sm"
                  variant={failed ? "default" : "outline"}
                  className={smallButton(failed ? "default" : "outline")}
                  disabled={!supported || testingAgain || tool.draft}
                  title="Run the sandbox test of the installed copy again"
                  onClick={() => lifecycle.testAgain(tool)}
                >
                  {testingAgain ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <FlaskConical className="size-3" />
                  )}
                  Test again
                </Button>
              ) : null}
              {failed &&
              check?.catalogId &&
              !targets.some((m) => m.catalogId === check.catalogId) ? (
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL}
                  onClick={() =>
                    onInstall({ bin: "", catalogId: check.catalogId, name: check.catalogId })
                  }
                >
                  <Download className="size-3" />
                  Install {check.catalogId}
                </Button>
              ) : null}
              {targets.map((m) => (
                <span key={m.catalogId} className="flex items-center gap-1">
                  <Button
                    size="sm"
                    variant="default"
                    className={smallButton("default")}
                    title={`Install ${m.name} from its official source through the Install Manager`}
                    onClick={() => onInstall(m)}
                  >
                    <Download className="size-3" />
                    Install {m.name}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className={SMALL}
                    title={`Open ${m.name} in the Install Manager`}
                    onClick={() => onOpenInstallManager(m.catalogId)}
                  >
                    <ExternalLink className="size-3" />
                    Open Install Manager
                  </Button>
                </span>
              ))}
              {paused.length ? (
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL}
                  disabled={lifecycle.working(tool.id, "reset")}
                  title={`Paused after repeated failures: ${paused.map((a) => a.name).join(", ")}`}
                  onClick={() => lifecycle.resetPause(tool)}
                >
                  Clear the pause
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                className={SMALL}
                title="Open chat with a question about this tool in the box"
                onClick={() => onAsk()}
              >
                <MessageSquare className="size-3" />
                Ask FRIDAY
              </Button>
              <Button size="sm" variant="ghost" className={SMALL} onClick={() => onPin()}>
                {pinned ? <PinOff className="size-3" /> : <Pin className="size-3" />}
                {pinned ? "Unpin tool" : "Pin tool"}
              </Button>
              <ResetBuiltinButton
                id={tool.id}
                name={tool.name}
                status={tool.layer}
                refresh={refresh}
                disabled={busy}
              />
              {own && !removing ? (
                <span className="ml-auto flex items-center gap-1">
                  <Button
                    size="sm"
                    variant={removeAsked ? "destructive" : "ghost"}
                    className={smallButton(removeAsked ? "destructive" : "ghost")}
                    disabled={!supported}
                    title="Delete this added tool from your FRIDAY folder"
                    onClick={() => lifecycle.remove(tool)}
                  >
                    <Trash2 className="size-3" />
                    {removeAsked ? "Confirm remove" : "Remove tool"}
                  </Button>
                  {removeAsked ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className={SMALL}
                      onClick={() => lifecycle.cancelRemove()}
                    >
                      Cancel
                    </Button>
                  ) : null}
                </span>
              ) : null}
            </div>
          </SheetHeader>

          <div className="shrink-0 px-4 pt-2">
            <SectionTabs
              label={`Sections of ${tool.name}`}
              idPrefix="tool-details"
              tabs={tabs}
              value={shown}
              onChange={(key) => {
                if (isToolDetailSection(key)) onSection(key);
              }}
            />
          </div>
          <div
            role="tabpanel"
            id="tool-details-panel"
            aria-labelledby={`tool-details-tab-${shown}`}
            className="min-h-0 flex-1 overflow-y-auto p-4"
          >
            {shown === "actions" ? (
              <ToolActionsTable
                key={tool.id}
                tool={tool}
                busy={busy || !supported}
                health={health}
                reliability={reliability}
                highlight={highlight}
                trying={trying}
                testing={test.running !== null}
                resetting={lifecycle.working(tool.id, "reset")}
                onToggleAction={onToggleAction}
                onTestAction={(a) => {
                  test.pick(tool.id, a.name);
                  onSection("test");
                  // The button pressed goes away with its section: the keyboard moves to the arguments.
                  window.setTimeout(() => document.getElementById("tool-test-input")?.focus(), 0);
                }}
                onTryAction={onTryAction}
                onResetPause={() => lifecycle.resetPause(tool)}
              />
            ) : null}
            {shown === "test" ? <ToolTestPanel test={test} supported={supported} /> : null}
            {shown === "runs" ? (
              <ToolRunsList key={tool.id} toolId={tool.id} runsVersion={runsVersion} />
            ) : null}
            {shown === "code" ? (
              <ToolCodePanel
                key={tool.id}
                tool={tool}
                supported={supported}
                lifecycle={lifecycle}
                unsaved={unsavedCode}
                onUnsaved={onUnsavedCode}
                onEdit={onEdit}
                refresh={refresh}
              />
            ) : null}
            {shown === "versions" ? (
              <ToolVersionsPanel
                key={tool.id}
                tool={tool}
                supported={supported}
                lifecycle={lifecycle}
              />
            ) : null}
            {shown === "settings" ? (
              <div className="text-meta">
                {own ? (
                  <ToolPackSettingsFields key={tool.id} toolId={tool.id} name={tool.name} />
                ) : (
                  <ToolkitSettingsFields toolkitId={tool.id} name={tool.name} />
                )}
              </div>
            ) : null}
            {shown === "about" ? <ToolAbout tool={tool} /> : null}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
