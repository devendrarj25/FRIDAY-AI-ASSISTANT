/**
 * What the n8n page reads beside the shared connection (n8n.ts): the runs n8n itself kept, and workflow files the owner
 * picks or a public GitHub repository holds. A file is only read here; it goes to n8n, or into the Builder, when he says.
 */
import { listConnectors, runConnectorAction } from "./connectors";
import { parseRepoUrl } from "./import-engine";
import { readLocalState, writeState } from "./persist";
import { fetchTimeout } from "./safe-fetch";

export type N8nExecution = {
  id: string;
  workflowId: string;
  /** success, error, waiting, running, canceled… as n8n names it. */
  status: string;
  startedAt: number;
  ms: number;
};

type Raw = Record<string, unknown>;
const at = (value: unknown) => {
  const time = Date.parse(String(value ?? ""));
  return Number.isFinite(time) ? time : 0;
};

/** The newest runs n8n kept, of one workflow or of all. */
export async function n8nExecutions(
  id = "",
): Promise<{ ok: true; runs: N8nExecution[] } | { ok: false; error: string }> {
  const connector = (await listConnectors()).find((row) => row.id === "n8n");
  const action = connector?.actions.find((row) => row.id === "executions");
  if (!connector?.connected || !action) return { ok: false, error: "n8n is not connected." };
  const out = await runConnectorAction(connector, action, id ? { id } : {});
  if (!out.ok) return { ok: false, error: out.error ?? "n8n did not answer." };
  const rows = (out.data as { data?: Raw[] } | undefined)?.data ?? [];
  return {
    ok: true,
    runs: rows.map((row) => {
      const startedAt = at(row["startedAt"]);
      const stoppedAt = at(row["stoppedAt"]);
      return {
        id: String(row["id"] ?? ""),
        workflowId: String(row["workflowId"] ?? ""),
        status: String(row["status"] || (row["finished"] === true ? "success" : "running")),
        startedAt,
        ms: startedAt && stoppedAt ? Math.max(0, stoppedAt - startedAt) : 0,
      };
    }),
  };
}

/** One n8n workflow file that was read. */
export type N8nFile = { key: string; name: string; from: string; nodes: number; workflow: Raw };

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 30;

/** An exported workflow, or several in one file; anything else is not one. Pure. */
export function readN8nFile(text: string, from: string): N8nFile[] {
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return [];
  }
  const rows = (Array.isArray(json) ? json : [json]) as Raw[];
  return rows
    .filter(
      (row) =>
        row &&
        typeof row === "object" &&
        Array.isArray(row["nodes"]) &&
        (row["nodes"] as Raw[]).some((node) => typeof node?.["type"] === "string"),
    )
    .map((row, index) => ({
      key: `${from}#${index}`,
      name: String(
        row["name"] ||
          from
            .split("/")
            .pop()
            ?.replace(/\.json$/i, "") ||
          "Workflow",
      ),
      from,
      nodes: (row["nodes"] as unknown[]).length,
      workflow: row,
    }));
}

export async function readPickedFiles(files: readonly File[]): Promise<N8nFile[]> {
  const out: N8nFile[] = [];
  for (const file of files) {
    if (!/\.json$/i.test(file.name) || file.size > MAX_BYTES) continue;
    const { webkitRelativePath: path } = file as File & { webkitRelativePath?: string };
    out.push(...readN8nFile(await file.text(), path || file.name));
  }
  return out;
}

/** The workflow files of a public repository. Nothing in it is run or installed. */
export async function readGithubFiles(address: string): Promise<N8nFile[]> {
  const repo = parseRepoUrl(address);
  if (!repo) throw new Error("Write it as owner/repo, or paste the address of the repository.");
  const base = `https://api.github.com/repos/${repo.owner}/${repo.repo}`;
  const ask = async (url: string) => {
    const answer = await fetchTimeout(url, { headers: { Accept: "application/vnd.github+json" } });
    if (answer.status === 404) throw new Error("That repository is not there, or it is private.");
    if (!answer.ok) throw new Error(`GitHub answered ${answer.status}.`);
    return (await answer.json()) as Raw;
  };
  const branch = repo.branch ?? String((await ask(base))["default_branch"] ?? "main");
  const tree = (await ask(`${base}/git/trees/${encodeURIComponent(branch)}?recursive=1`))["tree"];
  const paths = (Array.isArray(tree) ? (tree as Raw[]) : [])
    .filter(
      (row) =>
        row["type"] === "blob" &&
        /\.json$/i.test(String(row["path"])) &&
        !/(^|\/)(package(-lock)?|tsconfig[^/]*|composer)\.json$/i.test(String(row["path"])) &&
        Number(row["size"] ?? 0) <= MAX_BYTES,
    )
    .map((row) => String(row["path"]))
    .slice(0, MAX_FILES);
  const found: N8nFile[] = [];
  for (const path of paths) {
    const answer = await fetchTimeout(
      `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${branch}/${path.split("/").map(encodeURIComponent).join("/")}`,
    ).catch(() => null);
    if (answer?.ok) found.push(...readN8nFile(await answer.text(), path));
  }
  return found;
}

/* ------------------------------------------------------------- what an older page left */

const OLD_CONNECTION = "friday.n8n";
const OLD_LIST = "friday.n8n.local";

export type OldN8nRow = { id: string; name: string };

/**
 * The address and the list the older page kept. It kept only names of imported files, so they are shown to be imported
 * again or forgotten. A key it may have written is taken out and never read.
 */
export function oldN8nState(): { site: string; rows: OldN8nRow[] } {
  const kept = readLocalState<{ base?: string; key?: string; hook?: string }>(OLD_CONNECTION);
  if (kept && "key" in kept) {
    const { base, hook } = kept;
    writeState(OLD_CONNECTION, { base, hook });
  }
  const rows = readLocalState<OldN8nRow[]>(OLD_LIST);
  return {
    site: typeof kept?.base === "string" ? kept.base : "",
    rows: Array.isArray(rows)
      ? rows.map((row) => ({ id: String(row?.id ?? ""), name: String(row?.name ?? "") }))
      : [],
  };
}
export const forgetOldN8nRows = (): void => writeState(OLD_LIST, []);
