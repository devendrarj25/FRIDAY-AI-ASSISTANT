/**
 * Details of one item of a capability page: whether it works and what to do when it does not, then its tabs. The first
 * tab and the tabs of its kind come from the page's config; Test, Runs, Code, Versions, Settings and About are the same
 * for every kind.
 */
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
import { StatusPill, type SectionTab } from "@/components/friday/ui";
import { CapabilityBadge, ResetBuiltinButton } from "@/components/friday/CapabilityBadge";
import { SMALL_BUTTON } from "../tools/tool-button";
import { healthPill, installTargets, pausedActions, statePill } from "../tools/tool-model";
import { AboutPanel } from "./AboutPanel";
import type { CapabilityConfig, Page } from "./capability-config";
import type { CapabilityView } from "./capability-model";
import { CodePanel } from "./CodePanel";
import { DetailsSheet, Trouble } from "./DetailsSheet";
import { OverviewPanel } from "./OverviewPanel";
import { PackSettingsFields } from "./PackSettingsFields";
import { RunsList } from "./RunsList";
import { TestPanel } from "./TestPanel";
import { VersionsPanel } from "./VersionsPanel";

export function CapabilityDetails<X>({
  row,
  page,
  config,
}: {
  row: CapabilityView;
  page: Page<X>;
  config: CapabilityConfig<X>;
}) {
  const { words, details = {} } = config;
  const { supported, lifecycle, test } = page;
  const own = row.origin === "workspace";
  const check = row.verification;
  const busy = page.switches.bulkBusy !== null || page.switches.busyIds.has(row.id);
  const pinned = page.pinned.has(row.id);
  const health = page.health[row.id];
  const pill = healthPill(health, page.online);
  const targets = installTargets(health);
  const anyOn = row.actions.some((a) => a.enabled);
  const paused = pausedActions(row, page.reliability);
  const problem = lifecycle.problemOf(row.id);
  const failed = !row.draft && (row.state === "failed" || row.changedOnDisk);
  const testingAgain = lifecycle.working(row.id, "test");
  const removing = lifecycle.working(row.id, "remove");
  const removeAsked = lifecycle.removeAsked === row.id;
  const unsaved = page.unsaved[row.id];

  const kindTab = (key: string) => details.tabs?.find((tab) => tab.key === key);
  const shipped = own ? undefined : details.settings?.(row, page);
  const tabs: SectionTab[] = config.address.details
    .filter(({ key }) => {
      const tab = kindTab(key);
      if (tab) return tab.show?.(row, page) ?? true;
      if (key === "versions") return own;
      if (key === "settings") return own || Boolean(shipped);
      return true;
    })
    .map(({ key, label }) => {
      const count = kindTab(key)?.count?.(row);
      return {
        key,
        label,
        ...(count !== undefined ? { count } : {}),
        ...(key === "code" && unsaved ? { dot: "not saved yet" } : {}),
      };
    });
  const wanted = page.open?.section ?? "";
  const shown = tabs.some((t) => t.key === wanted) ? wanted : tabs[0]!.key;
  const openAt = page.setDetail;

  const body = () => {
    const tab = kindTab(shown);
    if (tab) return tab.render(row, page);
    switch (shown) {
      case "test":
        return config.test?.(page, row) ?? <TestPanel test={test} supported={supported} />;
      case "runs":
        return (
          <RunsList
            key={row.id}
            id={row.id}
            runsVersion={page.runsVersion}
            actionOf={config.actionWords && ((action) => config.actionWords!(action, page))}
          />
        );
      case "code":
        return (
          <CodePanel
            key={row.id}
            row={row}
            kind={config.kind}
            supported={supported}
            lifecycle={lifecycle}
            unsaved={unsaved}
            onUnsaved={(edits) => page.setUnsaved(row.id, edits)}
            onEdit={config.edit ? page.startEdit : undefined}
            refresh={page.refresh}
          />
        );
      case "versions":
        return <VersionsPanel key={row.id} row={row} supported={supported} lifecycle={lifecycle} />;
      case "settings":
        return (
          <div className="text-meta">
            {own ? <PackSettingsFields key={row.id} id={row.id} name={row.name} /> : shipped}
          </div>
        );
      case "about":
        return <AboutPanel row={row} mayDo={details.mayDo?.(row, page)} />;
      default:
        return (
          details.overview?.(row, page) ?? (
            <OverviewPanel row={row} onAsk={(phrase) => page.askWords(phrase)} />
          )
        );
    }
  };

  return (
    <DetailsSheet
      title={row.name}
      version={row.version}
      summary={row.summary}
      idPrefix={`${words.one}-details`}
      focusId={shown === "test" ? "tool-test-input" : undefined}
      backTo={`[aria-label="Search ${words.many}"]`}
      tabs={tabs}
      value={shown}
      onTab={openAt}
      onClose={page.close}
      badges={
        <>
          <StatusPill {...statePill(row)} />
          {pill ? (
            <span title={pill.hint}>
              <StatusPill label={pill.label} tone={pill.tone} />
            </span>
          ) : null}
          <CapabilityBadge status={row.layer} origin={row.origin} />
        </>
      }
      header={
        <>
          {failed ? (
            <Trouble>
              <p className="whitespace-pre-wrap break-words text-destructive">
                {row.changedOnDisk
                  ? row.changedReason ||
                    `The files of this ${words.one} changed since its sandbox test, so it stays off until they pass.`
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
          {row.draft ? (
            <p role="status" className="flex flex-wrap items-center gap-2 text-meta text-warning">
              This {words.one} has no code yet, so there is nothing to run.
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                onClick={() => openAt("code")}
              >
                Write its code
              </Button>
            </p>
          ) : null}
          {row.warnings.length ? (
            <Trouble>
              <p className="text-foreground">
                Text in this {words.one} reads like an instruction to FRIDAY, so she does not use it
                on her own until you have read it:
              </p>
              <ul className="list-disc space-y-0.5 pl-5 text-note text-muted-foreground">
                {row.warnings.slice(0, 5).map((line) => (
                  <li key={line} className="break-words">
                    {line}
                  </li>
                ))}
              </ul>
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={!supported || lifecycle.working(row.id, "trust")}
                onClick={() => lifecycle.trustText(row)}
              >
                I read it, let FRIDAY use the {words.one}
              </Button>
            </Trouble>
          ) : null}
          {own && !check && !row.draft && !row.changedOnDisk ? (
            <p role="status" className="text-meta text-warning">
              This {words.one} was not tested on this PC yet. Test it, or turn it on yourself.
            </p>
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
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                onClick={() => page.review()}
              >
                Review
              </Button>
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant={anyOn || failed || row.draft ? "outline" : "default"}
              className={SMALL_BUTTON}
              disabled={!supported || busy || (!anyOn && own && (failed || row.draft))}
              title={
                anyOn
                  ? words.part === words.unit
                    ? "Turn it off"
                    : `Turn off every ${words.part} of this ${words.one}`
                  : own && (failed || row.draft)
                    ? "It can be on once its sandbox test passes"
                    : words.part === words.unit
                      ? "Turn it on"
                      : "Turn on what may be on; the rest keeps its own switch below"
              }
              onClick={() => page.switches.onToolkitSwitch(row)}
            >
              {busy ? <Loader2 className="size-3 animate-spin" /> : null}
              {anyOn ? `Turn off ${words.one}` : `Turn on ${words.one}`}
            </Button>
            {own ? (
              <Button
                size="sm"
                variant={failed ? "default" : "outline"}
                className={SMALL_BUTTON}
                disabled={!supported || testingAgain || row.draft}
                title="Run the sandbox test of the installed copy again"
                onClick={() => lifecycle.testAgain(row)}
              >
                {testingAgain ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <FlaskConical className="size-3" />
                )}
                Test again
              </Button>
            ) : null}
            {failed && check?.catalogId && !targets.some((m) => m.catalogId === check.catalogId) ? (
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                onClick={() =>
                  page.install({ bin: "", catalogId: check.catalogId, name: check.catalogId })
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
                  className={SMALL_BUTTON}
                  title={`Install ${m.name} from its official source through the Install Manager`}
                  onClick={() => page.install(m)}
                >
                  <Download className="size-3" />
                  Install {m.name}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className={SMALL_BUTTON}
                  title={`Open ${m.name} in the Install Manager`}
                  onClick={() => page.openInstallManager(m.catalogId)}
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
                className={SMALL_BUTTON}
                disabled={lifecycle.working(row.id, "reset")}
                title={`Paused after repeated failures: ${paused.map((a) => a.name).join(", ")}`}
                onClick={() => lifecycle.resetPause(row)}
              >
                Clear the pause
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              title={`Open chat with a question about this ${words.one} in the box`}
              onClick={() => page.askFriday(row)}
            >
              <MessageSquare className="size-3" />
              Ask FRIDAY
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className={SMALL_BUTTON}
              onClick={() => page.pin(row)}
            >
              {pinned ? <PinOff className="size-3" /> : <Pin className="size-3" />}
              {pinned ? `Unpin ${words.one}` : `Pin ${words.one}`}
            </Button>
            {details.actions?.(row, page)}
            <ResetBuiltinButton
              id={row.id}
              name={row.name}
              status={row.layer}
              refresh={page.refresh}
              disabled={busy}
            />
            {own && !removing ? (
              <span className="ml-auto flex items-center gap-1">
                <Button
                  size="sm"
                  variant={removeAsked ? "destructive" : "ghost"}
                  className={SMALL_BUTTON}
                  disabled={!supported}
                  title={`Delete this added ${words.one} from your FRIDAY folder`}
                  onClick={() => lifecycle.remove(row)}
                >
                  <Trash2 className="size-3" />
                  {removeAsked ? "Confirm remove" : `Remove ${words.one}`}
                </Button>
                {removeAsked ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className={SMALL_BUTTON}
                    onClick={() => lifecycle.cancelRemove()}
                  >
                    Cancel
                  </Button>
                ) : null}
              </span>
            ) : null}
          </div>
        </>
      }
    >
      {body()}
    </DetailsSheet>
  );
}
