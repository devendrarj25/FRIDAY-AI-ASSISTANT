/** The projects for their page: the live list, and everything its buttons do. */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { askConfirm, askText } from "@/lib/friday/ask-owner";
import { brain } from "@/lib/friday/brain-engine";
import { isDesktopApp, pickProjectFolder, revealWorkspaceFolder } from "@/lib/friday/desktop";
import { installer } from "@/lib/friday/installer-engine";
import { kernelApi } from "@/lib/friday/kernel-api";
import { sendBrowserCommand } from "@/lib/friday/live-browser";
import {
  formatProjectExtra,
  formatProjectWorkspaceExtra,
  publishProjectWorkspaceSession,
  registerProjectWorkspaceAsk,
} from "@/lib/friday/project-workspace-awareness";
import {
  fingerprintFromFiles,
  projectWorkspaces,
  unsignedBinaryHonesty,
  type ProjectKind,
  type ProjectWorkspace,
} from "@/lib/friday/project-workspace-engine";
import { terminalCd, terminalRoot } from "@/lib/friday/terminal";
import { useLivePoll } from "@/lib/friday/use-live-poll";

const why = (error: unknown) => String((error as Error)?.message ?? error);

/** When something was done to a project; the clock is injectable so a test needs no real time. */
export function activityUpdatedAt(now: () => number = Date.now): number {
  return now();
}

type Snap = { items: ProjectWorkspace[]; activeId: string | null };
let cached: Snap = { items: [], activeId: null };
let stamp: string | null = null;
/** The list as one value that changes only when a project does, for useSyncExternalStore. */
function snapshot(): Snap {
  const items = projectWorkspaces.list(true);
  const activeId = projectWorkspaces.activeId();
  const next = `${activeId}|${items
    .map(
      (row) =>
        `${row.id}:${row.updatedAt}:${row.archived}:${row.handsOffAuto}:${row.knowledge.length}:${row.sources.length}:${row.activity.updatedAt}`,
    )
    .join("|")}`;
  if (next !== stamp) {
    stamp = next;
    // A copy: the store changes its rows in place, and a list that looks the same would not be drawn again.
    cached = { items: items.map((row) => ({ ...row })), activeId };
  }
  return cached;
}

export const isHandsOff = (row: ProjectWorkspace): boolean =>
  row.handsOffAuto || row.preferences.handsOffAuto;

/** The runtimes of a project's kind and whether this PC has them. */
export function runtimesOf(row: ProjectWorkspace) {
  return row.runtime.map((pkg) => {
    const entry = installer.entries().find((item) => item.pkg === pkg);
    return { pkg, status: entry ? installer.statusOf(entry) : "not in Install Manager catalog" };
  });
}

