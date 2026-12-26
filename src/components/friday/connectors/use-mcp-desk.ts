/** FRIDAY's own MCP server as the page sees it: its state, who is paired, what waits, and the one way to change it. */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { desktopApi, safeCall } from "@/lib/friday/desktop";
import { useLivePoll } from "@/lib/friday/use-live-poll";

export type McpApproval = {
  id: string;
  tool: string;
  risk: string;
  clientId: string;
  /** What the client wants to run it with; secrets arrive masked. */
  args?: Record<string, unknown> | string;
};
export type McpSnippet = {
  id: string;
  title: string;
  text?: string;
  path?: string;
  write?: boolean;
  note?: string;
};
export type McpDeskStatus = {
  ok?: boolean;
  enabled?: boolean;
  halted?: boolean;
  port?: number;
  clients?: { id: string; scopes?: string[]; label?: string }[];
  approvals?: McpApproval[];
  code?: string;
  token?: string;
  installSecret?: string;
  text?: string;
  error?: string;
};

const NO_BRIDGE = "Desktop bridge is not available.";
let turns = 0;

export const ask = (payload: Record<string, unknown>): Promise<McpDeskStatus> =>
  safeCall<McpDeskStatus>(
    `mcp-desk:${String(payload["action"])}:${(turns += 1)}`,
    () => desktopApi()?.mcpDesk?.(payload) as Promise<McpDeskStatus>,
    { fallback: { ok: false, error: NO_BRIDGE } },
  ).then((answer) => answer ?? { ok: false, error: NO_BRIDGE });

export function useMcpDesk(supported: boolean) {
  const [status, setStatus] = useState<McpDeskStatus | null>(null);
  const [snippets, setSnippets] = useState<McpSnippet[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (supported) setStatus(await ask({ action: "status" }));
  }, [supported]);
  // Pairing requests and the on/off state change outside this page, so the status follows the shared poller (paused
  // while the window is hidden).
  useLivePoll("connectors.mcp-status", refresh, 10_000, supported);

  const readSnippets = useCallback(async () => {
    const answer = (await ask({ action: "snippet" })) as { clients?: McpSnippet[] };
    if (answer.clients?.length) setSnippets(answer.clients);
  }, []);
  useEffect(() => {
    if (!supported) return;
    let live = true;
    void Promise.resolve().then(() => {
      if (!live) return;
      // Read at once; the poller's first turn may come later.
      void refresh();
      void readSnippets();
    });
    return () => {
      live = false;
    };
  }, [supported, refresh, readSnippets]);

  /** Carries one change out, says how it went and reads the state again. The answer may hold a code or a key. */
  const run = useCallback(
    async (action: string, done: string, extra: Record<string, unknown> = {}) => {
      setBusy(`${action}:${String(extra["approvalId"] ?? extra["clientId"] ?? "")}`);
      const answer = await ask({ action, ...extra });
      if (answer.ok === false || answer.error) toast.error(answer.error || "It did not work.");
      else if (done) toast.success(done);
      await refresh();
      // The start text names the port and the key, which exist only while the server is on.
      if (action === "enable" || action === "disable" || action === "panic") await readSnippets();
      setBusy(null);
      return answer;
    },
    [refresh, readSnippets],
  );

  return { status, snippets, busy, refresh, run };
}

export type McpDesk = ReturnType<typeof useMcpDesk>;
