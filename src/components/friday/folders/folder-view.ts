/** What the Folders list shows: the parts of the FRIDAY folder by their own names, in words, filtered. Pure. */
import type { NavPath } from "@/lib/friday/navigation";
import type { DetectedFolder, WorkspaceScan } from "@/lib/friday/workspace";

export type FolderRow = DetectedFolder & {
  /** Its place inside the FRIDAY folder, with forward slashes. */
  name: string;
  /** One line: what it is for. */
  about: string;
  /** Whose it is, in one word of the table of the folder ("Your data", "Comes with FRIDAY"). */
  whose?: string;
  /** The page that shows what is in it. */
  page?: { to: NavPath; label: string };
};

const KIND: Record<DetectedFolder["kind"], string> = {
  "code-root": "Code",
  docs: "Documents",
  data: "Data",
  models: "Models",
  other: "Other",
};
export const kindLabel = (kind: DetectedFolder["kind"]): string => KIND[kind];

/** The parts of the layout, said once. A folder that is not here is the owner's own. */
const KNOWN: Record<string, { about: string; page?: { to: NavPath; label: string } }> = {
  ai: { about: "Settings of the model services", page: { to: "/models", label: "Models" } },
  app: { about: "The installed program; an update replaces it" },
  assets: { about: "Pictures and recordings made for you" },
  backend: { about: "Room for a server part of your own" },
  browser: {
    about: "Settings of FRIDAY Browser",
    page: { to: "/browser", label: "FRIDAY Browser" },
  },
  core: { about: "Room for shared parts" },
  docs: { about: "Documentation" },
  experimental: { about: "Things being tried" },
  frontend: { about: "Room for a page of your own" },
  installer: {
    about: "Setup files, and the EXE you built",
    page: { to: "/install-manager", label: "Install Manager" },
  },
  preferences: { about: "Your choices", page: { to: "/settings", label: "Settings" } },
  providers: { about: "Settings of model providers", page: { to: "/models", label: "Models" } },
  state: { about: "Your chats and where each page was left" },
  tasks: { about: "Your tasks and what ran", page: { to: "/tasks", label: "Tasks" } },
  testing: { about: "Room for tests" },
  updates: { about: "Updates that were downloaded" },
  workspace: { about: "Where FRIDAY works on files for you" },
  agents: { about: "Workers with a goal of their own", page: { to: "/agents", label: "Agents" } },
  backup: { about: "Daily copies, copies made before a change, and what was tidied away" },
  backups: { about: "Copies made before a change" },
  "brain-data": { about: "What FRIDAY learned from runs", page: { to: "/brain", label: "Brain" } },
  cache: { about: "Kept for speed; it is made again when needed" },
  config: { about: "Settings files", page: { to: "/settings", label: "Settings" } },
  conversations: { about: "Old place of chats" },
  data: { about: "Data of modules and tools" },
  database: { about: "FRIDAY's databases" },
  debug: { about: "Reports for finding a fault" },
  documents: { about: "Documents you or FRIDAY put here" },
  downloads: { about: "What FRIDAY downloaded for you" },
  glossary: { about: "Words you corrected" },
  knowledge: { about: "Documents to learn from", page: { to: "/library", label: "Library" } },
  library: {
    about: "Your Library files and collections",
    page: { to: "/library", label: "Library" },
  },
  logs: { about: "What ran and what failed", page: { to: "/logs", label: "Logs" } },
  memory: { about: "What FRIDAY remembers", page: { to: "/memory", label: "Memory" } },
  models: { about: "Models on this PC", page: { to: "/models", label: "Models" } },
  modules: { about: "Small apps inside FRIDAY", page: { to: "/modules", label: "Modules" } },
  plugins: { about: "Add-ons that react to events", page: { to: "/plugins", label: "Plugins" } },
  profiles: { about: "Data of FRIDAY Test" },
  projects: {
    about: "Your project workspaces",
    page: { to: "/projects", label: "Projects & Workspaces" },
  },
  restored: { about: "Files you brought back from the Recycle Bin" },
  runtime: {
    about: "Programs FRIDAY keeps for herself",
    page: { to: "/install-manager", label: "Install Manager" },
  },
  sandbox: { about: "Experiments kept apart", page: { to: "/sandbox", label: "Sandbox" } },
  security: { about: "Encrypted secrets; never indexed" },
  skills: { about: "Ways of working", page: { to: "/skills", label: "Skills" } },
  system: { about: "FRIDAY's records of updates" },
  temp: { about: "Short-lived files" },
  temporary: { about: "Short-lived files" },
  tools: { about: "Single actions", page: { to: "/tools", label: "Tools" } },
  training: {
    about: "Training kits",
    page: { to: "/install-manager", label: "Install Manager" },
  },
  voices: { about: "Voices for speaking", page: { to: "/models", label: "Models" } },
  workflows: { about: "Fixed steps", page: { to: "/workflows", label: "Workflows" } },
};

export function folderRows(
  scan: WorkspaceScan,
  whose: Readonly<Record<string, string>> = {},
): FolderRow[] {
  const root = scan.root.replace(/\\/g, "/").replace(/\/+$/, "");
  return scan.detected.map((folder) => {
    const full = folder.path.replace(/\\/g, "/");
    const name = full.toLowerCase().startsWith(`${root.toLowerCase()}/`)
      ? full.slice(root.length + 1)
      : full;
    const known = KNOWN[name.split("/")[0]!.toLowerCase()];
    return {
      ...folder,
      name,
      about: known?.about ?? "Your own folder",
      ...(whose[name.toLowerCase()] ? { whose: whose[name.toLowerCase()]! } : {}),
      ...(known?.page ? { page: known.page } : {}),
    };
  });
}

export const FOLDER_STATUS = [
  { key: "all", label: "All", has: () => true },
  { key: "indexed", label: "Indexed", has: (row: FolderRow) => row.indexed },
  { key: "skipped", label: "Skipped", has: (row: FolderRow) => !row.indexed },
  { key: "files", label: "With files", has: (row: FolderRow) => row.files > 0 },
] as const;
export type FolderStatus = (typeof FOLDER_STATUS)[number]["key"];
export type FolderSort = "name" | "files";

export function shownFolders(
  rows: readonly FolderRow[],
  {
    text,
    status,
    kind,
    sort,
  }: { text: string; status: FolderStatus; kind: string; sort: FolderSort },
): FolderRow[] {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const has = FOLDER_STATUS.find((row) => row.key === status)!.has;
  return rows
    .filter(
      (row) =>
        has(row) &&
        (kind === "all" || row.kind === kind) &&
        words.every((word) =>
          `${row.name} ${row.about} ${row.whose ?? ""} ${kindLabel(row.kind)}`
            .toLowerCase()
            .includes(word),
        ),
    )
    .sort((a, b) => (sort === "files" ? b.files - a.files : 0) || a.name.localeCompare(b.name));
}