export function useProjects() {
  const desktop = isDesktopApp();
  const navigate = useNavigate();
  const { items, activeId } = useSyncExternalStore(projectWorkspaces.subscribe, snapshot, snapshot);
  const [busy, setBusy] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(!desktop);

  // Projects changed on disk or by FRIDAY elsewhere show up on their own.
  const poll = useLivePoll(
    "projects.refresh",
    async () => {
      if (desktop) await projectWorkspaces.refreshFromDesktop();
      setLoaded(true);
    },
    30_000,
    desktop,
  );
  const during = useCallback(async (key: string, work: () => Promise<void>) => {
    setBusy(key);
    try {
      await work();
    } catch (error) {
      toast.error(why(error));
    } finally {
      setBusy(null);
    }
  }, []);
  const reload = () =>
    during("reload", async () => {
      if (desktop) await projectWorkspaces.refreshFromDesktop();
      setLoaded(true);
      await poll.refresh();
    });

  useEffect(() => {
    registerProjectWorkspaceAsk((prompt) => {
      const result = brain.send(prompt, { extra: formatProjectExtra(), promptOrigin: "typed" });
      if (!result.accepted) toast.error(result.message || "FRIDAY is busy.");
    });
    return () => registerProjectWorkspaceAsk(null);
  }, []);
  const publish = useCallback(
    (tab: string) =>
      publishProjectWorkspaceSession({
        desktop,
        items,
        activeId,
        tab,
        dir: projectWorkspaces.dirPath(),
      }),
    [desktop, items, activeId],
  );

  const create = async (kind: ProjectKind, name: string): Promise<ProjectWorkspace | null> => {
    let made: ProjectWorkspace | null = null;
    await during("create", async () => {
      const done = await projectWorkspaces.add({ name: name.trim() || "Untitled project", kind });
      if (!done.ok || !done.item) throw new Error(done.error);
      made = done.item;
      toast.success(`Created ${done.item.name}. It is the project in use now.`);
    });
    return made;
  };
  const openFolder = async (): Promise<ProjectWorkspace | null> => {
    if (!desktop) {
      toast.error("Open folder is desktop-only — same as Sandbox.");
      return null;
    }
    let made: ProjectWorkspace | null = null;
    await during("folder", async () => {
      const picked = await pickProjectFolder();
      if (!picked) return;
      const done = await projectWorkspaces.add({
        name: picked.split(/[\\/]/).filter(Boolean).slice(-1)[0] || "Folder project",
        kind: "mixed",
        rootPath: picked,
      });
      if (!done.ok || !done.item) throw new Error(done.error);
      made = done.item;
      toast.success(`Opened ${done.item.name}. Its files stay where they are.`);
    });
    return made;
  };
  const use = (row: ProjectWorkspace) => {
    const off = row.id === projectWorkspaces.activeId();
    projectWorkspaces.setActive(off ? null : row.id);
    toast.success(
      off
        ? `${row.name} is no longer in use.`
        : `${row.name} is in use: chat reads its instructions.`,
    );
  };
  const rename = async (row: ProjectWorkspace) => {
    const name = await askText({
      title: "Rename the project",
      label: "Name",
      value: row.name,
      confirmLabel: "Rename",
    });
    if (name === null || name.trim() === row.name) return;
    projectWorkspaces.save({ id: row.id, name: name.trim() });
    toast.success(`It is called ${name.trim()} now.`);
  };
  const duplicate = (row: ProjectWorkspace) => {
    const copy = projectWorkspaces.duplicate(row.id);
    if (copy) toast.success(`Duplicated as ${copy.name}, with a folder of its own.`);
    else toast.error("It could not be duplicated.");
    return copy;
  };
  const archive = (row: ProjectWorkspace) => {
    projectWorkspaces.archive(row.id, !row.archived);
    toast.success(row.archived ? `${row.name} is back.` : `${row.name} is archived.`, {
      ...(row.archived
        ? {}
        : { action: { label: "Undo", onClick: () => projectWorkspaces.archive(row.id, false) } }),
    });
  };
  const remove = async (row: ProjectWorkspace): Promise<boolean> => {
    const own = row.rootPath.replace(/\\/g, "/").includes(`/projects/${row.id}/`);
    const yes = await askConfirm({
      title: `Delete the project ${row.name}?`,
      lines: [
        own || !row.rootPath
          ? "Its instructions, knowledge and the files FRIDAY made in it go to the Recycle Bin."
          : `Its instructions and knowledge are deleted. Your folder ${row.rootPath} is not touched.`,
        "Archive hides it instead, with nothing deleted.",
      ],
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!yes) return false;
    let gone = false;
    await during(`delete:${row.id}`, async () => {
      const done = await projectWorkspaces.discard(row.id);
      if (!done.ok) throw new Error(done.error);
      gone = true;
      toast.success(`${row.name} is deleted.${done.binned ? " It is in the Recycle Bin." : ""}`);
    });
    return gone;
  };
  const handsOff = (row: ProjectWorkspace) => {
    const next = !isHandsOff(row);
    projectWorkspaces.setHandsOff(row.id, next);
    toast.success(
      next
        ? `Auto mode keeps its hands off ${row.name}.`
        : `Auto mode may help in ${row.name} again.`,
    );
  };
  const reveal = async (row?: ProjectWorkspace) => {
    if (!desktop) return void toast.error("Folders open in the desktop app.");
    const done = await (row ? projectWorkspaces.reveal(row.id) : revealWorkspaceFolder("projects"));
    if (!done) toast.error("That folder is not there.");
  };

  const send = (row: ProjectWorkspace, prompt: string) => {
    const result = brain.send(prompt, {
      extra: formatProjectWorkspaceExtra(row),
      promptOrigin: "typed",
    });
    if (!result.accepted) toast.error(result.message || "FRIDAY is busy.");
    else toast.success("Sent to Chat.");
  };

  const installRequired = (row: ProjectWorkspace) => {
    if (!row.runtime.length) return void toast.error("This project has no runtime list yet.");
    let queued = 0;
    for (const pkg of row.runtime) {
      const entry = installer.entries().find((item) => item.pkg === pkg);
      if (!entry || installer.statusOf(entry) !== "Not installed") continue;
      if (installer.enqueue(pkg, "install")) queued += 1;
    }
    if (!queued) return void toast.success("Nothing is missing for this project.");
    toast.success(`${queued} waiting in the Install Manager.`);
    void navigate({ to: "/install-manager" });
  };
  const terminalHere = async (row: ProjectWorkspace) => {
    if (!desktop) return void toast.error("Terminal is desktop-only — same honesty as Sandbox.");
    if (!row.rootPath) return void toast.error("This project has no folder yet.");
    const moved = await terminalCd((await terminalRoot()) || row.rootPath, row.rootPath);
    if (!moved.ok)
      return void toast.error(
        moved.error ||
          "Terminal cannot leave the FRIDAY folder. Keep this project under FRIDAY_ROOT or open Terminal from Folders.",
      );
    toast.success("The Terminal stands in this project's folder.");
    void navigate({ to: "/terminal" });
  };
  /** What kind of code stands in the folder, and whether what runs it is on this PC. */
  const detect = (row: ProjectWorkspace, files: string[]) =>
    during(`detect:${row.id}`, async () => {
      const listing = files.length ? files : await projectWorkspaces.listFiles(row.id);
      const local = fingerprintFromFiles(listing);
      let kernel: string;
      try {
        const found = (await kernelApi.projects.detect())?.projects ?? [];
        const place = (value: unknown) =>
          String(value || "")
            .replace(/\\/g, "/")
            .toLowerCase();
        const root = place(row.rootPath);
        const match = found.find((item) => {
          const folder = place(item["path"]);
          return (
            folder &&
            root &&
            (root === folder || root.startsWith(`${folder}/`) || folder.startsWith(`${root}/`))
          );
        });
        kernel = match
          ? `Runs with ${String(match["language"] || "an unknown language")} from ${String(match["entry"] || "no start file")}; what it needs is ${match["runtimeInstalled"] ? "installed" : "not installed"}.`
          : "The AI service knows no start file for this folder.";
      } catch (error) {
        kernel = `The AI service could not look: ${why(error)}`;
      }
      const note = [
        local
          ? `Found ${local.file}: ${local.language}.`
          : listing.length
            ? "No file that names a language was found."
            : "The folder has no files yet.",
        kernel,
        unsignedBinaryHonesty(row.kind),
      ]
        .filter(Boolean)
        .join("\n");
      projectWorkspaces.save({
        id: row.id,
        activity: { ...row.activity, lastRunLog: note, updatedAt: activityUpdatedAt() },
      });
      toast.success("Looked at the folder. The result is on this page.");
    });
  const previewUrl = async (row: ProjectWorkspace) => {
    const url =
      row.activity.lastPreviewUrl ||
      row.sources.find(
        (source) => source.selected && source.url && /^https?:\/\//i.test(source.url),
      )?.url;
    if (!url) return void toast.error("No address yet. Add a web address under Sources first.");
    if (!desktop) return void toast.error("FRIDAY Browser is in the desktop app.");
    await navigate({ to: "/browser" });
    const result = await sendBrowserCommand({ action: "newTab", url });
    if (!result.ok) return void toast.error(result.error || "FRIDAY Browser is not open yet.");
    projectWorkspaces.save({
      id: row.id,
      activity: { ...row.activity, lastPreviewUrl: url, updatedAt: activityUpdatedAt() },
    });
    toast.success("Opened in FRIDAY Browser.");
  };

  return {
    desktop,
    items,
    activeId,
    loaded,
    busy,
    error: poll.error ?? null,
    reload,
    publish,
    create,
    openFolder,
    use,
    rename,
    duplicate,
    archive,
    remove,
    handsOff,
    reveal,
    send,
    installRequired,
    terminalHere,
    detect,
    previewUrl,
    go: (to: string) => void navigate({ to } as never),
    goTo: (to: string, search: Record<string, string>) => void navigate({ to, search } as never),
  };
}
export type Projects = ReturnType<typeof useProjects>;
