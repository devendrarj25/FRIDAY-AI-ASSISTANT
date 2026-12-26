/** What a project reads: collections given to it, and single paths, addresses and Library files. */
import { useEffect, useState, useSyncExternalStore } from "react";
import { BookMarked, Library as LibraryIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/friday/ui";
import { collections } from "@/lib/friday/collections";
import { deferEffect } from "@/lib/friday/defer-effect";
import { pickProjectFolder } from "@/lib/friday/desktop";
import { library, type LibraryRecord } from "@/lib/friday/library-engine";
import { projectWorkspaces, type ProjectWorkspace } from "@/lib/friday/project-workspace-engine";
import { SMALL_BUTTON } from "../tools/tool-button";
import type { Projects } from "./use-projects";

const SELECT =
  "h-8 max-w-[16rem] rounded-ctl border border-border bg-surface px-2 text-meta disabled:opacity-50";

export function ProjectSources({ row, projects }: { row: ProjectWorkspace; projects: Projects }) {
  const sets = useSyncExternalStore(
    collections.subscribe,
    collections.getSnapshot,
    collections.getSnapshot,
  );
  const [label, setLabel] = useState("");
  const [place, setPlace] = useState("");
  const [files, setFiles] = useState<LibraryRecord[]>(() => library.list());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const off = library.subscribe(() => setFiles(library.list()));
    const stop = deferEffect(() => collections.load());
    return () => {
      off();
      stop();
    };
  }, []);
  const target = { kind: "project" as const, id: row.id, name: row.name };
  const given = sets.items.filter((set) =>
    set.given.some((to) => to.kind === "project" && to.id === row.id),
  );
  const free = sets.items.filter((set) => !given.includes(set));

  const during = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      toast.error(String((error as Error)?.message ?? error));
    } finally {
      setBusy(false);
    }
  };
  const give = (id: string, on: boolean) =>
    during(async () => {
      const done = await collections.change(on ? "give" : "take", { id, to: target });
      if (!done.ok) throw new Error(done.error);
      toast.success(
        on ? `${done.item?.name} is used in ${row.name}.` : `${done.item?.name} is taken back.`,
      );
    });
  /** The single sources as one collection: read, asked and kept up to date together. */
  const collect = () =>
    during(async () => {
      const made = await collections.change("create", {
        name: `${row.name} sources`,
        about: `The sources of the project ${row.name}.`,
        sources: row.sources.flatMap((source) =>
          source.libraryId
            ? [{ kind: "library", ref: source.libraryId }]
            : source.url
              ? [{ kind: "web", ref: source.url }]
              : source.path
                ? [{ ref: source.path }]
                : [],
        ),
        given: [target],
      });
      if (!made.ok || !made.item) throw new Error(made.error);
      const read = await collections.refresh({ id: made.item.id });
      const lost = made.refused?.length ?? 0;
      const failed = "failed" in read ? (read.failed?.length ?? 0) : 0;
      if (lost + failed)
        toast.warning(
          `${made.item.name} is made. ${lost + failed} could not be read; open it to see why.`,
        );
      else toast.success(`${made.item.name} is made and used in this project.`);
    });
  const add = () => {
    const at = place.trim();
    if (!at) return;
    const web = /^https?:\/\//i.test(at);
    projectWorkspaces.addSource(row.id, {
      label:
        label.trim() ||
        (web
          ? at.replace(/^https?:\/\/(?:www\.)?/i, "").split(/[/?#]/)[0]!
          : at.split(/[\\/]/).filter(Boolean).slice(-1)[0]) ||
        at,
      selected: true,
      ...(web ? { url: at } : { path: at }),
    });
    setLabel("");
    setPlace("");
    toast.success("Added.");
  };
  const addFolder = () =>
    during(async () => {
      if (!projects.desktop) throw new Error("Pick a disk folder is desktop-only.");
      const picked = await pickProjectFolder();
      if (!picked) return;
      projectWorkspaces.addSource(row.id, {
        label: picked.split(/[\\/]/).filter(Boolean).slice(-1)[0] || "Folder",
        path: picked,
        selected: true,
      });
      toast.success("Added.");
    });
  const addFile = (id: string) =>
    during(async () => {
      const file = files.find((item) => item.id === id);
      if (!file) return;
      if (!file.text) await library.fetchText(file.id);
      projectWorkspaces.addSource(row.id, { label: file.name, libraryId: file.id, selected: true });
      projectWorkspaces.refreshLibrarySources(row.id);
      toast.success(`Pinned Library ${file.name}.`);
    });

  return (
    <div className="space-y-5">
      <section className="space-y-2" aria-label="Collections in this project">
        <div className="flex flex-wrap items-center gap-2">
          <BookMarked className="size-4 text-primary" aria-hidden="true" />
          <h3 className="text-sm text-foreground">Collections</h3>
          <span className="text-note text-muted-foreground">
            their words are searched on every question in this project
          </span>
          <select
            aria-label="Use a collection in this project"
            className={`${SELECT} ml-auto`}
            value=""
            disabled={busy || !free.length}
            onChange={(event) => void give(event.target.value, true)}
          >
            <option value="">{free.length ? "Use a collection…" : "No other collection"}</option>
            {free.map((set) => (
              <option key={set.id} value={set.id}>
                {set.name}
              </option>
            ))}
          </select>
        </div>
        {given.length ? (
          <ul className="space-y-1">
            {given.map((set) => (
              <li
                key={set.id}
                className="flex items-center gap-2 rounded-ctl border border-border px-2 py-1 text-meta"
              >
                <span className="min-w-0 flex-1 truncate">
                  {set.name}{" "}
                  <span className="text-muted-foreground">{set.files.toLocaleString()} files</span>
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  aria-label={`Open ${set.name} in Library`}
                  onClick={() =>
                    projects.goTo("/library", { section: "collections", item: set.id })
                  }
                >
                  Open
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  disabled={busy}
                  aria-label={`Take back ${set.name}`}
                  onClick={() => give(set.id, false)}
                >
                  Take back
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-note text-muted-foreground">
            {sets.supported
              ? "None yet. A collection holds files, folders and web pages, and is read again when a file changes."
              : "Collections are kept by the desktop app."}
          </p>
        )}
      </section>
      <section className="space-y-2" aria-label="Single sources">
        <div className="flex flex-wrap items-center gap-2">
          <LibraryIcon className="size-4 text-primary" aria-hidden="true" />
          <h3 className="text-sm text-foreground">Single sources</h3>
          <span className="text-note text-muted-foreground">
            ticked ones are told to Chat and Auto
          </span>
          {row.sources.length && sets.supported ? (
            <Button
              size="sm"
              variant="outline"
              className={`${SMALL_BUTTON} ml-auto`}
              disabled={busy}
              title="So their words are read and searched, not only named"
              onClick={() => collect()}
            >
              Make a collection of them
            </Button>
          ) : null}
        </div>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
        >
          <Input
            value={place}
            onChange={(event) => setPlace(event.target.value)}
            aria-label="Disk path or web address"
            placeholder="Disk path or https://…"
            className="h-8 min-w-[200px] flex-1 text-meta"
          />
          <Input
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            aria-label="Label of the source"
            placeholder="Label"
            className="h-8 max-w-[140px] text-meta"
          />
          <Button
            size="sm"
            variant="outline"
            type="submit"
            disabled={!place.trim()}
            title={place.trim() ? undefined : "Write a path or an address first"}
          >
            Add source
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => addFolder()}>
            Add folder from disk
          </Button>
          <select
            aria-label="Add from Library"
            className={SELECT}
            value=""
            disabled={busy || !files.length}
            onChange={(event) => void addFile(event.target.value)}
          >
            <option value="">{files.length ? "Add from Library…" : "The Library is empty"}</option>
            {files.slice(0, 300).map((file) => (
              <option key={file.id} value={file.id}>
                {file.name}
                {file.pinnedForAuto ? " (pinned Auto)" : ""}
              </option>
            ))}
          </select>
        </form>
        {row.sources.length ? (
          <ul className="space-y-1 text-meta">
            {row.sources.map((source) => (
              <li
                key={source.id}
                className="flex items-center gap-2 rounded-ctl border border-border px-2 py-1"
              >
                <Checkbox
                  checked={source.selected}
                  aria-label={`Use ${source.label}`}
                  onCheckedChange={(on) =>
                    projectWorkspaces.toggleSource(row.id, source.id, on === true)
                  }
                />
                <span
                  className="min-w-0 flex-1 truncate"
                  title={source.path ?? source.url ?? source.libraryId}
                >
                  {source.label}{" "}
                  <span className="text-muted-foreground">
                    {source.libraryId ? "Library file" : (source.url ?? source.path)}
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  className={SMALL_BUTTON}
                  aria-label={`Remove ${source.label}`}
                  onClick={() => {
                    const before = row.sources;
                    projectWorkspaces.save({
                      id: row.id,
                      sources: before.filter((item) => item.id !== source.id),
                    });
                    toast.success(`Removed ${source.label}. The file itself was not touched.`, {
                      action: {
                        label: "Undo",
                        onClick: () => projectWorkspaces.save({ id: row.id, sources: before }),
                      },
                    });
                  }}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            icon={LibraryIcon}
            title="No single sources"
            hint="Add a path, an address, or a Library file."
          />
        )}
      </section>
    </div>
  );
}
