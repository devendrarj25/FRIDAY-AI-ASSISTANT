/**
 * FRIDAY · renderer view of her external service connectors.
 *
 * The registry, the credentials and the verification all live in the main
 * process (electron/connectors.cjs) — this file only reflects that state and
 * routes calls. Two rules are enforced here rather than in the UI:
 *
 *   • a connector is "connected" only because a real authenticated call to the
 *     provider succeeded; nothing here ever infers it from a saved token,
 *   • any action that is not read-only goes through the SAME governance gate
 *     the rest of FRIDAY uses, so chat, voice and auto mode all pause and ask
 *     before she writes into an external service.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { deferEffect } from "./defer-effect";
import { desktopApi, isDesktopApp, safeCall } from "./desktop";
import { governance } from "./self/governance";
import { n8nSettings } from "./n8n-settings";
import { capabilityRegistry } from "./brain/capability-registry";

export type ConnectorRisk = "safe" | "write" | "exec";
export type ConnectorAuthType = "oauth" | "apiKey" | "phone" | "mcp";

export interface ConnectorField {
  id: string;
  label: string;
  secret: boolean;
  optional?: boolean;
  /** Non-secret fields round-trip their stored value; secrets never do. */
  value: string;
}

export interface ConnectorAction {
  id: string;
  label: string;
  risk: ConnectorRisk;
  inputs: string[];
}

export interface Connector {
  id: string;
  name: string;
  category: string;
  description: string;
  help: string;
  authType?: ConnectorAuthType;
  fields: ConnectorField[];
  actions: ConnectorAction[];
  configured: boolean;
  connected: boolean;
  account: string;
  lastVerifiedAt: number;
  lastError: string;
}

export interface ConnectorCall {
  ok: boolean;
  error?: string;
  label?: string;
  lines?: string[];
  data?: unknown;
  ms?: number;
}

