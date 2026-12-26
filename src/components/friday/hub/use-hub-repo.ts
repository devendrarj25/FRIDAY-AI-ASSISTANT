/** The repositories of the Hub: which one is worked on, what is known of it, and every change of the list. */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { askConfirm } from "@/lib/friday/ask-owner";
import { deferEffect } from "@/lib/friday/defer-effect";
import {
  addHubConnection,
  createHubRepository,
  hubReposAvailable,
  listHubConnections,
  packagePushHub,
  pickHubFolder,
  pickHubZip,
  removeHubConnection,
  selectHubConnection,
  testHubConnection,
  type HubConnection,
  type HubConnectionList,
} from "@/lib/friday/hub-repos";

const why = (failure: unknown) =>
  failure instanceof Error && failure.message ? failure.message : "It did not work.";

export const repoName = (repo: HubConnection) =>
  repo.role === "self" ? "FRIDAY (this app)" : repo.label || repo.repo;

export function useHubRepo() {
  const desktop = hubReposAvailable();
  const [list, setList] = useState<HubConnection[] | null>(null);
  const [selectedId, setSelectedId] = useState("self");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  /** Goes up with every Refresh and every change of the repository: the sections read again. */
  const [turn, setTurn] = useState(0);

  const read = useCallback(async () => {
    const next = await listHubConnections().catch((failure) => ({
      ok: false as const,
      error: why(failure),
    }));
    if (!next.ok) {
      setError(next.error || "The list of repositories could not be read.");
      return false;
    }
    const rows = ("connections" in next && next.connections) || [];
    setError("");
    setList(rows);
    setSelectedId(("selectedId" in next && next.selectedId) || "self");
    return true;
  }, []);
  useEffect(() => {
    if (!desktop) return;
    return deferEffect(() => void read());
  }, [desktop, read]);

  const act = async (key: string, job: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try {
      await job();
    } catch (failure) {
      toast.error(why(failure));
    } finally {
      setBusy("");
    }
  };
  const again = async () => {
    const done = await read();
    setTurn((count) => count + 1);
    return done;
  };
  /** A list that changed may also have made a copy of the source on this PC, or not. */
  const checkout = (result: HubConnectionList) => {
    if (result.checkout && !result.checkout.ok)
      toast.error("No copy of its source could be made on this PC.", {
        description: result.checkout.error,
      });
    else if (result.checkout?.empty)
      toast.message("This GitHub repository has no commits yet. An empty copy is ready.");
  };

  const selected = list?.find((row) => row.id === selectedId) ?? list?.[0] ?? null;

  const packagePush = (kind: "zip" | "folder") =>
    act(kind, async () => {
      const picked = kind === "zip" ? await pickHubZip() : await pickHubFolder();
      const source =
        "file" in picked && picked.file
          ? { zip: picked.file }
          : "folder" in picked && picked.folder
            ? { folder: picked.folder }
            : null;
      if (!picked.ok || !source || !selected) return;
      const yes = await askConfirm({
        title: `Put this into ${selected.repo} and push it?`,
        lines: [
          Object.values(source)[0]!,
          "Its files become the first commit of the empty repository and go to GitHub.",
        ],
        confirmLabel: "Commit and push",
      });
      if (!yes) return;
      const result = await packagePushHub(source);
      if (!result.ok) {
        toast.error(result.error || "Package and push failed.");
        return;
      }
      if (result.pushed) toast.success(`Pushed to ${result.repo}`);
      else toast.warning(result.warning || "Committed on this PC only.");
      await again();
    });

  return {
    desktop,
    list,
    selected,
    role: selected?.role ?? "self",
    error,
    busy,
    turn,
    read,
    // The reason of a list that could not be read stands on the page.
    refresh: () =>
      act("refresh", async () => {
        if (await again()) toast.success("Repositories read again.");
      }),
    select: (id: string) =>
      act("select", async () => {
        const result = await selectHubConnection(id);
        if (!result.ok) {
          toast.error(result.error || "Could not select that repository.");
          return;
        }
        checkout(result);
        await again();
      }),
    test: (row: HubConnection) =>
      act(`test:${row.id}`, async () => {
        if (!row.repo) {
          toast.error("No repository is set for it", {
            description:
              row.role === "self" ? "Set FRIDAY's own repository in Settings, Updates." : undefined,
          });
          return;
        }
        const result = await testHubConnection(row.id);
        if (!result.ok) {
          toast.error(`${repoName(row)} did not answer`, { description: result.error });
          return;
        }
        toast.success(`Reachable: ${result.repo || row.repo}`, {
          ...(result.warning ? { description: result.warning } : {}),
        });
        await read();
      }),
    remove: async (row: HubConnection) => {
      const yes = await askConfirm({
        title: `Take ${repoName(row)} off the Hub?`,
        lines: [
          "Its stored token is forgotten. Nothing on GitHub changes, and its copy on this PC stays.",
        ],
        confirmLabel: "Remove from Hub",
        destructive: true,
      });
      if (!yes) return;
      await act(`remove:${row.id}`, async () => {
        const result = await removeHubConnection(row.id);
        if (!result.ok) {
          toast.error(result.error || "Could not remove that repository.");
          return;
        }
        toast.success(`${repoName(row)} is off the list.`);
        await again();
      });
    },
    /** True when it was added, so the form can be emptied. */
    add: async (repo: string, token: string): Promise<boolean> => {
      let added = false;
      await act("add", async () => {
        const result = await addHubConnection({
          repo: repo.trim(),
          ...(token.trim() ? { token: token.trim() } : {}),
        });
        if (!result.ok) {
          toast.error(result.error || "Could not add that repository.");
          return;
        }
        added = true;
        toast.success(result.reused ? "It is already on the list." : "Repository added.");
        checkout(result);
        await again();
      });
      return added;
    },
    create: async (name: string, isPrivate: boolean): Promise<boolean> => {
      const yes = await askConfirm({
        title: `Create ${name.trim()} on GitHub?`,
        lines: [
          `A new, empty, ${isPrivate ? "private" : "public"} repository in your own GitHub account.`,
          ...(isPrivate ? [] : ["Public: anyone can read what you push into it."]),
        ],
        confirmLabel: "Create it",
      });
      if (!yes) return false;
      let made = false;
      await act("create", async () => {
        const result = await createHubRepository({ name: name.trim(), private: isPrivate });
        if (!result.ok) {
          toast.error(result.error || "Could not create that repository.");
          return;
        }
        made = true;
        toast.success(`Created ${result.repo}`);
        checkout(result);
        await again();
      });
      return made;
    },
    packagePush,
  };
}

export type HubRepo = ReturnType<typeof useHubRepo>;
