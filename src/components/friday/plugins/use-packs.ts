/** The Packs tab's own state: the packs, and every switch and change of them with its question, toast and Undo. */
import { useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { askConfirm } from "@/lib/friday/ask-owner";
import {
  importedWords,
  packs as calls,
  packStore,
  switchedWords,
  type Pack,
  type PackAnswer,
  type PackDraft,
} from "@/lib/friday/capability-packs";

/** Lines of a question before it sums up the rest. */
const MOST = 9;
const few = (lines: string[]) =>
  lines.length > MOST ? [...lines.slice(0, MOST), `…and ${lines.length - MOST} more.`] : lines;

/** What the owner reads before a pack goes on: what turns on, and what each of those asks. Pure. */
export function onQuestion(pack: Pack): string[] {
  const off = pack.items.filter((item) => !item.on && !item.missing);
  const asks = off.filter((item) => item.asks);
  return [
    `${off.length} of its ${pack.total} things turn on. What is on already stays as it is.`,
    ...few(asks.map((item) => `${item.name}: ${item.asks}.`)),
    "Turning the pack off puts every switch back to how it stands now.",
  ];
}

/** "14 of 30 on": how much of a pack works now. */
export const packState = (pack: Pack): { label: string; tone: "accent" | "warning" | "muted" } =>
  pack.on
    ? pack.onCount === pack.total
      ? { label: "on", tone: "accent" }
      : { label: `on, ${pack.total - pack.onCount} off`, tone: "warning" }
    : { label: "off", tone: "muted" };

export function usePacks() {
  const state = useSyncExternalStore(packStore.subscribe, packStore.get, packStore.get);
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());

  const hold = async <T>(key: string, job: () => Promise<T>): Promise<T> => {
    setBusy((now) => new Set(now).add(key));
    try {
      return await job();
    } finally {
      await packStore.load();
      setBusy((now) => {
        const next = new Set(now);
        next.delete(key);
        return next;
      });
    }
  };
  const said = (done: PackAnswer, on: boolean) => {
    const words = switchedWords(done, on);
    if (!done.ok) toast.error(words);
    else if (done.waiting?.length || done.refused?.length)
      toast.warning(words, { duration: 12_000 });
    else toast.success(words);
  };

  const turnOn = async (pack: Pack) => {
    const off = pack.items.filter((item) => !item.on && !item.missing);
    if (
      off.some((item) => item.asks) &&
      !(await askConfirm({
        title: `Turn on ${pack.name}?`,
        lines: onQuestion(pack),
        confirmLabel: "Turn on",
      }))
    )
      return;
    await hold(pack.id, async () => said(await calls.turnOn(pack.id), true));
  };
  const turnOff = (pack: Pack) =>
    hold(pack.id, async () => said(await calls.turnOff(pack.id), false));

  const save = (draft: PackDraft) => hold("save", () => calls.save(draft));
  const copy = (pack: Pack) =>
    hold(pack.id, async () => {
      const taken = new Set((state.packs ?? []).map((row) => row.name.toLowerCase()));
      let name = `My ${pack.name}`;
      for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `My ${pack.name} ${n}`;
      const done = await calls.save({
        name,
        about: pack.about,
        prompts: pack.prompts,
        items: pack.items.map((item) => item.id),
      });
      if (!done.ok) {
        toast.error(done.error || "It was not copied.");
        return "";
      }
      toast.success(`Made ${done.name}. It is yours to change.`);
      return done.id ?? "";
    });

  const remove = async (pack: Pack): Promise<boolean> => {
    if (
      !(await askConfirm({
        title: `Delete ${pack.name}?`,
        lines: [
          "Only the pack goes. What is in it stays installed, with its switches as they are.",
        ],
        confirmLabel: "Delete",
        destructive: true,
      }))
    )
      return false;
    return hold(pack.id, async () => {
      const done = await calls.remove(pack.id);
      if (!done.ok) {
        toast.error(done.error || "It was not deleted.");
        return false;
      }
      toast.success(`Deleted ${pack.name}.`, {
        action: {
          label: "Undo",
          onClick: () =>
            void hold(pack.id, async () => {
              const back = await calls.bringBack(done.undo);
              if (back.ok) toast.success(`${pack.name} is back.`);
              else toast.error(back.error || "It could not be brought back.");
            }),
        },
      });
      return true;
    });
  };

  const exportFile = (pack: Pack) =>
    hold(pack.id, async () => {
      const done = await calls.exportFile(pack.id);
      if (done.cancelled) return;
      if (!done.ok) return void toast.error(done.error || "The pack was not saved.");
      const left = (done.left ?? []).map((row) => `${row.name}: ${row.reason}`).join("\n");
      toast.success(
        `Saved ${pack.name} as one file.${done.added ? ` ${done.added} of your own things are in it.` : ""}`,
        { description: left ? `Left out:\n${left}` : (done.path ?? "") },
      );
    });
  const importFile = () =>
    hold("import", async () => {
      const done = await calls.importFile();
      if (done.cancelled) return "";
      if (!done.ok) {
        toast.error(done.error || "That pack could not be brought in.");
        return "";
      }
      toast.success(importedWords(done), { duration: 12_000 });
      return done.id ?? "";
    });

  return {
    ...state,
    working: (key: string) => busy.has(key),
    reload: () => hold("list", async () => undefined),
    turnOn,
    turnOff,
    save,
    copy,
    remove,
    exportFile,
    importFile,
  };
}

export type PacksLive = ReturnType<typeof usePacks>;
