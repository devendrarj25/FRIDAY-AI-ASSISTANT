/**
 * `window.friday` for the Library, Folders and Projects pages: the real electron modules (library, collections, project
 * workspaces) on throwaway folders. Faked are only the window that chooses files, the web and what opens a folder.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { makeTemp, removeTemp } from "./temp-dir";

const require_ = createRequire(import.meta.url);
// Electron modules answer loose JSON.
type Any = any;

export function filesDesktop() {
  const base = makeTemp("friday-files-page-");
  const root = path.join(base, "FRIDAY");
  const docs = path.join(base, "Documents");
  fs.mkdirSync(root);
  fs.mkdirSync(docs);
  const paths = require_("../../../electron/friday-paths.cjs") as Any;
  paths.setRoot(root);
  const library = require_("../../../electron/library.cjs") as Any;
  const projects = require_("../../../electron/project-workspaces.cjs") as Any;
  const runtime = require_("../../../electron/toolkit-runtime.cjs") as Any;
  const state = {
    picked: [] as string[],
    folder: null as string | null,
    web: {} as Record<string, string>,
    opened: [] as string[],
    /** The next answer of this method is a failure. */
    fail: "",
    saved: null as Any,
    missing: ["voices"] as string[],
    exists: true,
    root,
  };
  const store = require_("../../../electron/library-collections.cjs").createCollections({
    root: () => root,
    library,
    extract: (payload: Any) =>
      require_("../../../electron/document-extract.cjs").extractAsync(payload),
    page: async (url: string) =>
      state.web[url]
        ? { ok: true, contentType: "text/html", text: state.web[url] }
        : { ok: false, error: "The page did not answer." },
    checkRead: (place: string) =>
      runtime.resolveRead(
        { folders: { workspace: root, read: [place], write: [], readOnly: [] } },
        path.isAbsolute(place) ? place : path.join(docs, place),
      ),
    sensitivePath: runtime.isSensitivePath,
    looksPrivate: (text: string) =>
      require_("../../../electron/privacy-firewall.cjs").classify(text).level === "sensitive",
    ownFolders: async () => [docs],
    guide: path.resolve(import.meta.dirname, "../../../electron/collections-guide"),
  }) as Any;
  const scan = () => ({
    root,
    exists: state.exists,
    valid: true,
    present: [],
    missing: state.missing,
    scannedAt: 1_800_000_000_000,
    totals: { files: 12, folders: 5 },
    folders: [
      { name: "library", kind: "docs", files: 7, subfolders: 1, indexed: true },
      { name: "cache", kind: "other", files: 5, subfolders: 0, indexed: false },
      { name: "models", kind: "models", files: 0, subfolders: 2, indexed: false },
    ].map((row) => ({ ...row, path: path.join(root, row.name) })),
  });
  const plain = (value: unknown) => (value === undefined ? value : structuredClone(value));
  const doors: Record<string, (...args: Any[]) => unknown> = {
    libraryList: () => library.list(),
    libraryScan: () => library.scan(),
    libraryIngest: (payload: Any) => library.ingestAsync(payload),
    libraryGet: (id: string) => library.get(id),
    libraryDelete: (id: string) => library.remove(id),
    libraryReveal: (id: string) => (state.opened.push(id), true),
    libraryZip: (ids: string[]) => library.zipSelected(ids),
    libraryWrite: (payload: Any) => library.writeText(payload),
    libraryPin: (payload: Any) => library.pin(payload.id, payload.pinned),
    libraryPatch: (payload: Any) => library.patch(payload.id, payload),
    extractDocument: (payload: Any) =>
      require_("../../../electron/document-extract.cjs").extractAsync(payload),
    collectionsList: () => store.list(),
    collectionsChange: (op: string, input: Any) => store.change(op, input),
    collectionsRefresh: (options: Any) => store.refresh(options),
    collectionsSearch: (question: string, options: Any) => store.search(question, options),
    collectionsSuggest: (options: Any) => store.suggest(options),
    collectionsPick: () => state.picked,
    collectionsOpen: (ref: string) => (state.opened.push(ref), { ok: true }),
    collectionsSaveFile: (ids: string[]) => {
      state.saved = store.exportAll({ ids }).data;
      return { ok: true, path: "x", count: state.saved.items.length };
    },
    collectionsLoadFile: () => store.importAll(state.saved),
    collectionsImport: (data: Any) => store.importAll(data),
    projectList: () => projects.list(),
    projectSave: (payload: Any) => projects.save(payload),
    projectSetActive: (id: string | null) => projects.setActive(id),
    projectDelete: (id: string) => projects.discard(id),
    projectReveal: (id: string) => (state.opened.push(id), true),
    projectListFiles: (id: string) => projects.listFiles(id),
    projectReadFile: (payload: Any) => projects.readFileInProject(payload),
    projectWriteFile: (payload: Any) => projects.writeFileInProject(payload),
    projectPickFolder: () => state.folder,
    getWorkspaceRoot: () => root,
    scanWorkspace: () => scan(),
    repairWorkspace: () => ((state.missing = []), scan()),
    revealWorkspaceFolder: (folder?: string) => (
      state.opened.push(folder ?? "root"),
      folder !== "cache"
    ),
    pickFolder: () => state.folder,
    setWorkspaceRoot: (next: string) => next,
    listCapabilities: () => ({
      ok: true,
      scannedAt: 1,
      items: [
        { id: "agents/system/research", name: "Research", tree: "agents", enabled: true },
        { id: "skills/custom/letters", name: "Letters", tree: "skills", enabled: true },
      ],
    }),
  };
  const friday = {
    isDesktop: true,
    ...Object.fromEntries(
      Object.entries(doors).map(([name, door]) => [
        name,
        async (...args: unknown[]) => {
          if (state.fail === name) throw new Error("the disk is asleep");
          return plain(await door(...args.map(plain)));
        },
      ]),
    ),
  };
  Object.assign(window, { friday });
  return {
    root,
    docs,
    state,
    store,
    library,
    projects,
    put(name: string, text: string) {
      const file = path.join(docs, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return file;
    },
    close() {
      delete (window as { friday?: unknown }).friday;
      paths.setRoot(null);
      removeTemp(base);
    },
  };
}
