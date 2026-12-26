/** The Prompts tab's own state: the library, and every change of it with its toast and its Undo. */
import { useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { askConfirm } from "@/lib/friday/ask-owner";
import {
  promptAsSkill,
  promptLibrary,
  promptStore,
  type PromptChange,
  type SavedPrompt,
} from "@/lib/friday/prompt-library";
import { bringSkillMd } from "@/lib/friday/self/skill-keep";
import { saveTextFile } from "@/components/friday/modules/save-text-file";

export function usePrompts({ onSkill }: { onSkill: (id: string) => unknown }) {
  const state = useSyncExternalStore(promptStore.subscribe, promptStore.get, promptStore.get);
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());

  /** One change at a time per key; the list re-reads itself when main says it changed. */
  const hold = async <T>(key: string, job: () => Promise<T>): Promise<T> => {
    setBusy((now) => new Set(now).add(key));
    try {
      return await job();
    } finally {
      await promptStore.load();
      setBusy((now) => {
        const next = new Set(now);
        next.delete(key);
        return next;
      });
    }
  };
  const failed = (done: PromptChange, otherwise: string) => toast.error(done.error || otherwise);

  const mark = (prompt: SavedPrompt, change: { pinned?: boolean; hidden?: boolean }) =>
    hold(prompt.id, async () => {
      const done = await promptLibrary.mark(prompt.id, change);
      if (!done.ok) return void failed(done, "That was not saved.");
      if (change.hidden !== undefined)
        toast.success(
          change.hidden ? `${prompt.name} is hidden.` : `${prompt.name} is shown again.`,
        );
    });

  /** Deletes the owner's own; a shipped one is hidden, a changed one goes back to how it shipped. */
  const remove = async (prompt: SavedPrompt): Promise<boolean> => {
    if (prompt.origin === "friday") {
      await mark(prompt, { hidden: true });
      return true;
    }
    const yes = await askConfirm(
      prompt.base
        ? {
            title: `Put the original of ${prompt.name} back?`,
            lines: ["Your version is deleted. You can undo it right after."],
            confirmLabel: "Put it back",
            destructive: true,
          }
        : {
            title: `Delete ${prompt.name}?`,
            lines: ["It leaves your library and its word in chat stops working."],
            confirmLabel: "Delete",
            destructive: true,
          },
    );
    if (!yes) return false;
    return hold(prompt.id, async () => {
      const done = await promptLibrary.remove(prompt.id);
      if (!done.ok) {
        failed(done, "It was not deleted.");
        return false;
      }
      toast.success(
        done.original ? `${prompt.name} is as it shipped.` : `Deleted ${prompt.name}.`,
        {
          action: {
            label: "Undo",
            onClick: () =>
              void hold(prompt.id, async () => {
                const back = await promptLibrary.bringBack(done.undo);
                if (back.ok) toast.success(`${prompt.name} is back.`);
                else failed(back, "It could not be brought back.");
              }),
          },
        },
      );
      return true;
    });
  };

  const exportFile = (ids?: string[]) =>
    hold("export", async () => {
      const done = await promptLibrary.exportText(ids);
      if (!done.ok) return void toast.info(done.error || "There is nothing to export.");
      saveTextFile("friday-prompts.json", done.text ?? "", "application/json");
      toast.success(`Saved ${done.count} ${done.count === 1 ? "prompt" : "prompts"} to a file.`);
    });

  const importFiles = (files: readonly File[]) =>
    hold("import", async () => {
      for (const file of files) {
        const text = await file.text().catch(() => "");
        const read = async (overwrite: boolean) => {
          const done = await promptLibrary.importText(text, file.name, overwrite);
          const held = (done.skipped ?? []).filter((row) => /is saved/.test(row.reason));
          const other = (done.skipped ?? []).filter((row) => !/is saved/.test(row.reason));
          if (!done.ok && !held.length) return void failed(done, "That file could not be read.");
          const came = (done.added ?? 0) + (Number(done.replaced) || 0);
          const why = other
            .slice(0, 3)
            .map((row) => `${row.name}: ${row.reason}`)
            .join("\n");
          (came ? toast.success : toast.info)(
            `${file.name}: ${done.added ?? 0} added${done.replaced ? `, ${done.replaced} replaced` : ""}${held.length ? `, ${held.length} you have already` : ""}.`,
            {
              ...(why ? { description: why } : {}),
              ...(held.length && !overwrite
                ? {
                    duration: 12_000,
                    action: {
                      label: "Replace mine",
                      onClick: () => void hold("import", () => read(true)),
                    },
                  }
                : {}),
            },
          );
        };
        await read(false);
      }
    });

  const makeSkill = (prompt: SavedPrompt) =>
    hold(`skill:${prompt.id}`, async () => {
      const text = promptAsSkill(prompt);
      let made = await bringSkillMd(text);
      if (made.exists) {
        const yes = await askConfirm({
          title: "Replace the skill that is there?",
          lines: [`A skill of ${prompt.name} is installed already. Its version is kept.`],
          confirmLabel: "Replace",
        });
        if (!yes) return;
        made = await bringSkillMd(text, { replace: true });
      }
      if (!made.ok) return void toast.error(made.error || "The skill was not made.");
      toast.success(`Made the skill ${made.name ?? prompt.name}.`, {
        description: made.waiting ? made.reason || "It is off until you turn it on." : "",
        action: { label: "Open", onClick: () => void onSkill(made.id ?? "") },
      });
      await onSkill("");
    });

  return {
    ...state,
    prompts: state.library?.prompts ?? [],
    categories: state.library?.categories ?? [],
    working: (key: string) => busy.has(key),
    reload: () => hold("list", async () => undefined),
    hold,
    mark,
    remove,
    exportFile,
    importFiles,
    makeSkill,
  };
}

export type PromptsLive = ReturnType<typeof usePrompts>;
