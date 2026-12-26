/** Sandbox: projects whose commands run apart from FRIDAY, and an approved way from there into her own source. */
import {
  Boxes,
  History,
  Loader2,
  Package,
  RefreshCw,
  ShieldCheck,
  TerminalSquare,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { ErrorState } from "@/components/friday/PageStates";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { EmptyState } from "@/components/friday/ui";
import { fileDrafts } from "@/lib/friday/file-drafts";
import { formatSandboxExtra } from "@/lib/friday/sandbox-awareness";
import { SANDBOX_ADDRESS } from "@/lib/friday/sandbox-sections";
import { usePageLink } from "@/lib/friday/use-page-section";
import { SettleStrip, type SettleItem } from "../capability/SettleStrip";
import { SummaryTiles } from "../capability/SummaryTiles";
import { SandboxHistory } from "./SandboxHistory";
import { IsolationSection } from "./IsolationSection";
import { ProjectsSection } from "./ProjectsSection";
import { SandboxRuntimes } from "./SandboxRuntimes";
import { draftsOf, useSandbox } from "./use-sandbox";

const ICONS = {
  projects: Boxes,
  isolation: ShieldCheck,
  runtimes: Package,
  history: History,
};

export function SandboxPage() {
  const [link, go] = usePageLink(SANDBOX_ADDRESS);
  const section = link.section ?? SANDBOX_ADDRESS.defaultSection;
  const sandbox = useSandbox(link.item, (item) => go({ section: "projects", item }));
  const { projects, summary, engines, runtime, error } = sandbox;
  const setSection = (next: typeof section) =>
    go({ section: next, item: next === "projects" ? link.item : undefined });
  const ready = runtime?.tools.filter((tool) => tool.ok).length ?? 0;
  const needed = runtime?.tools.filter((tool) => tool.required && !tool.ok) ?? [];
  const runs = Object.keys(sandbox.running).length;
  const applied = summary?.applies.filter((row) => !row.rolledBackAt).length ?? 0;

  const settle: SettleItem[] = [
    ...projects.flatMap((project): SettleItem[] => {
      const files = fileDrafts.paths(draftsOf(project.id));
      return files.length && project.id !== sandbox.project?.id
        ? [
            {
              id: `draft:${project.id}`,
              text: `${project.name} has ${files.length} file(s) with text you did not save`,
              detail: files.join("\n"),
              tone: "warning",
              action: {
                label: "Open it",
                run: () => go({ section: "projects", item: project.id }),
              },
            },
          ]
        : [];
    }),
    ...(engines?.engines ?? [])
      .filter((engine) => engine.awaitingRestart)
      .map((engine): SettleItem => ({
        id: `restart:${engine.id}`,
        text: `${engine.label} is installed and waits for a Windows restart`,
        tone: "warning",
        action: { label: "Show", run: () => setSection("isolation") },
      })),
    ...needed.map((tool): SettleItem => ({
      id: `tool:${tool.id}`,
      text: `${tool.label} is not on this PC; most projects need it`,
      tone: "warning",
      action: {
        label: "Install",
        busy: sandbox.busy(`runtime:${tool.id}`),
        run: () => void sandbox.installRuntime(tool.id, tool.label),
      },
      why: () => setSection("runtimes"),
    })),
  ];

  return (
    <AppShell
      title="Sandbox"
      subtitle="Isolated development and testing, and approved upgrades of FRIDAY's own source"
      actions={
        <Button
          size="sm"
          variant="outline"
          disabled={!sandbox.desktop || sandbox.busy("reload")}
          onClick={() => sandbox.reload()}
        >
          {sandbox.busy("reload") ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <RefreshCw className="size-4" />
          )}
          Refresh
        </Button>
      }
    >
      <div className="space-y-3">
        <SummaryTiles
          label="Sandbox at a glance"
          tiles={[
            {
              key: "projects",
              label: "Projects",
              value: summary ? projects.length : null,
              state: runs ? `${runs} running now` : "none running",
              tone: runs ? "primary" : "muted",
              does: "Open Projects",
              onPress: () => setSection("projects"),
            },
            {
              key: "engine",
              label: "Isolation",
              value: engines ? engines.engines.filter((e) => e.ready).length : null,
              state: engines?.selected ? `taken now: ${engines.selected.label}` : "engines ready",
              tone: engines?.selected?.isolated ? "accent" : "muted",
              does: "Open Isolation",
              onPress: () => setSection("isolation"),
            },
            {
              key: "runtimes",
              label: "Runtimes",
              value: runtime ? ready : null,
              state: runtime ? `of ${runtime.tools.length} on this PC` : "",
              tone: needed.length ? "warning" : "muted",
              does: "Open Runtimes",
              onPress: () => setSection("runtimes"),
            },
            {
              key: "applied",
              label: "Applied upgrades",
              value: summary ? applied : null,
              state: applied ? "can be rolled back" : "none yet",
              tone: applied ? "accent" : "muted",
              does: "Open History",
              onPress: () => setSection("history"),
            },
          ]}
        />
        <SettleStrip items={settle} />
        <SectionPageTabs
          address={SANDBOX_ADDRESS}
          label="Sandbox sections"
          value={section}
          onChange={setSection}
          icons={ICONS}
          badges={{
            ...(summary ? { projects: { count: projects.length } } : {}),
            ...(needed.length
              ? { runtimes: { warning: `${needed.map((t) => t.label).join(", ")} missing` } }
              : {}),
          }}
        />
        <SectionPanel address={SANDBOX_ADDRESS} value={section}>
          {!sandbox.desktop ? (
            <EmptyState
              icon={TerminalSquare}
              title="The sandbox needs the FRIDAY desktop app"
              hint="It runs real commands and real installs on this PC. Open FRIDAY on your PC to use it."
            />
          ) : error ? (
            <ErrorState
              title="The sandbox could not be read"
              error={error}
              onRetry={() => void sandbox.refresh()}
            />
          ) : section === "projects" ? (
            <ProjectsSection sandbox={sandbox} open={(item) => go({ section: "projects", item })} />
          ) : section === "isolation" ? (
            <IsolationSection sandbox={sandbox} />
          ) : section === "runtimes" ? (
            <SandboxRuntimes sandbox={sandbox} />
          ) : (
            <SandboxHistory sandbox={sandbox} />
          )}
        </SectionPanel>
        <AskFridayPanel
          page="sandbox"
          about="FRIDAY sees the open project, its engine, the last command and its output. Ask what failed, or tell her to run the checks. Installs and changes to her own source still wait for you."
          placeholder="Why did that fail? · run the tests in the sandbox"
          extra={formatSandboxExtra}
          shape={(text) => (/sandbox/i.test(text) ? text : `${text} in the sandbox`)}
        />
      </div>
    </AppShell>
  );
}