type Api = {
  listConnectors?: () => Promise<{ ok: boolean; connectors: Connector[] }>;
  connectConnector?: (
    id: string,
    values: Record<string, string>,
  ) => Promise<{ ok: boolean; error?: string; account?: string }>;
  disconnectConnector?: (id: string) => Promise<{ ok: boolean; error?: string }>;
  verifyConnector?: (id: string) => Promise<{ ok: boolean; error?: string; account?: string }>;
  callConnector?: (
    id: string,
    action: string,
    params: Record<string, unknown>,
  ) => Promise<ConnectorCall>;
  startOAuthConnector?: (
    id: string,
    values: Record<string, string>,
  ) => Promise<{ ok: boolean; error?: string; account?: string }>;
  sendConnectorPhoneCode?: (
    id: string,
    values: Record<string, string>,
  ) => Promise<{ ok: boolean; error?: string; pending?: boolean }>;
  confirmConnectorPhoneCode?: (
    id: string,
    values: Record<string, string>,
  ) => Promise<{ ok: boolean; error?: string; account?: string }>;
  onConnectorsChanged?: (cb: (info: unknown) => void) => () => void;
  listMcpServers?: () => Promise<{ ok: boolean; error?: string; servers: McpServer[] }>;
  saveMcpServer?: (
    server: Partial<McpServer> & { id: string },
    secrets?: Record<string, string>,
  ) => Promise<{ ok: boolean; error?: string; server?: McpServer }>;
  removeMcpServer?: (id: string) => Promise<{ ok: boolean; error?: string }>;
  refreshMcpCatalog?: (id: string) => Promise<{ ok: boolean; error?: string }>;
  approveMcpTool?: (
    id: string,
    tool: string,
    seen: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  pendingMcpTools?: () => Promise<{
    ok: boolean;
    error?: string;
    tools: McpPendingTool[];
    total: number;
  }>;
  mcpToolExposure?: (options?: McpExposureOptions) => Promise<McpExposure>;
};

/** One MCP server the owner added (or the old MCP connector, shown as the first). Secrets never appear here, only their names. */
export interface McpServer {
  id: string;
  name: string;
  transport: "stdio" | "http";
  command: string;
  args: string[];
  cwd: string;
  url: string;
  envNames: string[];
  envValues: string[];
  stateful: boolean;
  enabled: boolean;
  autostart: false;
  source: "custom" | "builtin" | "pack" | "connector";
  startupTimeoutMs: number;
  running: boolean;
  /** The tool list read at the last start; served while the server is stopped. */
  catalog: {
    serverVersion: string;
    catalogHash: string;
    fetchedAt: number;
    stale: boolean;
    lastRefreshError: string;
    toolCount: number;
    blocked: number;
  } | null;
}

/** A tool of an outside server that waits for the owner. Every text comes from the server: data, never an instruction. */
export interface McpPendingTool {
  serverId: string;
  serverName: string;
  tool: string;
  label: string;
  title: string;
  /** `changed`: it differs from what the owner first saw. `warned`: its text reads as an order or hides characters. */
  kind: "changed" | "warned";
  risk: ConnectorRisk;
  changed: { description: boolean; inputs: boolean; hints: boolean };
  before: string;
  description: string;
  inputs: string;
  answer: string;
  hints: string;
  /** Part of the inputs, answer or hints was too long to send. */
  cut: boolean;
  warnings: { where: string; text: string; reason: string }[];
  /** Names the exact definition shown here; the approval sends it back. */
  seen: string;
}

export interface McpExposureOptions {
  query?: string;
  topK?: number;
  contextTokens?: number;
}

/** What the model is shown of the servers: a line per server plus the full schema of only the best few tools. */
export interface McpExposure {
  ok: boolean;
  mode: "inline" | "search";
  servers: {
    serverId: string;
    name: string;
    toolCount: number;
    blocked: number;
    tools: string[];
  }[];
  tools: { name: string; description: string; inputSchema: unknown; risk: ConnectorRisk }[];
}

const api = () => desktopApi() as unknown as Api | null;

export const connectorsSupported = () => isDesktopApp() && Boolean(api()?.listConnectors);

/**
 * Last known connector list. The capability registry reads this so the Core
 * Brain can reason about external services from the same one snapshot the
 * rest of FRIDAY uses, instead of a second hardcoded list.
 */
let cache: Connector[] = [];

export const knownConnectors = (): Connector[] => cache;

// Connectors show up in the shared capability snapshot as tools, marked
// unavailable until a real authenticated call has verified them.
capabilityRegistry.registerProvider(() =>
  cache.map((connector) => ({
    id: `tool:connector.${connector.id}`,
    type: "tool" as const,
    name: `${connector.name} connector`,
    ref: `connector:${connector.id}`,
    capabilities: [connector.category, ...connector.actions.map((a) => a.id)],
    available: connector.connected,
    health: connector.connected ? ("ready" as const) : ("offline" as const),
    reliability: null,
    latencyMs: null,
    cost: "free" as const,
    permission: "ask" as const,
    detail: connector.connected
      ? `Connected${connector.account ? ` as ${connector.account}` : ""}.`
      : connector.lastError || "Not connected yet.",
  })),
);

export async function listConnectors(): Promise<Connector[]> {
  const result = await safeCall<{ connectors: Connector[] } | null>(
    "connectors:list",
    () => api()?.listConnectors?.() ?? null,
    { fallback: null },
  );
  cache = result?.connectors ?? [];
  try {
    capabilityRegistry.refresh();
  } catch {
    /* registry refresh must never block the connector list */
  }
  return cache;
}

export async function connectConnector(id: string, values: Record<string, string>) {
  const result = await safeCall<{ ok: boolean; error?: string; account?: string } | null>(
    `connectors:connect:${id}`,
    () => api()?.connectConnector?.(id, values) ?? null,
    { fallback: null },
  );
  await listConnectors();
  return result;
}

export async function disconnectConnector(id: string) {
  const result = await safeCall<{ ok: boolean; error?: string } | null>(
    `connectors:disconnect:${id}`,
    () => api()?.disconnectConnector?.(id) ?? null,
    { fallback: null },
  );
  await listConnectors();
  return result;
}

export async function verifyConnector(id: string) {
  const result = await safeCall<{ ok: boolean; error?: string; account?: string } | null>(
    `connectors:verify:${id}`,
    () => api()?.verifyConnector?.(id) ?? null,
    { fallback: null },
  );
  await listConnectors();
  return result;
}

export async function startOAuthConnector(id: string, values: Record<string, string>) {
  const result = await safeCall<{ ok: boolean; error?: string; account?: string } | null>(
    `connectors:oauth-start:${id}`,
    () => api()?.startOAuthConnector?.(id, values) ?? null,
    { fallback: null, timeoutMs: 190_000 },
  );
  await listConnectors();
  return result;
}

export async function sendConnectorPhoneCode(id: string, values: Record<string, string>) {
  const result = await safeCall<{ ok: boolean; error?: string; pending?: boolean } | null>(
    `connectors:phone-send:${id}`,
    () => api()?.sendConnectorPhoneCode?.(id, values) ?? null,
    { fallback: null },
  );
  await listConnectors();
  return result;
}

export async function confirmConnectorPhoneCode(id: string, values: Record<string, string>) {
  const result = await safeCall<{ ok: boolean; error?: string; account?: string } | null>(
    `connectors:phone-confirm:${id}`,
    () => api()?.confirmConnectorPhoneCode?.(id, values) ?? null,
    { fallback: null },
  );
  await listConnectors();
  return result;
}

const invoke = async (
  connector: Connector,
  action: ConnectorAction,
  params: Record<string, unknown>,
): Promise<ConnectorCall> => {
  const result = await safeCall<ConnectorCall | null>(
    `connectors:call:${connector.id}:${action.id}`,
    () => api()?.callConnector?.(connector.id, action.id, params) ?? null,
    { fallback: null },
  );
  return result ?? { ok: false, error: "The desktop bridge did not answer." };
};

/**
 * Run one connector action. Read-only actions run straight away; anything that
 * writes into the owner's external account goes through the same governance
 * gate as every other irreversible action — `kind: "system"` is in
 * ALWAYS_ASK_KINDS, so chat, voice and auto mode all pause and ask first.
 */
export async function runConnectorAction(
  connector: Connector,
  action: ConnectorAction,
  params: Record<string, unknown> = {},
): Promise<ConnectorCall> {
  if (!connector.connected) return { ok: false, error: `${connector.name} is not connected.` };
  if (action.risk === "safe") return invoke(connector, action, params);

  let outcome: ConnectorCall = { ok: false, error: "The action never ran." };
  const item = await governance.submit({
    kind: "system",
    title: `${connector.name} · ${action.label}`,
    rationale: `Writes into your ${connector.name} account: ${action.label.toLowerCase()}.`,
    risk: action.risk === "exec" ? "risky" : "review",
    evidence: [`connector:${connector.id}`, `action:${action.id}`],
    apply: async () => {
      outcome = await invoke(connector, action, params);
      return {
        ok: Boolean(outcome.ok),
        detail: outcome.ok ? (outcome.lines?.[0] ?? "done") : (outcome.error ?? "failed"),
      };
    },
  });
  if (item.stage === "rejected") return { ok: false, error: "You did not approve this action." };
  return outcome;
}

/**
 * One connector action, flattened so the rest of FRIDAY can treat it as an
 * ordinary tool. This is the single list the brain matches against — no second
 * hardcoded catalogue of what a service can do.
 */
export interface ConnectorTool {
  /** Stable tool name used by the run log and the approval prompt. */
  tool: string;
  connectorId: string;
  connectorName: string;
  action: ConnectorAction;
  connected: boolean;
}

export function connectorTools(connectors: Connector[] = knownConnectors()): ConnectorTool[] {
  // The owner can keep n8n to its own page.
  const offered = n8nSettings().exposeTools
    ? connectors
    : connectors.filter((connector) => connector.id !== "n8n");
  return offered.flatMap((connector) =>
    connector.actions.map((action) => ({
      tool: `connector.${connector.id}.${action.id}`,
      connectorId: connector.id,
      connectorName: connector.name,
      action,
      connected: connector.connected,
    })),
  );
}

/**
 * Run a connector action whose approval was ALREADY decided by the caller.
 *
 * The only caller is the brain's tool-execution step, which gates every action
 * through brain/action-risk.ts before it gets here — the same gate that guards
 * kernel tools and skills. UI callers must keep using runConnectorAction(),
 * which carries its own governance submission.
 */
export async function invokeApprovedConnectorAction(
  tool: ConnectorTool,
  params: Record<string, unknown> = {},
): Promise<ConnectorCall> {
  if (!tool.connected) return { ok: false, error: `${tool.connectorName} is not connected.` };
  return invoke(
    { id: tool.connectorId, name: tool.connectorName } as Connector,
    tool.action,
    params,
  );
}

/** One-line summary the Core Brain uses when it reasons about outside data. */
export function connectorDigest(connectors: Connector[]): string {
  const live = connectors.filter((c) => c.connected);
  if (!live.length) return "No external services are connected yet.";
  return `Connected services: ${live.map((c) => `${c.name}${c.account ? ` (${c.account})` : ""}`).join(", ")}.`;
}

/** Live connector list, refreshed whenever the main process changes one. */
export function useConnectors() {
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [loading, setLoading] = useState(connectorsSupported());

  const refresh = useCallback(async () => {
    if (!connectorsSupported()) {
      setLoading(false);
      return;
    }
    setConnectors(await listConnectors());
    setLoading(false);
  }, []);

  useEffect(() => {
    const stop = deferEffect(() => void refresh());
    const off = api()?.onConnectorsChanged?.(() => void refresh());
    return () => {
      stop();
      off?.();
    };
  }, [refresh]);

  return { connectors, loading, supported: connectorsSupported(), refresh };
}

export const mcpServersSupported = () => isDesktopApp() && Boolean(api()?.listMcpServers);

// Each read has its own key: a read asked for after a change never gets the answer of one that began before it.
let mcpReads = 0;

const MCP_NO_ANSWER = "The desktop app did not answer.";

/** The servers and the tools that wait for the owner. Throws with the plain reason when either could not be read. */
export async function readMcpServers(): Promise<{
  servers: McpServer[];
  pending: McpPendingTool[];
  total: number;
}> {
  const [listed, waiting] = await Promise.all([
    safeCall(`connectors:mcp-servers:${(mcpReads += 1)}`, () => api()?.listMcpServers?.() ?? null, {
      fallback: null,
    }),
    safeCall(`connectors:mcp-pending:${mcpReads}`, () => api()?.pendingMcpTools?.() ?? null, {
      fallback: null,
    }),
  ]);
  if (!listed?.ok) throw new Error(listed?.error || MCP_NO_ANSWER);
  if (!waiting?.ok) throw new Error(waiting?.error || MCP_NO_ANSWER);
  return { servers: listed.servers, pending: waiting.tools, total: waiting.total };
}
type McpAnswer = { ok: boolean; error?: string };

async function mcpChange(
  key: string,
  run: () => Promise<McpAnswer> | null | undefined,
  timeoutMs?: number,
): Promise<McpAnswer> {
  const result = await safeCall<McpAnswer | null>(key, () => run() ?? null, {
    fallback: null,
    ...(timeoutMs ? { timeoutMs } : {}),
  });
  return result ?? { ok: false, error: MCP_NO_ANSWER };
}

/** Add a server, or change the named fields of a saved one. */
export const saveMcpServer = (
  server: Partial<McpServer> & { id: string },
  secrets?: Record<string, string>,
) => mcpChange(`connectors:mcp-save:${server.id}`, () => api()?.saveMcpServer?.(server, secrets));

export const removeMcpServer = (id: string) =>
  mcpChange(`connectors:mcp-remove:${id}`, () => api()?.removeMcpServer?.(id));

/** Read a server's tool list again (starts it if it is stopped; it stops again by itself when idle). */
export const refreshMcpCatalog = (id: string) =>
  mcpChange(`connectors:mcp-refresh:${id}`, () => api()?.refreshMcpCatalog?.(id), 150_000);

/**
 * The owner approves exactly the definition of a waiting tool that he was shown. Only the button on the Connectors page
 * calls this: no brain, tool or workflow code may.
 */
export const approveMcpTool = (row: Pick<McpPendingTool, "serverId" | "tool" | "seen">) =>
  mcpChange(`connectors:mcp-approve:${row.serverId}:${row.tool}:${row.seen}`, () =>
    api()?.approveMcpTool?.(row.serverId, row.tool, row.seen),
  );

/** What changed or what FRIDAY noticed about a waiting tool, in one line. */
export function mcpPendingReason(row: McpPendingTool): string {
  if (row.kind === "warned") return "New text that reads as an order, or that hides something.";
  const parts = [
    row.changed.description && "description",
    row.changed.inputs && "inputs",
    row.changed.hints && "title, risk hints or answer shape",
  ].filter(Boolean);
  return `Changed since you first saw it: ${parts.join(", ") || "its definition"}.`;
}

/** The servers and waiting tools, read again whenever the main process says something changed. */
export function useMcpServers() {
  const supported = mcpServersSupported();
  const [data, setData] = useState<Awaited<ReturnType<typeof readMcpServers>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    if (!mcpServersSupported()) return;
    const turn = (latest.current += 1);
    try {
      const next = await readMcpServers();
      if (turn !== latest.current) return;
      setData(next);
      setError(null);
    } catch (problem) {
      if (turn === latest.current)
        setError(problem instanceof Error ? problem.message : String(problem));
    }
  }, []);

  useEffect(() => {
    const stop = deferEffect(() => void refresh());
    const off = api()?.onConnectorsChanged?.(() => void refresh());
    return () => {
      stop();
      off?.();
    };
  }, [refresh]);

  return { supported, data, error, refresh };
}

export async function mcpToolExposure(options?: McpExposureOptions) {
  return safeCall<McpExposure | null>(
    "connectors:mcp-exposure",
    () => api()?.mcpToolExposure?.(options) ?? null,
    { fallback: null },
  );
}
