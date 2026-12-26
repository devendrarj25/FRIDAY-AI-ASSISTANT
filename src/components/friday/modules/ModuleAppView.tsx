/**
 * A module opened as the small app it is, over the full width of the page: its form on the left, its report on the
 * right, and what it saved for the owner below. Something that changes files is looked at first and done on his word.
 */
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  ClipboardList,
  Copy,
  Download,
  Info,
  Loader2,
  PanelRight,
  ToggleRight,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, FilterTabs, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import type { CapabilityView } from "@/components/friday/capability/capability-model";
import { copyText } from "@/lib/friday/clipboard";
import { desktopApi } from "@/lib/friday/desktop";
import { statePill } from "../tools/tool-model";
import { fileName, formsOf, reportMarkdown } from "./module-app-model";
import { ModuleIcon } from "./module-icon";
import { ModuleForm, type ModulePick } from "./ModuleForm";
import { ModuleReport } from "./ModuleReport";
import { SavedData } from "./SavedData";
import { saveTextFile } from "./save-text-file";
import type { ModulesPage } from "./use-module-apps";
import { useModuleApp, type OpenModule } from "./use-module-app";

const SMALL = "h-7 px-2 text-note";
const pick: ModulePick = async (kind) =>
  (await desktopApi()?.pickModulePlace?.(kind))?.path ?? null;

