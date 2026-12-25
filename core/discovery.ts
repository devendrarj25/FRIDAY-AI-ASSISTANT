/**
 * FRIDAY · core/discovery
 *
 * One canonical, manifest-driven discovery layer for every capability tree
 * (agents, skills, tools, modules, plugins, workflows, models).
 *
 * A capability is a folder holding a manifest file, or a flat `*.json`
 * manifest inside the tree's `manifests/` folder. Nothing here invents data:
 * every entry corresponds to a file that exists on disk right now. Enabled
 * state is persisted to `<root>/config/capabilities.json` so a toggle survives
 * a restart.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import type { FridayModule, ModuleContext } from "./types";
import { bus } from "./event-bus";

export type CapabilityTree =
  "agents" | "skills" | "tools" | "modules" | "plugins" | "workflows" | "models";

export interface CapabilityEntry {
  /** `<tree>/<segment>/<folder>` — stable and unique across the app. */
  id: string;
  tree: CapabilityTree;
  /** Sub-folder the entry was discovered in (core, custom, installed, …). */
  segment: string;
  name: string;
  version: string | null;
  summary: string;
  description: string;
  category: string;
  /** Absolute path of the folder (or manifest file for flat manifests). */
  path: string;
  manifestFile: string | null;
  entry: string | null;
  permissions: string[];
  inputs: string[];
  /** Manifest `approvalPrompt` when declared; empty when the pack has none. */
  approvalPrompt: string;
  /** Agent persona role when declared; empty otherwise. */
  role: string;
  /** Agent skill ids when declared; empty otherwise. */
  skills: string[];
  /** Agent workflow ids when declared; empty otherwise. */
  workflows: string[];
  risk: "safe" | "write" | "exec";
  enabled: boolean;
  /**
   * Tool manifest v2 (a toolkit): its actions with their own tier and default. The entry's `risk` is the highest of
   * them; empty for every other manifest.
   */
  actions?: CapabilityAction[];
  /** Tool manifest v2: the old single-purpose ids this toolkit answers (`tools/text/base64-encode`, …). */
  aliases?: string[];
  source: "manifest" | "folder";
  /** Set when this entry replaced an earlier source's entry with the same id. */
  shadows?: { path: string; version: string | null } | null;
  discoveredAt: number;
}

/**
 * ONE structure contract, shared with the Electron discovery pass
 * (electron/capabilities.cjs) and the path resolver — so a tree, a segment or
 * a manifest filename is never defined twice.
 */
const contract = createRequire(import.meta.url)("../electron/friday-contract.cjs") as {
  TREES: Record<CapabilityTree, { segments: string[]; names: string[] }>;
  resolveScanRoot: () => string;
};

export const TREES = contract.TREES;

const MANIFEST_NAMES: Record<CapabilityTree, string[]> = Object.fromEntries(
  (Object.keys(contract.TREES) as CapabilityTree[]).map((tree) => [
    tree,
    contract.TREES[tree].names,
  ]),
) as Record<CapabilityTree, string[]>;

export interface CapabilityAction {
  name: string;
  risk: "safe" | "write" | "exec";
  default: "on" | "ask" | "off";
  sensitive: boolean;
}

const RISKS = new Set(["safe", "write", "exec"]);
const RANK: Record<CapabilityEntry["risk"], number> = { safe: 0, write: 1, exec: 2 };
/** A declared tier: missing reads as safe, anything unknown as exec (electron/capabilities.cjs tierOf). */
const tierOf = (value: unknown): CapabilityEntry["risk"] =>
  value == null || value === ""
    ? "safe"
    : RISKS.has(String(value))
      ? (String(value) as CapabilityEntry["risk"])
      : "exec";

