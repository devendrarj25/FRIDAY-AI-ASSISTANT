/** The Logs page: the live log, the calls behind the window, and the log files on disk. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowLeftRight,
  Copy,
  Files,
  FolderOpen,
  MoreHorizontal,
  Pause,
  Play,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { ErrorState } from "@/components/friday/PageStates";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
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
import { askConfirm } from "@/lib/friday/ask-owner";
import { formatBytes } from "@/lib/friday/attachments";
import { copyText } from "@/lib/friday/clipboard";
import { revealWorkspaceFolder, telemetryClear } from "@/lib/friday/desktop";
import {
  filterCalls,
  lineText,
  summarizeLogErrors,
  type CallFilter,
  type LogLine,
} from "@/lib/friday/log-stream";
import { formatLogsExtra, publishLogsSession, registerLogsAsk } from "@/lib/friday/logs-awareness";
import { LOGS_ADDRESS, type LogFilter } from "@/lib/friday/logs-sections";
import { usePageLink } from "@/lib/friday/use-page-section";
import { CallsSection } from "./CallsSection";
import { FilesSection } from "./FilesSection";
import { LineDetails } from "./LineDetails";
import { LiveSection } from "./LiveSection";
import { useLiveFilter } from "./use-live-filter";
import { useLogs } from "./use-logs";

const ICONS = { live: Activity, calls: ArrowLeftRight, files: Files };

export function LogsPage() {
  const logs = useLogs();
  const { desktop, lines, calls, files, logFile, loading, error, busy, reload } = logs;
  const [link, go] = usePageLink(LOGS_ADDRESS);
  const section = link.section ?? LOGS_ADDRESS.defaultSection;
  const level: LogFilter = link.status ?? "all";
  const now = useNow();
  const [follow, setFollow] = useState(true);
  const [callFilter, setCallFilter] = useState<CallFilter>("all");
  const filter = useLiveFilter(lines, level);
  const searchRef = useRef<HTMLInputElement>(null);
  const { ask, place, asked } = usePageAsk("logs", formatLogsExtra);

  useEffect(() => {
    registerLogsAsk(ask);
    return () => registerLogsAsk(null);
  }, [ask]);
  useEffect(() => {
    publishLogsSession({
      desktop,
      file: logFile,
      follow,
      lines,
      ipc: calls,
      lastErrors: summarizeLogErrors(lines),
    });
  }, [desktop, logFile, follow, lines, calls]);

  const counts = useMemo(
    () => ({
      error: lines.filter((line) => line.level === "error").length,
      warn: lines.filter((line) => line.level === "warn").length,
      failed: filterCalls(calls, "failed", "").length,
      slow: filterCalls(calls, "slow", "").length,
      bytes: files.reduce((sum, file) => sum + file.size, 0),
    }),
    [lines, calls, files],
  );
  const newest = lines.reduce<number | null>(
    (at, line) => (line.atMs && (at === null || line.atMs > at) ? line.atMs : at),
    null,
  );
  const open = section === "live" ? lines.find((line) => line.id === link.item) : undefined;
  const known = desktop && !loading && !error;
  const count = (value: number) => (known ? value : null);

  const showLevel = (status: LogFilter) => {
    // The tile's number counts the whole log, so what narrows the list goes with the press.
    filter.setQuery("");
    filter.setSource("all");
    go({ section: "live", status });
  };
  const showCalls = (next: CallFilter) => {
    setCallFilter(next);
    go({ section: "calls" });
  };
  const copy = useCallback(async (text: string, what: string) => {
    if (await copyText(text)) toast.success(`${what} copied.`);
    else toast.error("Copying was blocked. Click in the window and try again.");
  }, []);
  const refresh = async () => {
    if (await reload()) toast.success("Logs read again.");
    else toast.error("The logs could not be read.");
  };
  const openFolder = async () => {
    if (!(await revealWorkspaceFolder("logs")))
      toast.error("The logs folder could not be opened. It may not exist yet.");
  };
  const clear = async () => {
    const yes = await askConfirm({
      title: "Clear the live log?",
      lines: [
        `${lines.length} lines go from this page and from what FRIDAY sees here.`,
        "The files in the logs folder stay on disk.",
      ],
      confirmLabel: "Clear the live log",
      destructive: true,
    });
    if (!yes) return;
    if ((await telemetryClear()).ok) toast.success("The live log is empty. The files stay.");
    else toast.error("The live log could not be cleared.");
    await reload();
  };
  const askAbout = (line: LogLine) => {
    go({ section: "live", status: link.status });
    ask(`Explain this line from the logs and say what to do about it: ${lineText(line)}`);
  };

  return (
    <AppShell
      title="Logs"
      subtitle="What FRIDAY did, what failed, and the files that keep it"
      live={{ at: newest, everyMs: 60_000, verb: "last entry", offline: !desktop }}
      actions={
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={follow}
            title={follow ? "The list stays where you scroll" : "Always show the newest line"}
            onClick={() => setFollow((on) => !on)}
          >
            {follow ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
            {follow ? "Pause follow" : "Follow"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!filter.shown.length}
            title={
              filter.shown.length
                ? `Copy the ${filter.shown.length} lines the filters show`
                : "No line to copy"
            }
            onClick={() =>
              copy(
                filter.shown.map(lineText).join("\n"),
                `${filter.shown.length} ${filter.shown.length === 1 ? "line" : "lines"}`,
              )
            }
          >
            <Copy className="size-3.5" /> Copy
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !desktop}
            title={desktop ? "Read everything again" : "The logs are in the desktop app"}
            onClick={() => refresh()}
          >
            <RefreshCw className={`size-4 ${busy ? "animate-spin" : ""}`} /> Refresh
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="ghost">
                <MoreHorizontal className="size-3.5" /> More
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={!desktop} onSelect={() => void openFolder()}>
                <FolderOpen className="size-3.5" /> Open the logs folder
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!desktop || !lines.length} onSelect={() => void clear()}>
                <Trash2 className="size-3.5" /> Clear the live log
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      }
    >
      <div className="mb-3">
        <SummaryTiles
          label="Logs at a glance"
          tiles={[
            {
              key: "errors",
              label: "Errors",
              value: count(counts.error),
              state: counts.error ? "in the live log" : "none in the live log",
              tone: counts.error ? "destructive" : "muted",
              on: section === "live" && level === "error",
              does: "Show the errors",
              onPress: () => showLevel("error"),
            },
            {
              key: "warnings",
              label: "Warnings",
              value: count(counts.warn),
              state: counts.warn ? "in the live log" : "none in the live log",
              tone: counts.warn ? "warning" : "muted",
              on: section === "live" && level === "warn",
              does: "Show the warnings",
              onPress: () => showLevel("warn"),
            },
            {
              key: "lines",
              label: "Lines",
              value: count(lines.length),
              state: "of the last 300",
              tone: "primary",
              on: section === "live" && level === "all",
              does: "Show the whole live log",
              onPress: () => showLevel("all"),
            },
            {
              key: "failed",
              label: "Failed calls",
              value: count(counts.failed),
              state: `of the last ${calls.length}`,
              tone: counts.failed ? "destructive" : "muted",
              on: section === "calls" && callFilter === "failed",
              does: "Show the failed calls",
              onPress: () => showCalls("failed"),
            },
            {
              key: "slow",
              label: "Slow calls",
              value: count(counts.slow),
              state: `of the last ${calls.length}`,
              tone: counts.slow ? "warning" : "muted",
              on: section === "calls" && callFilter === "slow",
              does: "Show the slow calls",
              onPress: () => showCalls("slow"),
            },
            {
              key: "files",
              label: "Files",
              value: count(files.length),
              state: `${formatBytes(counts.bytes)} on disk`,
              tone: "accent",
              on: section === "files",
              does: "Show the log files",
              onPress: () => go({ section: "files" }),
            },
          ]}
        />
      </div>
      <SectionPageTabs
        address={LOGS_ADDRESS}
        icons={ICONS}
        value={section}
        onChange={(next) => go({ section: next })}
        badges={
          known
            ? {
                live: { count: lines.length },
                calls: { count: calls.length },
                files: { count: files.length },
              }
            : {}
        }
        label="Sections of Logs"
      />
      <SectionPanel address={LOGS_ADDRESS} value={section} className="mt-3 space-y-4">
        {!desktop ? (
          <EmptyState
            title="Logs are in the desktop app"
            hint="Open FRIDAY on your PC to see what she did, what failed and the files that keep it."
          />
        ) : loading ? (
          <LoadingState label="Reading the live log…" rows={6} />
        ) : error ? (
          <ErrorState
            title="The logs could not be read"
            error={error}
            onRetry={() => void reload()}
          />
        ) : section === "live" ? (
          <LiveSection
            lines={lines}
            filter={filter}
            level={level}
            onLevel={(status) => go({ section: "live", status })}
            follow={follow}
            file={logFile}
            searchRef={searchRef}
            openId={link.item}
            onOpen={(line) => go({ section: "live", status: link.status, item: line.id })}
          />
        ) : section === "calls" ? (
          <CallsSection calls={calls} filter={callFilter} onFilter={setCallFilter} />
        ) : (
          <FilesSection
            logs={logs}
            rel={link.item}
            now={now}
            onOpen={(rel) => go({ section: "files", item: rel })}
            onCopy={(text, what) => void copy(text, what)}
            onFolder={() => void openFolder()}
          />
        )}
        <div ref={place}>
          <AskFridayPanel
            key={asked}
            open={asked > 0}
            page="logs"
            about="FRIDAY can see the live log, its last errors and where the file is. Ask what failed and why, or tell her to find warnings."
            placeholder="Find the errors in the logs"
            extra={formatLogsExtra}
            shape={(text) => (/log/i.test(text) ? text : `${text} in the logs`)}
          />
        </div>
      </SectionPanel>
      {open ? (
        <LineDetails
          line={open}
          lines={lines}
          onCopy={(text, what) => void copy(text, what)}
          onAsk={askAbout}
          onSource={(source) => {
            filter.setSource(source);
            go({ section: "live", status: link.status });
          }}
          onClose={() => go({ section: "live", status: link.status })}
        />
      ) : null}
    </AppShell>
  );
}