function Result({ open, title, page }: { open: OpenModule; title: string; page: ModulesPage }) {
  const { result, running } = open;
  if (!result)
    return (
      <EmptyState
        icon={PanelRight}
        title={running ? "Working…" : "The report shows here"}
        hint={
          running
            ? "Something that changes files or runs a program waits for your yes first."
            : "Fill in the form and press its button."
        }
      />
    );
  const { answer, act, at, next } = result;
  const views = answer.views ?? [];
  const text = () => reportMarkdown(`${title}: ${act.title}`, views);
  const copy = async () => {
    if (await copyText(text())) toast.success("Report copied.");
    else toast.error("The report could not be copied.");
  };
  const need = answer.needsInstall;
  return (
    <div className="space-y-3" aria-busy={running !== null}>
      <div className="flex flex-wrap items-center gap-2 text-note text-muted-foreground">
        <StatusPill
          label={answer.ok ? "ready" : answer.denied ? "you said no" : "failed"}
          tone={answer.ok ? "accent" : answer.denied ? "muted" : "destructive"}
        />
        {answer.private ? (
          <span title="This stays on this screen. No cloud model, voice or log gets it.">
            <StatusPill label="private" tone="muted" />
          </span>
        ) : null}
        <span className="text-foreground">{act.title}</span>
        {answer.ms !== undefined ? <span className="font-mono">{answer.ms} ms</span> : null}
        <span>{new Date(at).toLocaleTimeString()}</span>
        <span className="ml-auto flex flex-wrap items-center gap-1">
          {answer.ok && views.length ? (
            <>
              <Button size="sm" variant="outline" className={SMALL} onClick={() => void copy()}>
                <Copy className="size-3" />
                Copy
              </Button>
              <Button
                size="sm"
                variant="outline"
                className={SMALL}
                onClick={() => {
                  const file = fileName(`${title} ${act.title}`, "md");
                  saveTextFile(file, text(), "text/markdown");
                  toast.success(`Report saved as ${file}.`);
                }}
              >
                <Download className="size-3" />
                Export report
              </Button>
            </>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            className={SMALL}
            disabled={running !== null}
            onClick={open.clearResult}
          >
            <X className="size-3" />
            Clear report
          </Button>
        </span>
      </div>
      {answer.folder ? (
        <p className="break-all text-note text-muted-foreground">In {answer.folder}</p>
      ) : null}
      {next ? (
        <div className="flex flex-wrap items-center gap-2 rounded-ctl border border-warning/40 bg-warning/5 px-3 py-2 text-meta">
          <span className="min-w-[12rem] flex-1 text-foreground">
            Nothing has changed yet. {next.act.summary || `${next.act.title} does it.`}
          </span>
          <Button
            size="sm"
            className="h-8"
            disabled={running !== null}
            title="Runs with exactly the values of this report, and asks you first"
            onClick={() => void open.goOn()}
          >
            {running === next.act.name ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Check className="size-4" />
            )}
            {next.act.title}
          </Button>
        </div>
      ) : null}
      {answer.ok ? (
        views.length ? (
          <ModuleReport views={views} busy={running !== null} />
        ) : (
          <p className="text-meta text-muted-foreground">Done. It has nothing to show.</p>
        )
      ) : (
        <div role="alert" className="space-y-2 text-meta">
          <p className="whitespace-pre-wrap break-words text-destructive">
            {answer.error || "It did not work."}
          </p>
          {need?.catalogId ? (
            <Button
              size="sm"
              onClick={() =>
                page.install({
                  bin: need.bin ?? "",
                  catalogId: need.catalogId!,
                  name: need.name || need.catalogId!,
                })
              }
            >
              <Download className="size-4" />
              Install {need.name || need.catalogId}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}

export function ModuleAppView({ row, page }: { row: CapabilityView; page: ModulesPage }) {
  const open = useModuleApp(row.id, page.runsVersion, page.runsChanged);
  const [chosen, setChosen] = useState("");
  const listed = page.extra.listing.get(row.id);
  const title = open.app?.title || page.extra.nameOf(row.id);
  const on = row.actions.some((action) => action.enabled);
  const busy = page.switches.busyIds.has(row.id);
  const head = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => head.current?.focus({ preventScroll: true }), []);

  const { app } = open;
  const forms = app ? formsOf(app) : [];
  const form = forms.find(({ act }) => act.name === chosen) ?? forms[0];
  const kept = Object.values(app?.data ?? {}).reduce((sum, one) => sum + one.rows.length, 0);
  return (
    <div className="space-y-3">
      <header className="hud-tile flex flex-wrap items-center gap-x-3 gap-y-2 rounded-surface px-3 py-2">
        <Button size="sm" variant="outline" className="h-8" onClick={page.extra.closeApp}>
          <ArrowLeft className="size-4" />
          All modules
        </Button>
        <ModuleIcon name={listed?.icon} className="size-5 shrink-0 text-primary" />
        <div className="min-w-[12rem] flex-1">
          <h2
            ref={head}
            tabIndex={-1}
            className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground focus-visible:outline-none"
          >
            {title}
            <StatusPill {...statePill(row)} />
          </h2>
          <p className="break-words text-note text-muted-foreground">
            {app?.summary || row.summary}
          </p>
        </div>
        <Button size="sm" variant="outline" className="h-8" onClick={() => page.openItem(row.id)}>
          <Info className="size-4" />
          Details
        </Button>
      </header>

      {!on ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 rounded-ctl border border-warning/40 bg-warning/5 px-3 py-2 text-meta"
        >
          <span className="min-w-[12rem] flex-1 text-foreground">
            {row.changedOnDisk
              ? row.changedReason || "Its files changed, so it stays off until its check passes."
              : "This module is off. Turn it on to use it here, in chat and by voice."}
          </span>
          <Button
            size="sm"
            className="h-8"
            disabled={busy || row.changedOnDisk || row.draft || !row.runnable}
            onClick={() => page.switches.onToolkitSwitch(row)}
          >
            {busy ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <ToggleRight className="size-4" />
            )}
            Turn on
          </Button>
        </div>
      ) : null}

      {open.error && !app ? (
        <ErrorState
          title={`${title} could not be opened`}
          error={open.error}
          onRetry={() => void open.load()}
        />
      ) : !app ? (
        <LoadingState label={`Opening ${title}…`} rows={4} />
      ) : (
        <>
          <div className="grid items-start gap-3 lg:grid-cols-[minmax(18rem,2fr)_minmax(0,3fr)]">
            <HudPanel title={form?.form.title || title} icon={ClipboardList}>
              <div className="space-y-3">
                {forms.length > 1 && form ? (
                  <FilterTabs
                    value={form.act.name}
                    onChange={setChosen}
                    tabs={forms.map(({ act }) => ({ key: act.name, label: act.title }))}
                  />
                ) : null}
                {form ? (
                  <>
                    <ModuleForm
                      key={form.act.name}
                      view={form.form}
                      busy={open.running !== null}
                      disabled={!on}
                      onPick={pick}
                      onSubmit={(_action, args) => void open.submit(form, args)}
                    />
                    {form.preview || form.act.risk !== "safe" ? (
                      <p className="text-note text-muted-foreground">
                        {form.preview
                          ? `${form.preview.title} only looks. ${form.act.title} comes after it and asks you first.`
                          : "This changes something on your PC, so FRIDAY asks you first."}
                      </p>
                    ) : null}
                  </>
                ) : (
                  <EmptyState icon={ClipboardList} title="This module has nothing to fill in" />
                )}
              </div>
            </HudPanel>
            <HudPanel title="Report" icon={PanelRight}>
              <Result open={open} title={title} page={page} />
            </HudPanel>
          </div>
          {Object.keys(app.data ?? {}).length ? (
            <HudPanel
              title="Saved data"
              hint={`${kept} ${kept === 1 ? "record" : "records"}, kept on this PC`}
            >
              <SavedData app={app} title={title} open={open} ask={page.ask} />
            </HudPanel>
          ) : null}
        </>
      )}
    </div>
  );
}
