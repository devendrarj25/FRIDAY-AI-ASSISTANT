/**
 * The Install Manager's sections. Each panel on the page belongs to exactly one,
 * so nothing is hidden and nothing is shown twice. The counts are live.
 * Models, their runners and the cloud model providers are the Models page's (see `isModelOwned` in ./catalog):
 * the lists here leave them out and link there instead.
 */
import {
  installManagerSections,
  isModelFile,
  modelsHomeOf,
  sectionOf,
  type CatalogEntry,
  type CatalogStatus,
} from "./catalog";
import type { InstallerCatalog, InstallerCatalogRow } from "./desktop";
import {
  isJobActive,
  serviceIdFor,
  type Job,
  type JobPhase,
  type ServiceRow,
} from "./installer-engine";
import { INSTALLER_SCOPES, rowInKinds } from "./installer-fit";

export const INSTALL_SECTIONS = [
  { key: "overview", label: "For this PC" },
  { key: "installed", label: "Installed" },
  { key: "updates", label: "Updates" },
  { key: "catalog", label: "Catalog" },
  { key: "queue", label: "Queue & Activity" },
  { key: "services", label: "Services" },
  { key: "maintenance", label: "Health & Maintenance" },
] as const;

export type InstallSection = (typeof INSTALL_SECTIONS)[number]["key"];

/** The page's own address for its tab row. */
export const INSTALL_TABS = {
  path: "/install-manager",
  sections: INSTALL_SECTIONS,
  isSection: isInstallSection,
} as const;

/** The sub-tabs of a section that holds more than one job; the first one opens with it. */
export const INSTALL_VIEWS: Readonly<
  Partial<Record<InstallSection, readonly { readonly key: string; readonly label: string }[]>>
> = {
  overview: [
    { key: "bundles", label: "Bundles" },
    { key: "downloads", label: "Everything by fit" },
  ],
  catalog: [
    { key: "all", label: "All software" },
    { key: "own", label: "Your own tools" },
  ],
  maintenance: [
    { key: "care", label: "Repair & clean" },
    { key: "versions", label: "Versions & abilities" },
  ],
};

/** The sub-tab an address opens: the one it names, else the first; "" for a section without sub-tabs. Pure. */
export function installViewOf(section: InstallSection, view: unknown): string {
  const views = INSTALL_VIEWS[section] ?? [];
  return (views.find((entry) => entry.key === view) ?? views[0])?.key ?? "";
}

export const DEFAULT_INSTALL_SECTION: InstallSection = "overview";

/** The sections that list packages: a package's details open under the list it was picked from. */
export const LIST_SECTIONS = [
  "installed",
  "updates",
  "catalog",
] as const satisfies readonly InstallSection[];

export type ListSection = (typeof LIST_SECTIONS)[number];

export function isInstallSection(value: unknown): value is InstallSection {
  return INSTALL_SECTIONS.some((section) => section.key === value);
}

export function isListSection(value: unknown): value is ListSection {
  return (LIST_SECTIONS as readonly unknown[]).includes(value);
}

/** Keys of older pages, with the section that took each one's place, so a saved link still lands. */
export const LEGACY_INSTALL_SECTIONS: Readonly<Record<string, InstallSection>> = {
  software: "catalog",
  health: "maintenance",
  activity: "queue",
  own: "catalog",
  // Ask FRIDAY is the last panel of every section now.
  ask: "overview",
};

export type InstallLink = {
  section?: InstallSection | undefined;
  /** A sub-tab of the section. */
  view?: string | undefined;
  /** The Catalog's status filter. */
  status?: CatalogStatusFilter | undefined;
  /** One catalogue row, opened in the details sheet. */
  item?: string | undefined;
};

/** Longest package name a link may carry; anything longer is not a catalogue row. */
const ITEM_MAX = 120;

/**
 * `?section=&view=&status=&item=` of an /install-manager link: today's key, an old key mapped, anything else dropped.
 * `item` names one catalogue row (the Tools page's "Install" and "Open Install Manager"); with no section it opens the
 * Catalog, where every row is listed. Pure.
 */
