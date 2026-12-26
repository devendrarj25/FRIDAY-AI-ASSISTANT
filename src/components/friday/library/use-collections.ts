/** The collections for the Library page: the live list, and everything its buttons do. */
import { useCallback, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { askConfirm, askText } from "@/lib/friday/ask-owner";
import {
  collections,
  type Collection,
  type CollectionAnswer,
  type CollectionSource,
  type CollectionTarget,
  type NewSource,
} from "@/lib/friday/collections";
import { useLivePoll } from "@/lib/friday/use-live-poll";

const many = (n: number, one: string) => `${n.toLocaleString()} ${n === 1 ? one : `${one}s`}`;

export function useCollections() {
  const state = useSyncExternalStore(
    collections.subscribe,
    collections.getSnapshot,
    collections.getSnapshot,
  );
  /** What works now: "create", "read:<source>", "all". */
  const [busy, setBusy] = useState<string | null>(null);
  // Files FRIDAY read again elsewhere (chat, an agent) and sets made by saying so show up by themselves.
  useLivePoll("collections.list", () => collections.load(), 30_000, state.supported);

  const during = useCallback(async <T>(key: string, work: () => Promise<T>): Promise<T> => {
    setBusy(key);
    try {
      return await work();
    } finally {
      setBusy(null);
    }
  }, []);
  const said = (answer: CollectionAnswer, done: string): boolean => {
    if (answer.ok) toast.success(done);
    else toast.error(answer.error ?? "That did not work.");
    return answer.ok;
  };

  /** Reads sources and says how it went, with every reason. */
  const readAgain = (row: Pick<Collection, "id" | "name">, sources: string[] = []) =>
    during(sources.length === 1 ? `read:${sources[0]}` : `read:${row.id}`, async () => {
      const read = await collections.refresh({
        id: row.id,
        ...(sources.length ? { sources } : {}),
      });
      if (!read.ok) return void toast.error(read.error ?? "It could not be read.");
      const failed = "failed" in read ? (read.failed ?? []) : [];
      const now = collections.getSnapshot().items.find((item) => item.id === row.id);
      if (failed.length)
        toast.error(
          `Not read: ${failed.map((item) => `${item.title} (${item.error})`).join("; ")}`,
        );
      else toast.success(`${row.name}: ${many(now?.files ?? 0, "file")} read.`);
    });

  const add = async (row: Collection, sources: NewSource[]): Promise<boolean> => {
    if (!sources.length) return false;
    const done = await during(`add:${row.id}`, () =>
      collections.change("add", { id: row.id, sources }),
    );
    for (const no of done.refused ?? []) toast.error(`${no.what}: ${no.error}`);
    if (!done.ok) {
      if (!done.refused?.length) toast.error(done.error ?? "Nothing was added.");
      return false;
    }
    if (done.added?.length)
      await readAgain(
        row,
        done.added.map((source) => source.id),
      );
    return true;
  };
  const addPicked = async (row: Collection, what: "files" | "folder") => {
    const picked = await collections.pick(what).catch((error: unknown) => {
      toast.error(`The window to choose from did not open: ${String((error as Error)?.message)}`);
      return [];
    });
    return add(row, picked);
  };
  const addPage = async (row: Collection) => {
    const url = await askText({
      title: "Add a web page",
      label: "Address of the page",
      placeholder: "https://",
      lines: ["FRIDAY reads its words now, and again after a week when you ask about it."],
      confirmLabel: "Add",
      check: (value) =>
        /^https?:\/\/[^\s/]+\.[^\s/]+/i.test(value.trim())
          ? ""
          : "It starts with https:// or http://",
    });
    return url === null ? false : add(row, [{ kind: "web", ref: url.trim() }]);
  };

  const create = (input: {
    name: string;
    about?: string;
    private?: boolean;
    starter?: string;
  }): Promise<Collection | null> =>
    during("create", async () => {
      const made = await collections.change("create", input);
      if (!made.ok || !made.item) {
        toast.error(made.error ?? "It was not made.");
        return null;
      }
      toast.success(`${made.item.name} is made. Add files to it next.`);
      return made.item;
    });

  const remove = async (row: Collection): Promise<boolean> => {
    const yes = await askConfirm({
      title: `Remove ${row.name}?`,
      lines: row.builtIn
        ? ["The guide comes with the app. You can show it again from Removed collections."]
        : [
            "Your files stay where they are. You can bring the collection back from Removed collections.",
            ...(row.given.length
              ? [
                  `It is given to ${row.given.map((to) => (to.kind === "chat" ? "chat" : to.name || to.id)).join(", ")}.`,
                ]
              : []),
          ],
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!yes) return false;
    const done = await during(`remove:${row.id}`, () =>
      collections.change("remove", { id: row.id }),
    );
    if (!done.ok) return said(done, "");
    toast.success(`${row.name} is removed.`, {
      action: { label: "Undo", onClick: () => void restore(row) },
    });
    return true;
  };
  const restore = async (row: { id: string; name: string }) =>
    said(await collections.change("restore", { id: row.id }), `${row.name} is back.`);
  const forget = async (row: { id: string; name: string }) => {
    const yes = await askConfirm({
      title: `Delete ${row.name} for good?`,
      lines: ["The list and the words FRIDAY read are deleted. Your files are not touched."],
      confirmLabel: "Delete for good",
      destructive: true,
    });
    if (yes) said(await collections.change("forget", { id: row.id }), `${row.name} is deleted.`);
  };

  const drop = async (row: Collection, source: CollectionSource) => {
    const done = await during(`drop:${source.id}`, () =>
      collections.change("drop", { id: row.id, sources: [source.id] }),
    );
    if (!done.ok) return void said(done, "");
    toast.success(`${source.title} is out of ${row.name}. The file itself was not touched.`, {
      action: {
        label: "Undo",
        onClick: () =>
          void add(row, [
            { kind: source.kind, ref: source.ref, private: source.private } as NewSource,
          ]),
      },
    });
  };
  const mark = async (row: Collection, source: CollectionSource, on: boolean) =>
    said(
      await collections.change("mark", { id: row.id, source: source.id, private: on }),
      on ? `${source.title} stays on this PC.` : `${source.title} is not marked private any more.`,
    );
  const update = async (
    row: Collection,
    patch: { name?: string; about?: string; private?: boolean },
    done = "Saved.",
  ) =>
    said(
      await during(`save:${row.id}`, () => collections.change("update", { id: row.id, ...patch })),
      done,
    );
  const give = async (row: Collection, to: CollectionTarget) =>
    said(
      await collections.change("give", { id: row.id, to }),
      `${row.name} is given to ${to.kind === "chat" ? "chat" : to.name || to.id}.`,
    );
  const take = async (row: Collection, to: CollectionTarget) =>
    said(
      await collections.change("take", { id: row.id, to }),
      `${row.name} is taken back from ${to.kind === "chat" ? "chat" : to.name || to.id}.`,
    );
  const open = async (ref: string) => {
    const done = await collections.open(ref);
    if (!done.ok) toast.error(done.error ?? "It could not be opened.");
  };
  const saveFile = (ids: string[] = []) =>
    during("save-file", async () => {
      const done = await collections.saveFile(ids);
      if (done.ok)
        toast.success(
          `${many(("count" in done && done.count) || 0, "collection")} saved. The files themselves are not in it.`,
        );
      else if (done.error !== "cancelled") toast.error(done.error ?? "Not saved.");
    });
  const loadFile = () =>
    during("load-file", async () => {
      const done = await collections.loadFile();
      if (!done.ok) {
        if (done.error !== "cancelled") toast.error(done.error ?? "Not loaded.");
        return;
      }
      const line = [
        done.added?.length
          ? `Loaded ${done.added.join(", ")}. A chat or an agent uses it once you give it there.`
          : "Nothing new was in it.",
        done.kept?.length ? `Left as they are: ${done.kept.join(", ")}.` : "",
        done.lost?.length ? `Not taken: ${done.lost.join("; ")}` : "",
      ]
        .filter(Boolean)
        .join(" ");
      if (done.lost?.length) toast.warning(line);
      else toast.success(line);
    });
  const reload = () => during("all", () => collections.load());

  return {
    ...state,
    busy,
    reload,
    readAgain,
    add,
    addPicked,
    addPage,
    create,
    remove,
    restore,
    forget,
    drop,
    mark,
    update,
    give,
    take,
    open,
    saveFile,
    loadFile,
  };
}
export type CollectionsState = ReturnType<typeof useCollections>;