/** The actions of a tool manifest v2 (`actions` map); none for any other manifest. */
function actionsOf(m: Record<string, unknown>): CapabilityAction[] {
  const raw = m["actions"];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  return Object.entries(raw as Record<string, Record<string, unknown>>)
    .filter(([, action]) => action && typeof action === "object")
    .map(([name, action]) => {
      const risk = tierOf(action["risk"] ?? m["risk"]);
      const sensitive = action["sensitive"] === true;
      const wanted = String(action["default"] ?? "");
      // Exec is never on or asking by default, and a sensitive action is always off.
      const allowed = { safe: ["on", "off"], write: ["ask", "off"], exec: ["off"] }[risk];
      const fallback = { safe: "on", write: "ask", exec: "off" }[risk];
      const chosen = sensitive ? "off" : allowed.includes(wanted) ? wanted : fallback;
      return { name, risk, default: chosen as CapabilityAction["default"], sensitive };
    });
}
/** Keys of config/capabilities.json that are records, never capability ids (and prototype keys). */
const RESERVED_RECORD_KEYS = new Set([
  "schema",
  "forks",
  "removedBuiltins",
  "lastBuiltins",
  "prunedToggles",
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * Root of the running FRIDAY installation, resolved by the one canonical
 * resolver (never assume a drive letter, never invent a home folder).
 */
export function resolveRoot(): string {
  // Read-only discovery scan root: the selected FRIDAY root when one exists,
  // otherwise the source checkout while developing. Never a write target.
  return contract.resolveScanRoot();
}

export function readJsonSafe<T = Record<string, unknown>>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function toEntry(
  tree: CapabilityTree,
  segment: string,
  id: string,
  target: string,
  manifestFile: string | null,
  manifest: Record<string, unknown> | null,
  source: CapabilityEntry["source"],
): CapabilityEntry {
  const m = manifest ?? {};
  const actions = actionsOf(m);
  const risk = actions.length
    ? actions.reduce<CapabilityEntry["risk"]>(
        (top, action) => (RANK[action.risk] > RANK[top] ? action.risk : top),
        "safe",
      )
    : tierOf(m["risk"]);
  const aliases =
    m["aliases"] && typeof m["aliases"] === "object" && !Array.isArray(m["aliases"])
      ? Object.keys(m["aliases"] as Record<string, unknown>)
      : [];
  return {
    id,
    tree,
    segment,
    name: String(m["name"] ?? path.basename(target, path.extname(target))),
    version: m["version"] == null ? null : String(m["version"]),
    summary: String(m["summary"] ?? ""),
    description: String(m["description"] ?? ""),
    category: String(m["category"] ?? segment),
    path: target,
    manifestFile,
    entry: m["entry"] == null ? null : String(m["entry"]),
    permissions: Array.isArray(m["permissions"]) ? (m["permissions"] as string[]).map(String) : [],
    inputs: Array.isArray(m["inputs"]) ? (m["inputs"] as unknown[]).map(String) : [],
    approvalPrompt: m["approvalPrompt"] == null ? "" : String(m["approvalPrompt"]),
    role: m["role"] == null ? "" : String(m["role"]),
    skills: Array.isArray(m["skills"]) ? (m["skills"] as unknown[]).map(String) : [],
    workflows: Array.isArray(m["workflows"]) ? (m["workflows"] as unknown[]).map(String) : [],
    risk,
    enabled: actions.length
      ? actions.some((action) => action.default !== "off")
      : m["enabled"] !== false,
    ...(actions.length ? { actions } : {}),
    ...(aliases.length ? { aliases } : {}),
    source,
    discoveredAt: Date.now(),
  };
}

/** Folder-per-capability scan: `<root>/<tree>/<segment>/<name>/manifest.json`.
 * Nested packs (a pack inside a grouping folder, tools/<category>/<group>/<pack>) are
 * discovered too — a grouping folder without a manifest is walked, not listed.
 */
export function scanSegment(
  root: string,
  tree: CapabilityTree,
  segment: string,
): CapabilityEntry[] {
  const dir = path.join(root, tree, segment);
  const out: CapabilityEntry[] = [];
  const skip = new Set(["node_modules", ".git", "__pycache__"]);

  const walk = (base: string, relParts: string[]) => {
    let names: fs.Dirent[];
    try {
      names = fs.readdirSync(base, { withFileTypes: true });
    } catch {
      return;
    }
    for (const dirent of names) {
      if (!dirent.isDirectory() || skip.has(dirent.name)) continue;
      const target = path.join(base, dirent.name);
      const rel = [...relParts, dirent.name];
      let manifestFile: string | null = null;
      let manifest: Record<string, unknown> | null = null;
      for (const candidate of MANIFEST_NAMES[tree]) {
        const file = path.join(target, candidate);
        const parsed = fs.existsSync(file) ? readJsonSafe(file) : null;
        if (parsed) {
          manifestFile = file;
          manifest = parsed;
          break;
        }
      }
      if (manifest) {
        out.push(
          toEntry(
            tree,
            segment,
            `${tree}/${segment}/${rel.join("/")}`,
            target,
            manifestFile,
            manifest,
            "manifest",
          ),
        );
        continue;
      }
      let children: fs.Dirent[];
      try {
        children = fs.readdirSync(target, { withFileTypes: true });
      } catch {
        children = [];
      }
      const subdirs = children.filter((child) => child.isDirectory() && !skip.has(child.name));
      if (subdirs.length) {
        walk(target, rel);
        continue;
      }
      // A leaf folder without a manifest is still reported as unconfigured.
      out.push(
        toEntry(tree, segment, `${tree}/${segment}/${rel.join("/")}`, target, null, null, "folder"),
      );
    }
  };

  walk(dir, []);
  return out;
}

/** Flat manifest scan: `<root>/<tree>/manifests/*.json`. */
export function scanManifestFolder(root: string, tree: CapabilityTree): CapabilityEntry[] {
  const dir = path.join(root, tree, "manifests");
  let files: string[];
  try {
    files = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: CapabilityEntry[] = [];
  const jsonFiles = files.filter((file) => file.toLowerCase().endsWith(".json"));
  const prefix = `${tree}/manifests/`;
  const fileIds = new Set(
    jsonFiles.map((file) => `${prefix}${path.basename(file, ".json")}`.toLowerCase()),
  );
  for (const file of jsonFiles) {
    const full = path.join(dir, file);
    const manifest = readJsonSafe(full);
    if (!manifest) continue;
    // The id is the path's; the body may only pick another name in the same `<tree>/manifests/`
    // namespace, never another file's id or a reserved record key (electron/capabilities.cjs
    // flatManifestId is the same rule).
    const own = `${prefix}${path.basename(file, ".json")}`;
    const want = typeof manifest["id"] === "string" ? manifest["id"] : "";
    const name = want.slice(prefix.length);
    const id =
      want.toLowerCase().startsWith(prefix) &&
      name &&
      !name.includes("/") &&
      !RESERVED_RECORD_KEYS.has(want) &&
      (want.toLowerCase() === own.toLowerCase() || !fileIds.has(want.toLowerCase()))
        ? want
        : own;
    out.push(toEntry(tree, "manifests", id, full, full, manifest, "manifest"));
  }
  return out;
}

type EnabledState = Record<string, boolean>;

/** The one writer of config/capabilities.json lives in the Electron pass; loaded on first toggle. */
function ownerRecord(): {
  setEnabled: (roots: { workspaceRoot: string }, id: string, enabled: boolean) => { ok: boolean };
  readStateFile: (workspaceRoot: string) => { value: Record<string, unknown> };
} {
  return createRequire(import.meta.url)("../electron/capabilities.cjs");
}

/**
 * Process-wide capability registry. Sources register their scan function once
 * (keyed by module id) so a module can never register twice.
 */
export class CapabilityRegistry {
  private sources = new Map<string, () => CapabilityEntry[]>();
  private cache = new Map<string, CapabilityEntry[]>();
  private overrides: EnabledState | null = null;
  private root = resolveRoot();

  setRoot(root: string): void {
    if (root && root !== this.root) {
      this.root = root;
      this.overrides = null;
      this.cache.clear();
    }
  }

  getRoot(): string {
    return this.root;
  }

  register(sourceId: string, scan: () => CapabilityEntry[]): () => void {
    this.sources.set(sourceId, scan);
    this.refresh(sourceId);
    return () => {
      this.sources.delete(sourceId);
      this.cache.delete(sourceId);
    };
  }

  refresh(sourceId?: string): CapabilityEntry[] {
    const ids = sourceId ? [sourceId] : [...this.sources.keys()];
    for (const id of ids) {
      const scan = this.sources.get(id);
      if (!scan) continue;
      try {
        this.cache.set(id, scan());
      } catch {
        this.cache.set(id, []);
      }
    }
    const all = this.list();
    bus.emit("capabilities:changed", { sourceId: sourceId ?? "all", total: all.length });
    return all;
  }

  /**
   * ONE authoritative registry: the same precedence rule the Electron pass
   * (electron/capabilities.cjs) uses — sources are merged in registration
   * order and a later source with the same id replaces (shadows) the earlier
   * one, so an id can never be active twice.
   */
  list(tree?: CapabilityTree): CapabilityEntry[] {
    const overrides = this.readOverrides();
    const merged = new Map<string, CapabilityEntry>();
    for (const sourceId of this.sources.keys()) {
      for (const entry of this.cache.get(sourceId) ?? []) {
        if (tree && entry.tree !== tree) continue;
        const previous = merged.get(entry.id);
        const override = overrides[entry.id];
        merged.set(entry.id, {
          ...entry,
          ...(override === undefined ? {} : { enabled: override }),
          shadows: previous ? { path: previous.path, version: previous.version } : null,
        });
      }
    }
    return [...merged.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  /**
   * One entry by id. A toolkit action (`tools/…/files#read`) and an old single-purpose tool id that a toolkit now
   * answers (`tools/filesystem/file-read`) both find that toolkit.
   */
  get(id: string): CapabilityEntry | null {
    const all = this.list();
    const exact = all.find((entry) => entry.id === id);
    if (exact) return exact;
    const base = id.split("#")[0] ?? id;
    return (
      all.find((entry) => entry.id === base) ??
      all.find((entry) => entry.tree === "tools" && entry.aliases?.includes(id)) ??
      null
    );
  }

  counts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const entry of this.list()) counts[entry.tree] = (counts[entry.tree] ?? 0) + 1;
    return counts;
  }

  /**
   * Persisted toggle — survives restarts, mirrors what the UI shows. It goes through the same
   * guarded, atomic writer as the Electron pass (a reserved record key is refused, a damaged
   * or newer record is never rewritten, the previous body is kept as `.bak`).
   */
  setEnabled(id: string, enabled: boolean): boolean {
    try {
      const result = ownerRecord().setEnabled({ workspaceRoot: this.root }, id, enabled);
      if (!result.ok) return false;
      this.overrides = null;
      bus.emit("capabilities:toggled", { id, enabled });
      return true;
    } catch {
      return false;
    }
  }

  private readOverrides(): EnabledState {
    if (this.overrides) return this.overrides;
    // Through the owner record's reader: a truncated or missing main file answers from its .bak.
    try {
      this.overrides = ownerRecord().readStateFile(this.root).value as EnabledState;
    } catch {
      this.overrides =
        readJsonSafe<EnabledState>(path.join(this.root, "config", "capabilities.json")) ?? {};
    }
    return this.overrides;
  }

  clear(): void {
    this.sources.clear();
    this.cache.clear();
    this.overrides = null;
  }
}

/** The single registry for the whole application. */
export const capabilities = new CapabilityRegistry();

export interface TreeSourceModule extends FridayModule {
  readonly tree: CapabilityTree;
  readonly segment: string;
  scan(): CapabilityEntry[];
}

/**
 * Builds the FridayModule that owns one `<tree>/<segment>` folder. This is the
 * single implementation behind every capability-tree module; the per-folder
 * files keep their own id and contract and delegate here.
 */
export function createTreeSource(tree: CapabilityTree, segment: string): TreeSourceModule {
  const id = `${tree}/${segment}`;
  let unregister: (() => void) | null = null;
  const scan = () =>
    segment === "manifests"
      ? scanManifestFolder(capabilities.getRoot(), tree)
      : scanSegment(capabilities.getRoot(), tree, segment);

  return {
    id,
    tree,
    segment,
    scan,
    init(ctx: ModuleContext) {
      capabilities.setRoot(ctx.root || capabilities.getRoot());
      unregister = capabilities.register(id, scan);
      ctx.log("info", `${id}: ${scan().length} discovered`);
    },
    dispose() {
      unregister?.();
      unregister = null;
    },
  };
}