export function parseInstallSearch(raw: Record<string, unknown>): InstallLink {
  const value = typeof raw["section"] === "string" ? raw["section"] : undefined;
  const itemRaw = typeof raw["item"] === "string" ? raw["item"].trim() : "";
  const item = itemRaw && itemRaw.length <= ITEM_MAX ? itemRaw : undefined;
  const section: InstallSection | undefined = !value
    ? undefined
    : isInstallSection(value)
      ? value
      : LEGACY_INSTALL_SECTIONS[value];
  if (!section && !item) return {};
  const at = item && !(section && isListSection(section)) ? "catalog" : section!;
  const link: InstallLink = { section: at };
  const view = value === "own" ? "own" : raw["view"];
  if (INSTALL_VIEWS[at]?.some((entry) => entry.key === view)) link.view = view as string;
  const status = CATALOG_FILTERS.find((filter) => filter.key === raw["status"]);
  if (at === "catalog" && status) link.status = status.key;
  if (item) link.item = item;
  return link;
}

/** Which section every panel title lives under (kept in step with the page by a test). */
export const PANEL_SECTIONS: Record<string, InstallSection | "always"> = {
  "Bundles for this PC": "overview",
  "Installed software": "installed",
  "Updates available": "updates",
  "Update Manager": "maintenance",
  "Software Catalog": "catalog",
  "Install Queue": "queue",
  "Installer Log": "queue",
  "Install History": "queue",
  "Background services": "services",
  "Your own tools": "catalog",
  "Coverage by Category": "overview",
  "Installer Capabilities": "maintenance",
  Maintenance: "maintenance",
  // The last panel of the page, whichever section is open.
  "Ask FRIDAY": "always",
};

/** The status filter of the Catalog list. */
export const CATALOG_FILTERS = [
  { key: "all", label: "All" },
  { key: "installed", label: "Installed" },
  { key: "updates", label: "Updates" },
  { key: "missing", label: "Not installed" },
  { key: "required", label: "Required" },
  { key: "blocking", label: "Required, missing" },
] as const;

export type CatalogStatusFilter = (typeof CATALOG_FILTERS)[number]["key"];

/** Whether a row belongs in a list section (and, for the Catalog, under its status filter). Pure. */
export function inList(
  section: ListSection,
  entry: Pick<CatalogEntry, "requirement">,
  status: CatalogStatus,
  filter: CatalogStatusFilter = "all",
): boolean {
  if (section === "installed") return status === "Up to date" || status === "Update available";
  if (section === "updates") return status === "Update available";
  switch (filter) {
    case "installed":
      return status === "Up to date" || status === "Update available";
    case "updates":
      return status === "Update available";
    case "missing":
      return status === "Not installed";
    case "required":
      return entry.requirement === "required";
    case "blocking":
      return entry.requirement === "required" && status === "Not installed";
    default:
      return true;
  }
}

/** The text a search matches against: name, section, source, method, official page and the probed path. Pure. */
export function matchesQuery(
  entry: Pick<CatalogEntry, "pkg" | "category" | "source" | "method" | "url">,
  query: string,
  path = "",
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return `${entry.pkg} ${entry.category} ${entry.source} ${entry.method} ${entry.url} ${path}`
    .toLowerCase()
    .includes(q);
}

/** The category choices of the lists: the Install Manager's own sections in page order, then any other name a row brought. */
export function categoryChoices(entries: readonly Pick<CatalogEntry, "category">[]): string[] {
  const present = new Set(entries.map((entry) => entry.category));
  const known = installManagerSections.filter((name) => present.has(name));
  const other = [...present].filter((name) => !(known as string[]).includes(name)).sort();
  return [...known, ...other];
}

/**
 * The GPU stack this PC is ready for: GPU and acceleration rows of the installer catalogue that the fit check marks
 * supported and recommended, not installed yet, and installable by the Install Manager (`installerHas`). The Models
 * page's engines are left out. Pure.
 */
