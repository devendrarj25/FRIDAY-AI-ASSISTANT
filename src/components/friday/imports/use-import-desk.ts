/** What the Import page does with what comes in: bring it in, look at it, install it, and take it out again. */
import { useState } from "react";
import { toast } from "sonner";
import { askConfirm } from "@/lib/friday/ask-owner";
import {
  imports,
  type ImportItem,
  type ImportSource,
  type InstalledImport,
} from "@/lib/friday/import-engine";
import { governance } from "@/lib/friday/self/governance";
import { useImports } from "@/lib/friday/use-imports";

/** What may be chosen as target. Workspace takes everything; another one installs only that part of an import. */
export const TARGETS = [
  "Workspace",
  "Skills",
  "Plugins",
  "Modules",
  "Agents",
  "Workflows",
  "Models",
  "Tools",
  "Memory",
  "n8n",
] as const;

const AREAS: Record<string, readonly string[]> = {
  Skills: ["skills"],
  Plugins: ["plugins"],
  Modules: ["modules"],
  Agents: ["agents"],
  Workflows: ["workflows"],
  Models: ["models", "voices"],
  Tools: ["tools"],
  Memory: ["memory", "brain"],
  n8n: ["workflows"],
};

/** The part of an import its target asks for, and how much of it that is. Pure. */
export function wantedPart(item: Pick<ImportItem, "target" | "areas">): {
  areas: string[];
  inside: number;
  outside: number;
} {
  const wanted = AREAS[item.target] ?? [];
  const all = item.areas ?? [];
  const inside = all.filter((row) => wanted.includes(row.area));
  const count = (rows: readonly { files: number }[]) => rows.reduce((n, row) => n + row.files, 0);
  if (!wanted.length) return { areas: [], inside: count(all), outside: 0 };
  return {
    areas: inside.map((row) => row.area),
    inside: count(inside),
    outside: count(all) - count(inside),
  };
}

const why = (failure: unknown) =>
  failure instanceof Error && failure.message ? failure.message : "It did not work.";

