/**
 * FRIDAY · the owner's n8n, through the one connector
 *
 * The address and the key are the connector's (kept encrypted by the main process), so there is one connection and no
 * key in the page. Reading runs; switching, running and adding a workflow go through the same approval as any other
 * change in one of his services.
 */
import {
  listConnectors,
  runConnectorAction,
  verifyConnector,
  type Connector,
  type ConnectorCall,
} from "./connectors";
import { n8nSettings } from "./n8n-settings";
import { readLocalState, writeState } from "./persist";
import { autonomy } from "./self/autonomy";

const RUNS_KEY = "friday.n8n.runs.v1";
const MAX_RUNS = 50;

export type N8nWorkflow = { id: string; name: string; active: boolean; updatedAt: string };
export type N8nRun = { at: number; id: string; name: string; ok: boolean; detail: string };
type Answer<T> = ({ ok: true } & T) | { ok: false; error: string };

const row = async (): Promise<Connector | undefined> =>
  (await listConnectors()).find((item) => item.id === "n8n");

async function call(action: string, params: Record<string, unknown> = {}): Promise<ConnectorCall> {
  const connector = await row();
  const known = connector?.actions.find((item) => item.id === action);
  if (!connector?.connected || !known) return { ok: false, error: "n8n is not connected." };
  const first = await runConnectorAction(connector, known, params);
  // Only a look is repeated: something that was sent may have arrived although the answer did not.
  return first.ok || known.risk !== "safe" || !n8nSettings().retry
    ? first
    : runConnectorAction(connector, known, params);
}

/** Checks a set-up connection when the page opens, unless the owner switched that off. */
export async function connectN8nOnOpen(): Promise<Connector | undefined> {
  const connector = await row();
  if (!connector?.configured || connector.connected || !n8nSettings().autoConnect) return connector;
  await verifyConnector("n8n");
  return row();
}

export async function n8nWorkflows(): Promise<Answer<{ workflows: N8nWorkflow[] }>> {
  const out = await call("workflows");
  if (!out.ok) return { ok: false, error: out.error ?? "n8n did not answer." };
  const rows = (out.data as { data?: Record<string, unknown>[] } | undefined)?.data ?? [];
  return {
    ok: true,
    workflows: rows.map((item) => ({
      id: String(item["id"] ?? ""),
      name: String(item["name"] ?? "Workflow"),
      active: item["active"] === true,
      updatedAt: String(item["updatedAt"] ?? ""),
    })),
  };
}

const settled = (out: ConnectorCall): Answer<{ detail: string }> =>
  out.ok
    ? { ok: true, detail: out.lines?.[0] ?? "done" }
    : { ok: false, error: out.error ?? "n8n did not answer." };

export const switchN8nWorkflow = async (id: string, on: boolean) =>
  settled(await call(on ? "activate" : "deactivate", { id }));

/** Adds an n8n workflow (its exported JSON) to the owner's n8n, switched off there. */
export const importIntoN8n = async (workflow: unknown) =>
  settled(await call("import", { workflow }));

/** Runs one by its webhook. Its answer is data from outside. */
export async function runN8nWorkflow(
  workflow: Pick<N8nWorkflow, "id" | "name">,
  payload: unknown = {},
): Promise<Answer<{ detail: string }>> {
  const result = settled(await call("run", { id: workflow.id, payload }));
  if (n8nSettings().logRuns)
    writeState(
      RUNS_KEY,
      [
        {
          at: Date.now(),
          id: workflow.id,
          name: workflow.name,
          ok: result.ok,
          detail: (result.ok ? result.detail : result.error).slice(0, 200),
        },
        ...n8nRuns(),
      ].slice(0, MAX_RUNS),
    );
  return result;
}

export const n8nRuns = (): N8nRun[] => {
  const stored = readLocalState<N8nRun[]>(RUNS_KEY);
  return Array.isArray(stored) ? stored : [];
};

/** A run asks first unless the autonomy dial is on Full; there is no separate switch that goes round it. */
export const n8nRunsWithoutAsking = (): boolean => autonomy.getSnapshot().approvalLevel === "full";

/* --------------------------------------------------------------------- templates */

type Node = {
  name: string;
  type: string;
  version: number;
  parameters: Record<string, unknown>;
};

/** Nodes in a row as an n8n workflow that its own import takes. */
function chain(name: string, nodes: Node[]): Record<string, unknown> {
  return {
    name,
    nodes: nodes.map((node, index) => ({
      id: `friday-${index + 1}`,
      name: node.name,
      type: `n8n-nodes-base.${node.type}`,
      typeVersion: node.version,
      position: [240 + index * 220, 300],
      parameters: node.parameters,
    })),
    connections: Object.fromEntries(
      nodes
        .slice(0, -1)
        .map((node, index) => [
          node.name,
          { main: [[{ node: nodes[index + 1]!.name, type: "main", index: 0 }]] },
        ]),
    ),
    settings: { executionOrder: "v1" },
  };
}

const daily = (hour: number): Node => ({
  name: "Every day",
  type: "scheduleTrigger",
  version: 1.2,
  parameters: { rule: { interval: [{ field: "days", triggerAtHour: hour, triggerAtMinute: 0 }] } },
});
const hook = (path: string): Node => ({
  name: "Webhook",
  type: "webhook",
  version: 2,
  parameters: { httpMethod: "POST", path, responseMode: "lastNode" },
});

/** Ready workflows for the owner's n8n; "Add" sends the whole workflow there. */
export const N8N_TEMPLATES: readonly {
  id: string;
  name: string;
  note: string;
  workflow: Record<string, unknown>;
}[] = [
  {
    id: "daily-friday-briefing",
    name: "Daily headlines",
    note: "Every day at 8: reads a news feed and keeps the first ten titles.",
    workflow: chain("Daily headlines", [
      daily(8),
      {
        name: "Read the feed",
        type: "rssFeedRead",
        version: 1.1,
        parameters: { url: "https://hnrss.org/frontpage" },
      },
      { name: "First ten", type: "limit", version: 1, parameters: { maxItems: 10 } },
    ]),
  },
  {
    id: "watch-page",
    name: "Is my site up",
    note: "Every 15 minutes: asks a page and stops with an error when it does not answer.",
    workflow: chain("Is my site up", [
      {
        name: "Every 15 minutes",
        type: "scheduleTrigger",
        version: 1.2,
        parameters: { rule: { interval: [{ field: "minutes", minutesInterval: 15 }] } },
      },
      {
        name: "Ask the page",
        type: "httpRequest",
        version: 4.2,
        parameters: { url: "https://example.com", options: { timeout: 10000 } },
      },
    ]),
  },
  {
    id: "github-release",
    name: "Newest release of a repository",
    note: "FRIDAY runs it: the answer is the newest release on GitHub.",
    workflow: chain("Newest release of a repository", [
      hook("friday-newest-release"),
      {
        name: "Ask GitHub",
        type: "httpRequest",
        version: 4.2,
        parameters: {
          url: "=https://api.github.com/repos/{{ $json.body.repo }}/releases/latest",
          options: {},
        },
      },
    ]),
  },
  {
    id: "echo",
    name: "Hand something over",
    note: "FRIDAY runs it with any data; add your own nodes after the webhook.",
    workflow: chain("Hand something over", [
      hook("friday-hand-over"),
      { name: "Your steps", type: "noOp", version: 1, parameters: {} },
    ]),
  },
];