export function gpuBundleRows(
  catalog: InstallerCatalog | null,
  installerHas: (id: string) => boolean,
): InstallerCatalogRow[] {
  if (!catalog) return [];
  const kinds = INSTALLER_SCOPES.installManager;
  return catalog.rows.filter(
    (row) =>
      rowInKinds(row, kinds) &&
      sectionOf(row.id, row.category) === "GPU & Acceleration" &&
      row.fit.state === "supported" &&
      row.fit.recommended === true &&
      row.installed === false &&
      row.needsRelease !== true &&
      installerHas(row.id),
  );
}

/** How a package installs, in the word the lists show. */
export const METHOD_LABEL: Record<CatalogEntry["method"], string> = {
  winget: "winget",
  vendor: "vendor",
  pip: "pip",
  npm: "npm",
  cargo: "cargo",
  conda: "conda",
  "api-key": "api key",
  bundled: "bundled",
};

/** The colour of a job's phase: a refusal or a manual step is a warning, never the red of a failure. Pure. */
export function phaseTone(phase: JobPhase) {
  if (phase === "Failed") return "destructive" as const;
  if (phase === "Manual" || phase === "Needs OK") return "warning" as const;
  if (phase === "Cancelled") return "muted" as const;
  if (phase === "Done") return "accent" as const;
  if (phase === "Queued") return "muted" as const;
  if (phase === "Verifying") return "accent" as const;
  return "primary" as const;
}

/**
 * How many installers the queue really runs at once, in the words of its hint. The desktop runs one at a time whatever
 * the stored number says (Windows installers cannot share), so the hint never claims parallel jobs that do not move.
 */
export function queueRate(concurrency: number, parallelSupported: boolean): string {
  const n =
    parallelSupported && Number.isFinite(concurrency) ? Math.max(1, Math.floor(concurrency)) : 1;
  return n === 1 ? "one at a time" : `${n} parallel`;
}

/** The columns of each list: what that list is for, and no more. */
export const LIST_COLUMNS: Record<ListSection, string[]> = {
  installed: ["Package", "Version", "Status", "Location", "Actions"],
  updates: ["Package", "Installed → Newest", "Source", "Checked", "Size", "Actions"],
  catalog: ["Package", "Category", "Status", "Method", "Size", "Source", "Actions"],
};

/** The newest job of a package: the active one, else the last that ended. */
export function jobOf(jobs: readonly Job[], pkg: string): Job | undefined {
  return (
    jobs.find((j) => j.pkg === pkg && isJobActive(j.phase)) ??
    [...jobs].reverse().find((j) => j.pkg === pkg)
  );
}

/** How many of the Models page's rows sit in each of its sections. Pure. */
export function modelsLinkCounts(entries: readonly Parameters<typeof modelsHomeOf>[0][]): {
  local: number;
  cloud: number;
} {
  let local = 0;
  let cloud = 0;
  for (const entry of entries) {
    const home = modelsHomeOf(entry);
    if (home?.section === "local") local += 1;
    else if (home?.section === "cloud") cloud += 1;
  }
  return { local, cloud };
}

/**
 * The rows the page's lists (For this PC, Installed, Updates, Catalog) show: the store's listed rows without the model
 * files (whisper.cpp's ggml weights, see `isModelFile`). Models live on the Models page. Pure.
 */
export function pageEntries<T extends Pick<CatalogEntry, "url">>(listed: readonly T[]): T[] {
  return listed.filter((entry) => !isModelFile(entry));
}

/**
 * The background services the Services section lists: every service but the model runners (Ollama, LM Studio, the
 * Hugging Face runner), which start and stop in Models › Local. `modelPkgs` are the Models page's catalog rows. Pure.
 */
export function listedServices<T extends ServiceRow>(
  services: readonly T[],
  modelPkgs: readonly string[],
): T[] {
  const runners = new Set(modelPkgs.map((pkg) => serviceIdFor(pkg, services) ?? pkg));
  return services.filter((service) => !runners.has(service.id));
}

/** "1 job waits" / "3 jobs wait": the jobs that wait for the owner's OK, in a sentence that agrees with its number. */
export const jobsWaitText = (n: number): string => (n === 1 ? "1 job waits" : `${n} jobs wait`);