export function useImportDesk() {
  const state = useImports();
  const [target, setTarget] = useState<string>("Workspace");
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());

  const act = async (key: string, job: () => Promise<void>) => {
    setBusy((now) => new Set(now).add(key));
    try {
      await job();
    } catch (failure) {
      toast.error(why(failure));
    } finally {
      setBusy((now) => {
        const next = new Set(now);
        next.delete(key);
        return next;
      });
    }
  };

  /** Says what came in, or why nothing did. */
  const say = (item: ImportItem | null) => {
    if (!item) toast.error("Import failed", { description: "Nothing in it was recognised." });
    else if (item.status === "error")
      toast.error("Import failed", { description: item.message || item.name });
    else
      toast.success(`Imported ${item.name}`, {
        description: item.message || `${item.fileCount} files recognised`,
      });
    return item && item.status !== "error" ? item : null;
  };

  return {
    ...state,
    busyWith: (key: string) => busy.has(key),
    target,
    setTarget,
    takeFiles: async (list: FileList | File[], source: ImportSource = "upload") => {
      let taken: ImportItem | null = null;
      await act("take", async () => {
        taken = say(await imports.importFiles(list, target, source));
      });
      return taken as ImportItem | null;
    },
    /** The native picker of the desktop app; `null` means there is none and the browser's own is to be opened. */
    pick: async (kind: "zip" | "folder"): Promise<ImportItem | "none" | "cancelled"> => {
      let answer: ImportItem | "none" | "cancelled" = "cancelled";
      await act(`pick:${kind}`, async () => {
        const item =
          kind === "zip"
            ? await imports.importPickedZip(target)
            : await imports.importPickedFolder(target);
        if (item === null) answer = "none";
        else if (item !== "cancelled") answer = say(item) ?? "cancelled";
      });
      return answer;
    },
    fromAddress: async (address: string, token: string) => {
      let taken: ImportItem | null = null;
      await act("address", async () => {
        try {
          taken = say(await imports.importUrl(address.trim(), target, token.trim() || undefined));
        } catch (failure) {
          toast.error("Import failed", { description: why(failure) });
        }
      });
      return taken as ImportItem | null;
    },
    paste: () =>
      act("paste", async () => {
        try {
          say(await imports.importClipboard(await navigator.clipboard.readText(), target));
        } catch (failure) {
          toast.error("Clipboard import failed", { description: why(failure) });
        }
      }),

    verify: (item: ImportItem) =>
      act(`verify:${item.id}`, async () => {
        const result = await imports.verify(item.id);
        if ("skipped" in result && result.skipped)
          toast.info("Nothing to test here", { description: result.error });
        else if (result.ok)
          toast.success("FRIDAY's own checks pass with it", { description: item.name });
        else toast.error(`${item.name} did not pass`, { description: result.error });
      }),
    verifyPacks: (item: ImportItem) =>
      act(`packs:${item.id}`, async () => {
        const result = await imports.verifyPacks(item.id);
        const packs = result.packs ?? [];
        const failed = packs.filter((pack) => !pack.ok && !pack.skipped);
        if (!result.ok)
          toast.error(`${failed.length || "The"} pack(s) of ${item.name} did not pass`, {
            description:
              failed.map((pack) => `${pack.id}: ${pack.detail}`).join("\n") || result.error,
          });
        else if (!packs.length) toast.info(`${item.name} holds no pack to run.`);
        else toast.success(`${packs.length} pack(s) passed their own test.`);
      }),
    install: async (item: ImportItem) => {
      const part = wantedPart(item);
      const narrowed = item.target in AREAS;
      let areas: string[] = [];
      if (narrowed && part.inside && part.outside) {
        const yes = await askConfirm({
          title: `Install only the ${item.target} part of ${item.name}?`,
          lines: [
            `You chose ${item.target} for it: ${part.inside} file(s) go in.`,
            `${part.outside} other file(s) stay out. Import it again for Workspace to take everything.`,
          ],
          confirmLabel: "Install that part",
        });
        if (!yes) return;
        areas = part.areas;
      } else if (narrowed && !part.inside && item.areas?.length) {
        const yes = await askConfirm({
          title: `${item.name} holds nothing for ${item.target}`,
          lines: [
            `FRIDAY recognised: ${item.areas.map((row) => `${row.area} (${row.files})`).join(", ")}.`,
            "Install it where it belongs instead?",
          ],
          confirmLabel: "Install all of it",
        });
        if (!yes) return;
      }
      await act(`install:${item.id}`, async () => {
        const result = await imports.installNow(item.id, areas.length ? { areas } : {});
        if ("pending" in result && result.pending)
          toast.success("It passed its test and waits for your yes", {
            description: "The approval stands at the top of this page.",
          });
        else if (result.ok) toast.success(`${item.name} is installed.`);
        else toast.error(`${item.name} was not installed`, { description: result.error });
      });
    },
    /** The owner's answer to an install that waits, given here instead of on the Tasks page. */
    decide: (approval: string, yes: boolean) => governance.decide(approval, yes),
    remove: async (item: ImportItem) => {
      const yes = await askConfirm({
        title: `Take ${item.name} off the list?`,
        lines: ["Nothing of it is installed. Import it again when you need it."],
        confirmLabel: "Remove",
        destructive: true,
      });
      if (yes) imports.remove(item.id);
    },
    undoInstall: async (row: InstalledImport) => {
      const yes = await askConfirm({
        title: `Roll back ${row.name}?`,
        lines: [
          "Its files are taken out of FRIDAY and what they replaced is put back.",
          "Changes you made to those files since then are lost.",
        ],
        confirmLabel: "Roll back",
        destructive: true,
      });
      if (!yes) return;
      await act(`undo:${row.id}`, async () => {
        const done = await imports.undoInstall(row.id);
        if (done.ok) toast.success(`${row.name} is rolled back.`);
        else toast.error(`${row.name} was not rolled back`, { description: done.error });
      });
    },
  };
}

export type ImportDesk = ReturnType<typeof useImportDesk>;
