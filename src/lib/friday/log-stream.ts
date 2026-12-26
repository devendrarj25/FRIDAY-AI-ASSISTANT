/**
 * Format kernel / telemetry log payloads for the Logs page.
 * Live lines come from the main-process ring (`electron/telemetry.cjs`).
 */

export type LogLevel = "info" | "debug" | "warn" | "error";

export type LogLine = {
  id: string;
  at: string;
  atMs?: number;
  level: LogLevel;
  source: string;
  message: string;
};

export type IpcLine = {
  id: string;
  at: string;
  atMs?: number;
  channel: string;
  ok: boolean;
  ms: number;
  error?: string;
};

const LEVELS = new Set<string>(["info", "debug", "warn", "error"]);

export const asLogLevel = (value: string): LogLevel =>
  (LEVELS.has(value) ? value : "info") as LogLevel;

const two = (value: number, digits = 2) => String(value).padStart(digits, "0");

/** The time on this PC's clock, to the millisecond: the same clock the owner sees in the title bar. */
export const stamp = (at: number): string => {
  const time = new Date(at);
  return `${two(time.getHours())}:${two(time.getMinutes())}:${two(time.getSeconds())}.${two(time.getMilliseconds(), 3)}`;
};

export function telemetryEntryToLine(
  entry: { id?: string; at: number; level: string; source: string; message: string },
  index = 0,
): LogLine {
  const atMs = Number(entry.at) || Date.now();
  return {
    id: entry.id || `${atMs}-${index}-${entry.source}`,
    at: stamp(atMs),
    atMs,
    level: asLogLevel(entry.level),
    source: entry.source,
    message: entry.message,
  };
}

export function ipcEntryToLine(
  entry: { id?: string; at: number; channel: string; ok: boolean; ms: number; error?: string },
  index = 0,
): IpcLine {
  const atMs = Number(entry.at) || Date.now();
  return {
    id: entry.id || `${atMs}-${index}-${entry.channel}`,
    at: stamp(atMs),
    atMs,
    channel: entry.channel,
    ok: Boolean(entry.ok),
    ms: Number(entry.ms) || 0,
    ...(entry.error ? { error: entry.error } : {}),
  };
}

export function kernelChunkToLines(level: string, text: string, at = Date.now()): LogLine[] {
  return String(text)
    .split(/\r?\n/)
    .map((message) => message.trimEnd())
    .filter((message) => message.trim().length > 0)
    .map((message, index) => ({
      id: `${at}-${index}-${message.slice(0, 24)}`,
      at: stamp(at),
      atMs: at,
      level: asLogLevel(level),
      source: "kernel",
      message,
    }));
}

export const LOG_STREAM_CAP = 300;
export const IPC_STREAM_CAP = 300;

function capById<T extends { id: string }>(existing: T[], incoming: T[], cap: number): T[] {
  if (!incoming.length) return existing;
  const seen = new Set(existing.map((row) => row.id));
  const extra = incoming.filter((row) => !seen.has(row.id));
  if (!extra.length) return existing;
  const next = existing.concat(extra);
  return next.length > cap ? next.slice(-cap) : next;
}

export function appendLogLines(existing: LogLine[], incoming: LogLine[]): LogLine[] {
  return capById(existing, incoming, LOG_STREAM_CAP);
}

export function appendIpcLines(existing: IpcLine[], incoming: IpcLine[]): IpcLine[] {
  return capById(existing, incoming, IPC_STREAM_CAP);
}

const ERROR_LINE =
  /\b(error|fail(ed|ure)?|traceback|exception|uncaught|fatal|npm err!|exit code [1-9])/i;

/** Pull the last failing lines from the live log buffer. Does not spawn. */
export function summarizeLogErrors(lines: LogLine[], maxLines = 12): string {
  const hits = lines.filter(
    (line) => line.level === "error" || line.level === "warn" || ERROR_LINE.test(line.message),
  );
  if (!hits.length) return "";
  return hits
    .slice(-maxLines)
    .map((line) => `${line.at} [${line.level}] ${line.source} ${line.message}`)
    .join("\n");
}

export function filterLogLines(
  lines: LogLine[],
  options: { level?: LogLevel | "all"; source?: string | "all"; query?: string },
): LogLine[] {
  const level = options.level && options.level !== "all" ? options.level : null;
  const source = options.source && options.source !== "all" ? options.source : null;
  const query = String(options.query || "")
    .trim()
    .toLowerCase();
  return lines.filter((line) => {
    if (level && line.level !== level) return false;
    if (source && line.source !== source) return false;
    if (query && !`${line.source} ${line.message}`.toLowerCase().includes(query)) return false;
    return true;
  });
}

/** Rows that say the same thing as the one before them (same level, source and words) become one, with how often. Pure. */
export type FoldedLine = LogLine & { times: number };
const shape = (line: LogLine) =>
  `${line.level} ${line.source} ${line.message.replace(/\d+(?:\.\d+)?/g, "#")}`;
export function foldRepeats(lines: readonly LogLine[]): FoldedLine[] {
  const out: FoldedLine[] = [];
  let last = "";
  for (const line of lines) {
    const now = shape(line);
    if (out.length && now === last) out[out.length - 1] = { ...line, times: out.at(-1)!.times + 1 };
    else out.push({ ...line, times: 1 });
    last = now;
  }
  return out;
}

/** What came just before and after one line, from every source: usually where the reason of an error is. Pure. */
export function linesAround(lines: readonly LogLine[], id: string, reach = 12): LogLine[] {
  const at = lines.findIndex((line) => line.id === id);
  return at < 0 ? [] : lines.slice(Math.max(0, at - reach), at + reach + 1);
}

export const lineText = (line: Pick<LogLine, "at" | "level" | "source" | "message">): string =>
  `${line.at} [${line.level}] ${line.source} ${line.message}`;

/** A call that kept the window waiting this long is slow. */
export const SLOW_CALL_MS = 250;
export type CallFilter = "all" | "failed" | "slow";

export const filterCalls = (
  calls: readonly IpcLine[],
  filter: CallFilter,
  query: string,
): IpcLine[] => {
  const wanted = query.trim().toLowerCase();
  return calls.filter(
    (call) =>
      (filter === "all" || (filter === "failed" ? !call.ok : call.ms >= SLOW_CALL_MS)) &&
      (!wanted || `${call.channel} ${call.error ?? ""}`.toLowerCase().includes(wanted)),
  );
};

export type CallTotal = {
  channel: string;
  times: number;
  failed: number;
  /** The middle one. */
  typicalMs: number;
  slowestMs: number;
};

/** The calls by name, the slowest first. Pure. */
export function callTotals(calls: readonly IpcLine[]): CallTotal[] {
  const byName = new Map<string, IpcLine[]>();
  for (const call of calls) byName.set(call.channel, [...(byName.get(call.channel) ?? []), call]);
  return [...byName]
    .map(([channel, rows]) => {
      const ms = rows.map((row) => row.ms).sort((a, b) => a - b);
      return {
        channel,
        times: rows.length,
        failed: rows.filter((row) => !row.ok).length,
        typicalMs: ms[Math.floor((ms.length - 1) / 2)] ?? 0,
        slowestMs: ms.at(-1) ?? 0,
      };
    })
    .sort((a, b) => b.slowestMs - a.slowestMs || a.channel.localeCompare(b.channel));
}
