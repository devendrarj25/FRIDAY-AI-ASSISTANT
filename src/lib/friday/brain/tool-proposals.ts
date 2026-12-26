/**
 * FRIDAY · a change a model asked for
 *
 * A model may ask for a toolkit action that changes something. The kernel runs none of those: it sends the call as a
 * proposal, and the reply shows it with its arguments. Only the owner's press starts it, through the same call the
 * Tools page uses, so the main process asks him as his dial says. "Done" is said from that run's own result.
 *
 * The arguments were written by a model that may have read a page or a file, so they are shown in full and are never
 * run from here by themselves.
 */
import type { ToolProposal } from "../bridge";
import type { AgentWait } from "./capability-hosts";
import { invokeToolPack } from "./tool-forge";
import { describeToolValue, environmentOf } from "./tool-router";

export type OfferedAction = {
  /** The call itself (toolkit, action and arguments), so two models asking for the same thing show one button. */
  key: string;
  /** "tools/<category>/<slug>#<action>" */
  id: string;
  /** "Files › delete" */
  label: string;
  /** The action's own question ("Delete old.txt?"). */
  prompt: string;
  args: Record<string, unknown>;
  state: "waiting" | "running" | "done" | "failed";
  /** Why it did not work. */
  note?: string;
  /** An agent's run that showed this list and waits: the press lets that very run go on. */
  agentRun?: string;
};

/** The most changes one reply offers; a model that lists more is not listened to. */
export const MAX_OFFERS = 4;
const ID = /^tools\/[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9._-]{0,95}#[a-z][a-z0-9_-]{0,63}$/i;
const oneLine = (value: unknown, max: number) => {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
};

const stable = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(stable)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([key, item]) => [key, stable(item)]),
        )
      : value;

/** A proposal event as a button, or null when it names no action or is anything but a write. */
export function offerOf(proposal: Partial<ToolProposal> | null | undefined): OfferedAction | null {
  const id = String(proposal?.id ?? "");
  if (!ID.test(id) || proposal?.risk !== "write") return null;
  const raw = proposal.args;
  const args = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...raw } : {};
  const action = oneLine(proposal.action || id.split("#")[1], 60).replace(/_/g, " ");
  // The kernel's name may already end in the action ("Files · delete").
  const kit = oneLine(proposal.name || id.split("/").pop()!.split("#")[0], 60).split(" · ")[0]!;
  return {
    key: `${id} ${JSON.stringify(stable(args))}`,
    id,
    label: `${kit} › ${action}`,
    prompt: oneLine(proposal.prompt || proposal.summary || `${kit}: ${action}`, 300),
    args,
    state: "waiting",
  };
}

/** What an agent found it could change, as a button: the press lets that run go on, and the main process then asks. */
export function agentOfferOf(wait: AgentWait): OfferedAction | null {
  if (wait.reason !== "approval") return null;
  return {
    key: `agent-run ${wait.runId}`,
    id: wait.runId,
    label: wait.name,
    prompt: oneLine(wait.question, 300),
    args: wait.lines.length ? { would_do: wait.lines.slice(0, 200).join("\n") } : {},
    state: "waiting",
    agentRun: wait.runId,
  };
}

/** The offers of a reply with one more, once each and at most MAX_OFFERS. */
export function withOffer(offers: readonly OfferedAction[], next: OfferedAction): OfferedAction[] {
  if (offers.length >= MAX_OFFERS || offers.some((offer) => offer.key === next.key))
    return [...offers];
  return [...offers, next];
}

export type OfferResult = { ok: boolean; text: string };

/** The owner pressed the button: the run, and the one line that says what really happened. Never throws. */
export async function runOffer(
  offer: Pick<OfferedAction, "id" | "label" | "args">,
  invoke: typeof invokeToolPack = invokeToolPack,
): Promise<OfferResult> {
  try {
    const result = (await invoke(offer.id, offer.args)) as {
      ok?: boolean;
      value?: unknown;
      error?: string;
      private?: boolean;
      sensitive?: boolean;
    } | null;
    if (!result?.ok) {
      const need = environmentOf(result).needsInstall;
      return {
        ok: false,
        text: need
          ? `it needs ${need.name || need.catalogId}, which is not installed. Say "install ${need.name || need.catalogId}".`
          : oneLine(result?.error || "no reason was given", 300),
      };
    }
    if (result.private || result.sensitive)
      return { ok: true, text: "Its output is private: run it from the Tools page to see it." };
    return { ok: true, text: resultLine(result.value) };
  } catch (error) {
    return { ok: false, text: oneLine((error as Error)?.message ?? error, 300) };
  }
}

/** How one row of a list is called: its text, title or name, or itself. */
function rowName(item: unknown): string {
  if (typeof item === "string" || typeof item === "number") return oneLine(item, 80);
  if (!item || typeof item !== "object") return "";
  const row = item as Record<string, unknown>;
  const name = ["text", "title", "name", "label", "path", "file"]
    .map((key) => row[key])
    .find((value) => typeof value === "string" && value.trim());
  return oneLine(name, 80);
}

/** One field for reading: "totalBytes 270553174016" is "total 252 GB", "usedPct 85" is "used 85%". */
function fieldWords(name: string, item: unknown): string {
  const said = name
    .replace(/_/g, " ")
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .toLowerCase();
  if (typeof item === "number" && /\bbytes$/.test(said)) {
    const step = item > 0 ? Math.min(4, Math.floor(Math.log(item) / Math.log(1024))) : 0;
    const size = item / 1024 ** step;
    return `${said.replace(/\s*bytes$/, "") || "size"} ${size >= 100 || step === 0 ? Math.round(size) : size.toFixed(1)} ${["bytes", "KB", "MB", "GB", "TB"][step]}`;
  }
  if (typeof item === "number" && /\b(?:pct|percent)$/.test(said))
    return `${said.replace(/\s*(?:pct|percent)$/, "") || "share"} ${item}%`;
  return `${said} ${oneLine(item, 80)}`;
}

/** What a run answered, as one plain line: its own sentence, or its first fields. */
export function resultLine(value: unknown): string {
  if (value === null || value === undefined) return "Done.";
  if (typeof value === "object" && !Array.isArray(value)) {
    const row = value as Record<string, unknown>;
    const said = ["message", "text", "summary", "answer", "detail"]
      .map((name) => row[name])
      .find((item) => typeof item === "string" && item.trim());
    if (said) return oneLine(said, 400);
    const listed = Object.entries(row).find(([, item]) => Array.isArray(item) && item.length > 0);
    const names = ((listed?.[1] as unknown[]) ?? []).map(rowName).filter(Boolean);
    if (listed && names.length)
      return `${names.length} ${listed[0].replace(/_/g, " ")}: ${oneLine(names.slice(0, 8).join("; "), 400)}${
        names.length > 8 ? ` and ${names.length - 8} more` : ""
      }.`;
    const fields = Object.entries(row)
      .filter(
        // The same moment for a program ("iso") is not for reading.
        ([name, item]) =>
          !/^(?:ok|id|iso)$/.test(name) && ["string", "number", "boolean"].includes(typeof item),
      )
      .slice(0, 6)
      .map(([name, item]) => fieldWords(name, item));
    // An empty list says so; "count 0" is a machine's way to say nothing.
    if (row["count"] === 0) return "Nothing found.";
    if (fields.length) return `Done: ${fields.join(", ")}.`;
    return "Done. The run is in Tools, Activity.";
  }
  return oneLine(describeToolValue(value), 400) || "Done.";
}
