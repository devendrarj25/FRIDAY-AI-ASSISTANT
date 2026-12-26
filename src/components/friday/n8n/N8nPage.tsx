/** The n8n page: numbers that open what they count, what is wrong, and five sections. */
import { useEffect, useState } from "react";
import {
  History,
  LayoutTemplate,
  Loader2,
  Plug,
  RefreshCw,
  Settings2,
  Workflow,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { onVisibleSecond } from "@/lib/friday/frame-clock";
import { oldN8nState, type N8nFile } from "@/lib/friday/n8n-page";
import { N8N_ADDRESS } from "@/lib/friday/n8n-sections";
import { usePageSection } from "@/lib/friday/use-page-section";
import { SettleStrip } from "../capability/SettleStrip";
import { SummaryTiles } from "../capability/SummaryTiles";
import { ConnectionPanel } from "./ConnectionPanel";
import { n8nFacts } from "./n8n-words";
import { N8nApproval } from "./N8nApproval";
import { N8nRuns } from "./N8nRuns";
import { N8nWorkflows } from "./N8nWorkflows";
import { SettingsPanel } from "./SettingsPanel";
import { TemplatesPanel } from "./TemplatesPanel";
import { useN8n } from "./use-n8n";

const ICONS = {
  connection: Plug,
  workflows: Workflow,
  runs: History,
  templates: LayoutTemplate,
  settings: Settings2,
};

export function N8nPage() {
  const [section, setSection] = usePageSection(N8N_ADDRESS);
  const n8n = useN8n();
  const [old, setOld] = useState(oldN8nState);
  const [files, setFiles] = useState<N8nFile[]>([]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => onVisibleSecond((at) => setNow((was) => (at - was >= 30_000 ? at : was))), []);
  const { connector, connected, workflows, executions } = n8n;
  const failed = executions?.filter((run) => /error|crashed|failed/i.test(run.status)).length;
  const broken = connector?.configured === true && !connected && !n8n.loading && n8n.busy === null;

  return (
    <AppShell
      title="n8n Automation"
      subtitle="Your own n8n: see, run and add its workflows, or bring one over to FRIDAY"
      importStrip={false}
      actions={
        <Button
          size="sm"
          variant="outline"
          disabled={!n8n.supported || n8n.busy !== null}
          onClick={() => n8n.reload()}
        >
          {n8n.busy === "reload" ? (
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
          label="n8n at a glance"
          tiles={[
            {
              key: "connection",
              label: "Connection",
              value: n8n.loading ? null : connected ? "On" : "Off",
              state: connected
                ? connector?.account || "answers"
                : connector?.configured
                  ? "no answer"
                  : "not set up",
              tone: connected ? "accent" : connector?.configured ? "destructive" : "muted",
              does: "Open Connection",
              onPress: () => setSection("connection"),
            },
            {
              key: "workflows",
              label: "Workflows",
              value: workflows ? workflows.length : null,
              state: workflows
                ? `${workflows.filter((row) => row.active).length} on in n8n`
                : "connect first",
              tone: "primary",
              does: "Open Workflows",
              onPress: () => setSection("workflows"),
            },
            {
              key: "runs",
              label: "Runs",
              value: executions ? executions.length : null,
              state: executions ? (failed ? `${failed} failed` : "none failed") : "connect first",
              tone: failed ? "destructive" : "muted",
              does: "Open Runs",
              onPress: () => setSection("runs"),
            },
            {
              key: "exposed",
              label: "FRIDAY may use it",
              value: n8n.settings.exposeTools ? "Yes" : "No",
              state: n8n.settings.exposeTools ? "chat, agents, workflows" : "only this page",
              tone: n8n.settings.exposeTools ? "accent" : "muted",
              does: "Open Settings",
              onPress: () => setSection("settings"),
            },
          ]}
        />
        <SettleStrip
          items={
            broken
              ? [
                  {
                    id: "n8n",
                    text: `n8n does not answer${connector?.lastError ? `: ${connector.lastError}` : ""}`,
                    tone: "destructive",
                    action: { label: "Try again", run: () => void n8n.check() },
                    why: () => setSection("connection"),
                  },
                ]
              : []
          }
        />
        <N8nApproval />
        <SectionPageTabs
          address={N8N_ADDRESS}
          label="n8n page sections"
          value={section}
          onChange={setSection}
          icons={ICONS}
          badges={{
            ...(workflows ? { workflows: { count: workflows.length } } : {}),
            ...(executions ? { runs: { count: executions.length } } : {}),
            ...(files.length ? { templates: { count: files.length } } : {}),
            ...(broken ? { connection: { warning: "n8n does not answer" } } : {}),
          }}
        />
        <SectionPanel address={N8N_ADDRESS} value={section}>
          {section === "connection" ? (
            <ConnectionPanel n8n={n8n} oldSite={old.site} />
          ) : section === "workflows" ? (
            <N8nWorkflows n8n={n8n} now={now} />
          ) : section === "runs" ? (
            <N8nRuns n8n={n8n} now={now} onSettings={() => setSection("settings")} />
          ) : section === "templates" ? (
            <TemplatesPanel
              n8n={n8n}
              files={files}
              onFiles={setFiles}
              old={old.rows}
              onForgetOld={() => setOld((was) => ({ ...was, rows: [] }))}
            />
          ) : (
            <SettingsPanel n8n={n8n} />
          )}
        </SectionPanel>
        <AskFridayPanel
          page="n8n"
          about="FRIDAY knows this connection, its workflows and their last runs. Ask what failed, or tell her to run one: a run waits for your yes."
          placeholder="which n8n workflow failed last? · run my report workflow in n8n"
          extra={() => n8nFacts(n8n)}
          shape={(text) => (/n8n/i.test(text) ? text : `${text} in n8n`)}
        />
      </div>
    </AppShell>
  );
}
