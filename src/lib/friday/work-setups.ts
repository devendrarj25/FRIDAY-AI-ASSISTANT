/**
 * The owner's work setups as the page and FRIDAY read them: a client of the Work Setups toolkit, which holds the one
 * store and every rule about what may be opened. A press on the page is the owner's own order, so an action he keeps
 * switched off for chat still works here; the main process asks before anything is changed or opened.
 */
import { invokeToolPack } from "./brain/tool-forge";

export const SETUPS_TOOL = "tools/applications/work-setups";

export type SetupParts = { quiet?: boolean; volume?: number; model?: string };
export type WorkSetup = {
  name: string;
  items: number;
  opens: string[];
  note?: string;
  with?: SetupParts;
  savedAt: string | null;
};
export type SetupItem = {
  what: string;
  name: string;
  opens: string;
  arguments?: string[];
  status?: string;
  why?: string;
};
export type SetupAnswer = {
  ok: boolean;
  error?: string;
  unsupported?: boolean;
  exists?: boolean;
  denied?: boolean;
  /** What the action said, its own fields. */
  value: Record<string, unknown>;
};

/** One action of the toolkit. A toolkit's own refusal comes back under `value`; both read the same here. */
export async function setupAction(
  action: string,
  input: Record<string, unknown> = {},
): Promise<SetupAnswer> {
  const answer = (await invokeToolPack(`${SETUPS_TOOL}#${action}`, input, {
    allowDisabled: true,
  })) as Record<string, unknown> & { ok: boolean };
  const value = (
    answer["value"] && typeof answer["value"] === "object" ? answer["value"] : {}
  ) as Record<string, unknown>;
  const flag = (key: string) => answer[key] === true || value[key] === true;
  const ok = answer.ok && value["ok"] !== false;
  const error = String(answer["error"] || value["error"] || "");
  return {
    ok,
    value,
    ...(ok ? {} : { error: error || "It did not work." }),
    ...(flag("unsupported") ? { unsupported: true } : {}),
    ...(flag("exists") ? { exists: true } : {}),
    ...(flag("denied") ? { denied: true } : {}),
  };
}

export async function listSetups(): Promise<WorkSetup[]> {
  const answer = await setupAction("list_setups");
  if (!answer.ok) throw new Error(answer.error);
  return (answer.value["setups"] as WorkSetup[] | undefined) ?? [];
}

/** Every setup in full, for the one backup file; nothing when there is none. */
export async function backupSetups(): Promise<{ ok: boolean; data?: unknown }> {
  const answer = await setupAction("list_setups", { full: true });
  const file = answer.value["file"] as { setups?: object } | undefined;
  return answer.ok && Object.keys(file?.setups ?? {}).length
    ? { ok: true, data: file }
    : { ok: answer.ok };
}

/** Adds the setups of a backup file whose name is not here yet; what is here stays as it is. */
export async function restoreSetups(value: unknown): Promise<{ ok: boolean; count?: number }> {
  const file = value as { setups?: Record<string, unknown> } | null;
  if (!file?.setups || typeof file.setups !== "object") return { ok: false };
  const here = new Set((await listSetups()).map((setup) => setup.name.toLowerCase()));
  const setups = Object.fromEntries(
    Object.entries(file.setups).filter(([name]) => !here.has(name.toLowerCase())),
  );
  if (!Object.keys(setups).length) return { ok: true, count: 0 };
  const answer = await setupAction("export_import", { mode: "import", data: { ...file, setups } });
  return { ok: answer.ok, count: Number(answer.value["imported"]) || 0 };
}

/** What a setup sets besides what it opens, in few words. */
export function partWords(
  parts: SetupParts | undefined,
  modelName?: (id: string) => string,
): string[] {
  if (!parts) return [];
  return [
    ...(parts.quiet === true
      ? ["FRIDAY keeps quiet"]
      : parts.quiet === false
        ? ["FRIDAY may speak"]
        : []),
    ...(parts.volume !== undefined ? [`sound ${parts.volume}%`] : []),
    ...(parts.model
      ? [
          parts.model === "auto"
            ? "model automatic"
            : `model ${modelName?.(parts.model) ?? parts.model}`,
        ]
      : []),
  ];
}

/** Setups to start from. They hold only web pages and the owner's own folders, so they work on any PC. */
export type ReadySetup = { name: string; note: string; open: string[]; with?: SetupParts };
export const READY_SETUPS: readonly ReadySetup[] = [
  {
    name: "Morning",
    note: "Weather, news and today's mail",
    open: [
      "https://mausam.imd.gov.in",
      "https://news.google.com/?hl=hi&gl=IN",
      "https://mail.google.com",
    ],
    with: { volume: 40 },
  },
  {
    name: "GST and tax",
    note: "The portals and your documents",
    open: [
      "https://www.gst.gov.in",
      "https://www.incometax.gov.in",
      "https://ewaybillgst.gov.in",
      "Documents",
    ],
    with: { quiet: true },
  },
  {
    name: "Tenders",
    note: "Government tender portals and your downloads",
    open: ["https://eprocure.gov.in", "https://gem.gov.in", "https://etenders.gov.in", "Downloads"],
  },
  {
    name: "Study",
    note: "Courses, a dictionary and your documents, without interruptions",
    open: [
      "https://swayam.gov.in",
      "https://ndl.iitkgp.ac.in",
      "https://www.wikipedia.org",
      "Documents",
    ],
    with: { quiet: true },
  },
  {
    name: "Meeting",
    note: "Calendar and mail, FRIDAY quiet, sound at 60",
    open: ["https://calendar.google.com", "https://mail.google.com", "Documents"],
    with: { quiet: true, volume: 60 },
  },
  {
    name: "Bank and bills",
    note: "Bills, train tickets and statements",
    open: ["https://www.bharatbillpay.com", "https://www.irctc.co.in", "Downloads"],
  },
  {
    name: "Code",
    note: "GitHub, docs and your documents, no interruptions",
    open: ["https://github.com", "https://developer.mozilla.org", "https://stackoverflow.com"],
    with: { quiet: true },
  },
  {
    name: "Evening",
    note: "Videos and music, sound at 50, FRIDAY may speak",
    open: ["https://www.youtube.com", "Videos", "Music"],
    with: { volume: 50, quiet: false },
  },
];
