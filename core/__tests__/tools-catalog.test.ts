/**
 * Shipped tools catalogue: the 82 toolkits under tools/<category>/<toolkit>/tool.json (manifest v2). Every
 * action has a strict schema, a risk-gated default (safe on, write ask, exec off, sensitive off) and an example
 * that validates and runs; the manifest v2 flags (requires, private, network, phrases, limits, secretParams) are
 * well formed and every program a toolkit needs names a real Install Manager row; every kernel tool is reached by
 * an action of the first 20 toolkits and the 62 newer ones never claim one; every PowerShell helper is 7-bit ASCII
 * with CRLF line ends; and every one of the 178 single-purpose ids the toolkits replaced still resolves (as an
 * alias) and runs on its old sample input.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import {
  LEGACY_IDS,
  RISK_RANK,
  RUNTIME_KEYS,
  ROOT,
  TOOLS,
  aliasIndex,
  aliasTargets,
  applyAlias,
  kernelRisk,
  loadToolkits,
  schemaProblems,
  validateArgs,
  withoutRuntimeKeys,
  type Toolkit,
} from "./helpers/toolkit-catalog";

const require_ = createRequire(import.meta.url);
const capabilities = require_(path.join(ROOT, "electron/capabilities.cjs")) as {
  list: (roots: { appRoot?: string | null; workspaceRoot?: string | null }) => {
    items: { id: string; tree: string; segment: string; entry: string | null; risk: string }[];
  };
};

type KernelArgs = (input: Record<string, unknown>) => unknown;
type ToolResult = { ok?: boolean; error?: unknown; [key: string]: unknown };
type ToolModule = {
  run: (input?: Record<string, unknown>) => Promise<ToolResult>;
  actions: string[];
  kernelArgs?: {
    rename?: KernelArgs;
    android_input?: KernelArgs;
    [action: string]: KernelArgs | undefined;
  };
};

/** The first 20 toolkits: they carry every kernel tool (kernelTool and mirrors) and the 178 old ids. */
const FIRST_TOOLKIT_IDS = [
  "tools/applications/apps-windows",
  "tools/automation/clipboard-manager",
  "tools/automation/desktop-control",
  "tools/browser/browser-pilot",
  "tools/browser/web",
  "tools/data/data-toolkit",
  "tools/developer/dev-runner",
  "tools/developer/git-code",
  "tools/developer/shell",
  "tools/devices/devices-hub",
  "tools/documents/documents",
  "tools/filesystem/archives",
  "tools/filesystem/files",
  "tools/math/calc-time",
  "tools/media/media-studio",
  "tools/network/network-doctor",
  "tools/system/secrets-vault",
  "tools/system/system-monitor",
  "tools/text/text-toolkit",
  "tools/time/reminders",
];

/** The 63 newer toolkits: Node, fixed helper scripts, FRIDAY's own modules or Install Manager programs; no kernel tool. */
const NEW_TOOLKIT_IDS = [
  "tools/applications/window-layout",
  "tools/applications/work-setups",
  "tools/data/charts",
  "tools/data/crypto-prices",
  "tools/data/database",
  "tools/data/generators",
  "tools/data/http-client",
  "tools/data/mutual-funds",
  "tools/data/regex-lab",
  "tools/data/world-data",
  "tools/developer/dev-env",
  "tools/developer/github",
  "tools/developer/package-lookup",
  "tools/developer/security-advisories",
  "tools/devices/printers",
  "tools/documents/format-convert",
  "tools/documents/pdf-studio",
  "tools/documents/slides-studio",
  "tools/documents/spreadsheets",
  "tools/filesystem/backup-sync",
  "tools/filesystem/bulk-rename",
  "tools/filesystem/code-search",
  "tools/filesystem/disk-analyzer",
  "tools/filesystem/pc-search",
  "tools/filesystem/private-files",
  "tools/filesystem/recycle-bin",
  "tools/knowledge/alerts",
  "tools/knowledge/books-shows",
  "tools/knowledge/collections",
  "tools/knowledge/food-facts",
  "tools/knowledge/india-codes",
  "tools/knowledge/knowledge",
  "tools/knowledge/maps-routes",
  "tools/knowledge/news-feeds",
  "tools/knowledge/papers",
  "tools/knowledge/space",
  "tools/knowledge/study-cards",
  "tools/knowledge/weather",
  "tools/math/math-units",
  "tools/media/av-studio",
  "tools/media/creator-kit",
  "tools/media/image-studio",
  "tools/media/media-control",
  "tools/media/radio",
  "tools/media/screen-recorder",
  "tools/network/downloads",
  "tools/network/local-share",
  "tools/productivity/contacts",
  "tools/productivity/language-studio",
  "tools/productivity/money-desk",
  "tools/productivity/notes-memory",
  "tools/productivity/skill-library",
  "tools/productivity/snippets",
  "tools/productivity/task-planner",
  "tools/system/event-logs",
  "tools/system/file-safety",
  "tools/system/packages",
  "tools/system/task-manager",
  "tools/system/task-scheduler",
  "tools/system/windows-repair",
  "tools/system/windows-settings",
  "tools/time/holidays",
  "tools/time/timers",
];

const TOOLKIT_IDS = [...FIRST_TOOLKIT_IDS, ...NEW_TOOLKIT_IDS].sort((a, b) => a.localeCompare(b));

/** Sensitive actions: off, never reaching a model. The list is the owner-facing promise; it only grows. */
const SENSITIVE = [
  "tools/automation/desktop-control#click",
  "tools/automation/desktop-control#drag",
  "tools/automation/desktop-control#hotkey",
  "tools/automation/desktop-control#scroll",
  "tools/automation/desktop-control#type",
  "tools/browser/browser-pilot#cookie_dump",
  "tools/developer/git-code#merge",
  "tools/developer/git-code#push",
  "tools/developer/github#pr_merge",
  "tools/developer/github#run_workflow",
  "tools/filesystem/private-files#otp_code",
  "tools/developer/shell#cmd",
  "tools/developer/shell#powershell",
  "tools/developer/shell#workspace",
  "tools/devices/devices-hub#android_input",
  "tools/network/network-doctor#port_check",
  "tools/system/secrets-vault#get_value",
  "tools/system/task-scheduler#create",
];

/**
 * The one kernel name two actions mirror: the generic kernel `git` (a write that can commit or push) follows the
 * owner's off of either git-code#commit or git-code#push (an off wins in kernelToolStates). Every other name is
 * mirrored by at most one action.
 */
const SHARED_MIRRORS: Record<string, string[]> = {
  git: ["tools/developer/git-code#commit", "tools/developer/git-code#push"],
};

/** The programs a toolkit may name: every row of the Install Manager catalogue (config/agent-toolkit.json). */
const CATALOG_IDS = (() => {
  const raw = JSON.parse(
    fs.readFileSync(path.join(ROOT, "config/agent-toolkit.json"), "utf8"),
  ) as Record<string, unknown>;
  const ids = new Set<string>();
  for (const group of ["prefetch", "onDemand"])
    for (const row of (Array.isArray(raw[group]) ? raw[group] : []) as { id?: unknown }[])
      if (typeof row?.id === "string") ids.add(row.id);
  return ids;
})();

type Requires = {
  bins?: unknown;
  python?: unknown;
  platform?: unknown;
  network?: unknown;
  secrets?: unknown;
  [key: string]: unknown;
};

/** Problems with a manifest v2 `requires` object (toolkit or action level); an empty list means well formed. */
function requiresProblems(raw: unknown, where: string): string[] {
  if (raw === undefined) return [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return [`${where}: requires must be an object`];
  const req = raw as Requires;
  const problems: string[] = [];
  for (const key of Object.keys(req))
    if (!["bins", "anyBins", "python", "platform", "network", "secrets"].includes(key))
      problems.push(`${where}: requires.${key} is not a known key`);
  // `anyBins` ("either one") takes the same entries as `bins`, and names at least two programs.
  for (const field of ["bins", "anyBins"] as const) {
    const list = req[field];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length < (field === "anyBins" ? 2 : 1))
      problems.push(`${where}: requires.${field} must be a list`);
    else
      for (const entry of list as { bin?: unknown; catalogId?: unknown }[]) {
        if (
          !entry ||
          typeof entry !== "object" ||
          !/^[A-Za-z0-9._+-]{1,64}$/.test(String(entry.bin ?? ""))
        )
          problems.push(`${where}: requires.${field} needs { bin, catalogId }`);
        else if (typeof entry.catalogId !== "string" || !CATALOG_IDS.has(entry.catalogId))
          problems.push(
            `${where}: ${String(entry.bin)} names no Install Manager row (${String(entry.catalogId)})`,
          );
      }
  }
  if (req.python !== undefined) {
    if (!Array.isArray(req.python) || !req.python.length)
      problems.push(`${where}: requires.python must be a list`);
    else
      for (const mod of req.python)
        if (!/^[A-Za-z_][A-Za-z0-9_.]{0,63}$/.test(String(mod)))
          problems.push(`${where}: requires.python ${String(mod)} is not a module name`);
  }
  if (req.platform !== undefined) {
    if (!Array.isArray(req.platform) || !req.platform.length)
      problems.push(`${where}: requires.platform must be a list`);
    else
      for (const name of req.platform)
        if (!["win32", "darwin", "linux"].includes(String(name)))
          problems.push(`${where}: requires.platform ${String(name)} is not a platform`);
  }
  if (req.network !== undefined && typeof req.network !== "boolean")
    problems.push(`${where}: requires.network must be true or false`);
  if (req.secrets !== undefined) {
    if (!Array.isArray(req.secrets) || !req.secrets.length)
      problems.push(`${where}: requires.secrets must be a list`);
    else
      for (const id of req.secrets)
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(String(id)))
          problems.push(`${where}: requires.secrets ${String(id)} is not a secret id`);
  }
  return problems;
}

/** Problems with a `limits` object: `{ timeoutMs?, maxOutputChars? }`, positive whole numbers only. */
function limitsProblems(raw: unknown, where: string): string[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return [`${where}: limits must be an object`];
  const problems: string[] = [];
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!["timeoutMs", "maxOutputChars"].includes(key))
      problems.push(`${where}: limits.${key} is not known`);
    else if (!Number.isInteger(value) || (value as number) <= 0)
      problems.push(`${where}: limits.${key} must be a positive whole number`);
  }
  return problems;
}

/** Every file under a folder, recursively (node_modules and __pycache__ skipped). */
function filesUnder(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "__pycache__") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) filesUnder(full, out);
    else out.push(full);
  }
  return out;
}

/** Kernel tools that are FRIDAY's own lifecycle (restart, shut down), owned by the desktop, never a catalogue action. */
const KERNEL_NOT_A_TOOL = ["app_restart", "app_shutdown"];

const toolkits = loadToolkits();
const actions = toolkits.flatMap((toolkit) =>
  Object.entries(toolkit.manifest.actions).map(([name, action]) => ({
    id: `${toolkit.id}#${name}`,
    toolkit,
    name,
    action,
  })),
);
const loadModule = (toolkit: Toolkit) =>
  require_(path.join(toolkit.dir, toolkit.manifest.entry)) as ToolModule;

function runBounded<T>(label: string, fn: () => Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} exceeded ${ms}ms`)), ms);
    fn().then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** The sample input each single-purpose tool ran on before the consolidation, keyed by its old id's leaf. */
function legacySample(leaf: string, tmp: string, repo: string): Record<string, unknown> {
  const samples: Record<string, Record<string, unknown>> = {
    "web-search": { query: "FRIDAY assistant", limit: 2 },
    "web-open": { url: "https://example.com", maxChars: 800 },
    "web-download": { url: "https://example.com", name: "example.html", root: tmp },
    "web-screenshot": { url: "https://example.com" },
    "web-history": { limit: 5 },
    "web-research": { query: "example domain", depth: 1 },
    "web-extract-text": { url: "https://example.com", maxChars: 800 },
    "web-extract-links": { url: "https://example.com" },
    "web-interact": { action: "read", url: "https://example.com" },
    "web-live-open": { url: "https://example.com" },
    "html-strip": { html: "<p>Hello <b>FRIDAY</b></p>" },
    "file-list": { path: ".", root: tmp },
    "file-read": { path: "sample.txt", root: tmp },
    "file-write": { path: "written.txt", content: "hello", root: tmp },
    "file-search": { folder: ".", query: "hello", root: tmp },
    "file-copy": { from: "sample.txt", to: "copied.txt", root: tmp },
    "file-move": { from: "to-move.txt", to: "moved.txt", root: tmp },
    "file-rename": { path: "to-rename.txt", name: "renamed.txt", root: tmp },
    "file-mkdir": { path: "nested/dir", root: tmp },
    "file-stat": { path: "sample.txt", root: tmp },
    "file-hash": { path: "sample.txt", root: tmp },
    "file-tree": { folder: ".", root: tmp },
    "file-delete": { path: "to-delete.txt", root: tmp },
    "archive-extract": { archive: "pack.zip", dest: "extracted", root: tmp },
    "archive-compress": { source: "sample.txt", dest: "pack.tar.gz", root: tmp },
    "archive-list": { archive: "pack.zip", root: tmp },
    "docs-extract": { path: "rows.csv", root: tmp },
    "json-read": { path: "data.json", root: tmp },
    "text-stats": { path: "sample.txt", root: tmp },
    "csv-preview": { path: "rows.csv", root: tmp },
    "find-duplicates": { folder: ".", root: tmp },
    "git-status": { root: repo },
    "git-diff": { root: repo, statOnly: true },
    "git-log": { root: repo, limit: 3 },
    "git-branch": { root: repo },
    "git-show": { root: repo, rev: "HEAD" },
    "git-stash-list": { root: repo },
    "git-remote": { root: repo },
    "run-tests": { root: ROOT, probe: true },
    "run-lint": { root: ROOT, probe: true },
    "run-typecheck": { root: ROOT, probe: true },
    "dep-audit": { root: ROOT, probe: true },
    "changelog-draft": { root: repo, limit: 5 },
    "sandbox-run": {},
    "project-summarise": { root: tmp },
    "npm-scripts": { root: ROOT },
    "which-tool": { cmd: "node" },
    "workspace-shell": { command: "console.log('workspace-shell-ok')", shell: "node", root: tmp },
    "json-pretty": { text: '{"a":1}' },
    "text-hash": { text: "friday" },
    "replace-in-file": {
      path: "sample.txt",
      find: "hello",
      replace: "hello",
      dryRun: true,
      root: tmp,
    },
    "which-app": { app: "node" },
    "dns-lookup": { host: "localhost" },
    "http-head": { host: "example.com" },
    "tcp-check": { host: "127.0.0.1", port: 1 },
    "tls-info": { host: "example.com" },
    "disk-space": { root: tmp },
    "csv-parse": { text: "name,qty\nalpha,1\n" },
    "csv-to-json": { text: "name,qty\nalpha,1\n" },
    "json-keys": { text: '{"a":1,"b":2}' },
    "json-merge": { base: '{"a":1}', patch: '{"b":2}' },
    "json-get": { text: '{"a":{"b":3}}', path: "a.b" },
    "tsv-preview": { text: "name\tqty\nalpha\t1\n" },
    "pdf-text": { path: "sample.txt", root: tmp },
    "docx-text": { path: "sample.txt", root: tmp },
    "xlsx-sheets": { path: "sample.txt", root: tmp },
    "base64-encode": { text: "friday" },
    "base64-decode": { text: "ZnJpZGF5" },
    "url-encode": { text: "a b" },
    "url-decode": { text: "a%20b" },
    "line-sort": { text: "b\na\n" },
    "unique-lines": { text: "a\na\nb\n" },
    "slugify-text": { text: "Hello FRIDAY" },
    "diff-lines": { left: "a\nb", right: "a\nc" },
    "case-fold": { text: "FrIdAy", mode: "lower" },
    "split-lines": { text: "a\nb" },
    "join-lines": { lines: ["a", "b"], sep: "," },
    "ics-events": { text: "BEGIN:VEVENT\nSUMMARY:Meet\nDTSTART:20260906T090000\nEND:VEVENT\n" },
    "http-get-preview": { url: "https://example.com", maxChars: 200 },
    "github-config": { root: tmp },
    "csv-headers": { text: "name,qty\nalpha,1\n" },
    "csv-row-count": { text: "name,qty\nalpha,1\n" },
    "json-validate": { text: '{"ok":true}' },
    "json-flatten": { text: '{"a":{"b":1}}' },
    "ndjson-preview": { text: '{"a":1}\n{"b":2}\n' },
    "zip-entries": { path: "pack.zip", root: tmp },
    "mime-from-name": { name: "notes.docx" },
    "word-count": { text: "hello friday" },
    "extract-emails": { text: "write to owner@example.com please" },
    "extract-urls": { text: "see https://example.com/docs" },
    "html-entities": { text: "a &amp; b", mode: "decode" },
    "markdown-strip": { text: "# Hello **FRIDAY**" },
    "wrap-text": { text: "hello friday from the tools catalog", width: 20 },
    "hex-encode": { text: "friday" },
    "hex-decode": { text: "667269646179" },
    "query-parse": { text: "q=friday&lang=en" },
    "template-fill": { text: "hi {{name}}", values: { name: "FRIDAY" } },
    "word-frequency": { text: "friday friday tools" },
    "extract-numbers": { text: "pay 12.5 and 3" },
    "prefix-lines": { text: "a\nb", prefix: "- " },
    "json-escape": { text: 'say "hi"' },
    "url-parts": { url: "https://example.com/path?q=1#top" },
    "python-resolve": { root: ROOT },
    "parse-iso": { text: "2026-09-06T09:00:00Z" },
    "format-local": { text: "2026-09-06T09:00:00Z", locale: "en-IN" },
    "duration-ms": { ms: 3661000 },
    "add-days": { text: "2026-09-06T00:00:00Z", days: 2 },
    "weekday-name": { text: "2026-09-06T00:00:00Z", locale: "en-IN" },
    "random-int": { min: 1, max: 3 },
    "sum-list": { text: "1, 2, 3" },
    "average-list": { text: "2, 4, 6" },
    "clamp-number": { value: 12, min: 0, max: 10 },
    "percent-of": { part: 25, whole: 200 },
    "round-number": { value: 3.14159, places: 2 },
    "env-get": { name: "PATH" },
    "android-input": { action: "tap" },
    "bluetooth-scan": { seconds: 0.2 },
    "network-discover": { kind: "mdns", seconds: 0.2 },
    "ffmpeg-transcode": { probe: true },
    "comfyui-generate": { prompt: "" },
    "credential-vault": { action: "list", root: tmp },
    "port-scan": { host: "127.0.0.1", ports: [1], timeoutMs: 200 },
    "git-commit": { probe: true, root: repo },
    "git-push": { probe: true, root: repo },
    "git-merge": { probe: true, root: repo },
    "reminder-engine": { action: "add", text: "call the accountant in 2 hours", root: tmp },
    "clipboard-history": { action: "capture", text: "hello clipboard", root: tmp },
    "camera-capture": {
      dataUrl:
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    },
    "camera-clip": { frames: 2 },
  };
  return samples[leaf] || {};
}

/** Old samples that never named a required input (the stubs ran on {}): the runtime refuses them by name. */
const LEGACY_SAMPLE_MISSING_REQUIRED = new Set([
  "tools/applications/app-launch",
  "tools/automation/clipboard-write",
  "tools/automation/file-organizer",
  "tools/automation/input-hotkey",
  "tools/automation/input-type",
  "tools/developer/git-commit",
  "tools/developer/git-merge",
  "tools/developer/git-push",
  "tools/developer/sandbox-run",
  "tools/devices/android/android-open-app",
  "tools/devices/android/android-transfer",
  "tools/devices/bluetooth/bluetooth-media",
  "tools/devices/bluetooth/bluetooth-send-file",
  "tools/devices/network/network-cast",
  "tools/media/ffmpeg-transcode",
]);

function fixtures(): { tmp: string; repo: string } {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-tools-"));
  fs.writeFileSync(path.join(tmp, "sample.txt"), "hello friday\n");
  fs.writeFileSync(path.join(tmp, "to-move.txt"), "move me\n");
  fs.writeFileSync(path.join(tmp, "to-rename.txt"), "rename me\n");
  fs.writeFileSync(path.join(tmp, "to-delete.txt"), "delete me\n");
  fs.writeFileSync(path.join(tmp, "data.json"), '{"ok":true}\n');
  fs.writeFileSync(path.join(tmp, "rows.csv"), "name,qty\nalpha,1\n");
  try {
    execFileSync(
      "python3",
      [
        "-c",
        "import zipfile; z=zipfile.ZipFile('pack.zip','w'); z.writestr('a.txt','hi'); z.close()",
      ],
      { cwd: tmp },
    );
  } catch {
    /* archive actions fail honestly if zipfile is missing */
  }
  // Git actions run against a throwaway repository, never this checkout.
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(repo);
  try {
    execFileSync("git", ["init", "-q"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "probe@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Probe"], { cwd: repo });
    fs.writeFileSync(path.join(repo, "a.txt"), "hello\n");
    execFileSync("git", ["add", "a.txt"], { cwd: repo });
    execFileSync("git", ["commit", "-q", "-m", "first"], { cwd: repo });
  } catch {
    /* git actions answer honestly when git is missing */
  }
  return { tmp, repo };
}

/** The root a test run injects: dev jobs probe this checkout, git reads the throwaway repo, files use the temp folder. */
const rootFor = (toolkit: Toolkit, tmp: string, repo: string) =>
  toolkit.id === "tools/developer/dev-runner"
    ? ROOT
    : toolkit.id === "tools/developer/git-code"
      ? repo
      : tmp;

describe("FRIDAY tools catalogue (toolkits)", () => {
  it("ships exactly the 83 toolkits, with v2 manifests and no leftover single-purpose packs", () => {
    expect(TOOLKIT_IDS).toHaveLength(83);
    expect(new Set(TOOLKIT_IDS).size).toBe(83);
    expect(toolkits.map((toolkit) => toolkit.id)).toEqual(TOOLKIT_IDS);
    // tools/custom is the owner's: nothing of FRIDAY's lies there.
    expect(TOOLKIT_IDS.filter((id) => id.startsWith("tools/custom/"))).toEqual([]);
    expect(fs.existsSync(path.join(TOOLS, "health"))).toBe(false);
    for (const { id, dir, manifest } of toolkits) {
      expect(manifest.schema, id).toBe(2);
      for (const key of [
        "name",
        "version",
        "category",
        "summary",
        "description",
        "entry",
      ] as const) {
        expect(String(manifest[key] || "").trim(), `${id} ${key}`).not.toBe("");
      }
      expect(id.split("/")[1], id).toBe(manifest.category);
      expect(manifest.entry).toBe("index.cjs");
      expect(fs.existsSync(path.join(dir, "index.cjs")), id).toBe(true);
      expect(Array.isArray(manifest.permissions)).toBe(true);
      expect(manifest.keywords.length, id).toBeGreaterThan(2);
      expect(String(manifest.approvalPrompt).length).toBeGreaterThan(20);
      expect(manifest.approvalPrompt).toMatch(/Allow/);
      const list = Object.values(manifest.actions);
      expect(list.length, id).toBeGreaterThan(0);
      // The toolkit's risk is its most powerful action; it is on when any action is not off by default.
      const top = list.reduce((max, action) => Math.max(max, RISK_RANK[action.risk]), 0);
      expect(RISK_RANK[manifest.risk], id).toBe(top);
      expect(manifest.enabled, id).toBe(list.some((action) => action.default !== "off"));
      // `inputs` (read by the older routers) is every action's parameter names.
      const names = new Set(list.flatMap((action) => Object.keys(action.params.properties ?? {})));
      expect(new Set(manifest.inputs), id).toEqual(names);
    }
    expect(actions.length).toBeGreaterThanOrEqual(400);
    // The two newer categories are declared where the project declares its tool folders.
    const structure = fs.readFileSync(path.join(ROOT, "config/project-structure.json"), "utf8");
    for (const folder of ["tools/knowledge", "tools/productivity"])
      expect(structure, folder).toContain(`"${folder}"`);
  });

  it("gives every action well-formed manifest v2 flags, and names only real Install Manager rows", () => {
    const problems: string[] = [];
    for (const toolkit of toolkits) {
      problems.push(
        ...requiresProblems((toolkit.manifest as { requires?: unknown }).requires, toolkit.id),
      );
      const limits = (toolkit.manifest as { limits?: unknown }).limits;
      if (limits !== undefined) problems.push(...limitsProblems(limits, toolkit.id));
    }
    for (const { id, action } of actions) {
      const extra = action as typeof action & {
        requires?: unknown;
        private?: unknown;
        network?: unknown;
        phrases?: unknown;
        limits?: unknown;
        secretParams?: unknown;
      };
      problems.push(...requiresProblems(extra.requires, id));
      if (extra.private !== undefined) {
        if (typeof extra.private !== "boolean")
          problems.push(`${id}: private must be true or false`);
        // A private output is the owner's alone; the action stays a plain read or a write that asks, never exec,
        // and never sensitive (sensitive is a stronger, separate promise).
        if (extra.private === true && !["safe", "write"].includes(action.risk))
          problems.push(`${id}: a private action is safe or write`);
        if (extra.private === true && action.sensitive)
          problems.push(`${id}: private and sensitive both`);
      }
      if (extra.network !== undefined && typeof extra.network !== "boolean")
        problems.push(`${id}: network must be true or false`);
      if (extra.phrases !== undefined) {
        if (!Array.isArray(extra.phrases) || !extra.phrases.length || extra.phrases.length > 16)
          problems.push(`${id}: phrases is a list of 1 to 16`);
        else
          for (const phrase of extra.phrases)
            if (typeof phrase !== "string" || !phrase.trim() || phrase.length > 160)
              problems.push(`${id}: phrase ${JSON.stringify(phrase)} is not a short sentence`);
      }
      if (extra.limits !== undefined) problems.push(...limitsProblems(extra.limits, id));
      if (extra.secretParams !== undefined) {
        if (!Array.isArray(extra.secretParams) || !extra.secretParams.length)
          problems.push(`${id}: secretParams must be a list`);
        else
          for (const name of extra.secretParams)
            if (!action.params.properties?.[String(name)])
              problems.push(`${id}: secretParams ${String(name)} is not a parameter`);
      }
    }
    expect(problems).toEqual([]);
    // The newer toolkits declare what they need, so health and the Install button have something to read.
    const declaring = NEW_TOOLKIT_IDS.filter((id) => {
      const toolkit = toolkits.find((entry) => entry.id === id);
      if (!toolkit) return false;
      const own = (toolkit.manifest as { requires?: unknown }).requires;
      return (
        own !== undefined ||
        Object.values(toolkit.manifest.actions).some(
          (action) => (action as { requires?: unknown }).requires,
        )
      );
    });
    expect(declaring.length).toBeGreaterThanOrEqual(15);
  });

  it("keeps kernel tools to the first 20 toolkits: a newer toolkit never claims or mirrors one", () => {
    for (const { id, toolkit, action } of actions) {
      if (FIRST_TOOLKIT_IDS.includes(toolkit.id)) continue;
      expect(action.kernelTool ?? null, id).toBeNull();
      expect(action.mirrors ?? [], id).toEqual([]);
      expect(toolkit.manifest.aliases ?? {}, `${toolkit.id} aliases`).toEqual({});
    }
  });

  it("ships every PowerShell helper as 7-bit ASCII with CRLF line ends, and no Python cache", () => {
    const scripts: string[] = [];
    for (const toolkit of toolkits) {
      for (const file of filesUnder(toolkit.dir)) {
        const rel = path.relative(ROOT, file);
        expect(/\.py[co]$/i.test(file), `${rel} is a Python cache file`).toBe(false);
        if (!/\.(ps1|psm1)$/i.test(file)) continue;
        scripts.push(rel);
        const bytes = fs.readFileSync(file);
        expect(
          bytes.findIndex(
            (byte) => byte > 0x7e || (byte < 0x20 && ![0x09, 0x0a, 0x0d].includes(byte)),
          ),
          `${rel} is not 7-bit ASCII`,
        ).toBe(-1);
        const text = bytes.toString("latin1");
        expect(/(^|[^\r])\n/.test(text), `${rel} has a bare LF`).toBe(false);
        expect(/\r(?!\n)/.test(text), `${rel} has a bare CR`).toBe(false);
      }
    }
    // The Windows toolkits run fixed helper scripts.
    expect(scripts.length).toBeGreaterThan(0);
  });

  it("gives every action a strict schema, a valid example and a risk-gated default", () => {
    const kernel = kernelRisk();
    for (const { id, toolkit, action } of actions) {
      expect(["safe", "write", "exec"], id).toContain(action.risk);
      expect(String(action.summary).trim(), id).not.toBe("");
      expect(schemaProblems(action.params), id).toEqual([]);
      for (const key of RUNTIME_KEYS)
        expect(action.params.properties?.[key], `${id} ${key}`).toBeUndefined();
      expect(validateArgs(action.params, action.example), `${id} example`).toEqual([]);
      // safe → on, write → ask, exec → off; sensitive is always off.
      const allowed = { safe: ["on", "off"], write: ["ask", "off"], exec: ["off"] }[action.risk];
      expect(allowed, id).toContain(action.default);
      if (action.sensitive) expect(action.default, id).toBe("off");
      expect(action.sensitive, id).toBe(SENSITIVE.includes(id));
      if (action.risk !== "safe") {
        const prompt = action.approvalPrompt || toolkit.manifest.approvalPrompt;
        expect(String(prompt).length, id).toBeGreaterThan(20);
        expect(prompt, id).toMatch(/Allow/);
      }
      // A kernel-backed action never claims less than the kernel's own tier.
      if (action.kernelTool) {
        expect(kernel[action.kernelTool], id).toBeDefined();
        expect(RISK_RANK[action.risk], id).toBeGreaterThanOrEqual(
          RISK_RANK[kernel[action.kernelTool]!],
        );
      }
      for (const name of action.mirrors)
        expect(kernel[name], `${id} mirrors ${name}`).toBeDefined();
    }
    // Every shipped toolkit offers something that works straight away, and nothing that runs code is on.
    expect(
      actions.filter(({ action }) => action.risk === "safe" && action.default === "on").length,
    ).toBeGreaterThan(80);
    expect(
      actions.filter(({ action }) => action.risk === "exec" && action.default !== "off"),
    ).toEqual([]);
  });

  it("reaches every kernel tool from one catalogue action, and mirrors each at most once", () => {
    const kernel = kernelRisk();
    expect(Object.keys(kernel).length).toBeGreaterThanOrEqual(74);
    const reached = new Set<string>();
    const mirroredBy = new Map<string, string[]>();
    for (const { id, action } of actions) {
      if (action.kernelTool) reached.add(action.kernelTool);
      for (const name of action.mirrors) {
        reached.add(name);
        mirroredBy.set(name, [...(mirroredBy.get(name) ?? []), id]);
      }
    }
    const missing = Object.keys(kernel).filter(
      (name) => !reached.has(name) && !KERNEL_NOT_A_TOOL.includes(name),
    );
    expect(missing).toEqual([]);
    for (const name of KERNEL_NOT_A_TOOL) expect(reached.has(name), name).toBe(false);
    for (const [name, ids] of mirroredBy) {
      if (SHARED_MIRRORS[name]) expect([...ids].sort(), name).toEqual(SHARED_MIRRORS[name]);
      else expect(ids, name).toHaveLength(1);
    }
    // A shared mirror is only ever a write-or-higher action the owner can switch off (an off wins).
    for (const [name, ids] of Object.entries(SHARED_MIRRORS))
      for (const id of ids) {
        const found = actions.find((entry) => entry.id === id);
        expect(found, `${name} ${id}`).toBeDefined();
        expect(RISK_RANK[found!.action.risk], id).toBeGreaterThanOrEqual(RISK_RANK.write);
      }
  });

  it("dispatches exactly the declared actions and sends kernel actions to the kernel", async () => {
    for (const toolkit of toolkits) {
      const mod = loadModule(toolkit);
      expect(typeof mod.run, toolkit.id).toBe("function");
      expect([...mod.actions].sort(), toolkit.id).toEqual(
        Object.keys(toolkit.manifest.actions).sort(),
      );
      const unknown = await mod.run({ action: "no-such-action" });
      expect(unknown.ok).toBe(false);
      expect(String(unknown.error)).toMatch(/Unknown action/);
      for (const [name, action] of Object.entries(toolkit.manifest.actions)) {
        if (!action.kernelTool) continue;
        const result = await mod.run({ action: name, ...action.example });
        expect(result, `${toolkit.id}#${name}`).toMatchObject({
          ok: false,
          needsKernel: true,
          kernelTool: action.kernelTool,
        });
      }
      for (const name of Object.keys(mod.kernelArgs ?? {})) {
        expect(
          toolkit.manifest.actions[name]?.kernelTool,
          `${toolkit.id} kernelArgs.${name}`,
        ).toBeTruthy();
      }
    }
    const files = loadModule(toolkits.find((toolkit) => toolkit.id === "tools/filesystem/files")!);
    expect(files.kernelArgs!.rename!({ path: "notes/a.txt", name: "b.txt" })).toEqual({
      from: "notes/a.txt",
      to: "notes/b.txt",
    });
    for (const name of ["../b.txt", "..\\b.txt", "sub\\b.txt", "C:b.txt", "..", ""])
      expect(() => files.kernelArgs!.rename!({ path: "a.txt", name }), name).toThrow(
        /plain file name/,
      );
    const devices = loadModule(
      toolkits.find((toolkit) => toolkit.id === "tools/devices/devices-hub")!,
    );
    expect(devices.kernelArgs!.android_input!({ gesture: "tap", x: 1, y: 2, root: "/x" })).toEqual({
      action: "tap",
      x: 1,
      y: 2,
    });
  });

  it("keeps every one of the 178 old ids as an alias of a real action", () => {
    expect(LEGACY_IDS).toHaveLength(178);
    const index = aliasIndex(toolkits);
    expect([...index.keys()].sort()).toEqual([...LEGACY_IDS].sort());
    const real = new Set(toolkits.map((toolkit) => toolkit.id));
    for (const [legacy, { toolkit, alias }] of index) {
      expect(real.has(legacy), `${legacy} collides with a toolkit id`).toBe(false);
      // Exactly one way to pick the action: a fixed action, or one input with a default.
      expect(Boolean(alias.action) !== Boolean(alias.presetByInput), legacy).toBe(true);
      if (alias.presetByInput) expect(alias.presetByInput.default, legacy).toBeTruthy();
      const targets = aliasTargets(alias);
      expect(targets.length, legacy).toBeGreaterThan(0);
      for (const { action, preset } of targets) {
        const target = toolkit.manifest.actions[action];
        expect(target, `${legacy} -> ${action}`).toBeDefined();
        expect(
          validateArgs({ ...target!.params, required: [] }, preset),
          `${legacy} preset`,
        ).toEqual([]);
      }
    }
  });

  it("resolves every tool id a shipped workflow names", () => {
    const real = new Set(toolkits.map((toolkit) => toolkit.id));
    const index = aliasIndex(toolkits);
    const saved = path.join(ROOT, "workflows");
    const refs: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name === "workflow.json") {
          const steps = (JSON.parse(fs.readFileSync(full, "utf8")).steps ?? []) as {
            ref?: string;
          }[];
          for (const step of steps)
            if (String(step.ref || "").startsWith("tools/")) refs.push(String(step.ref));
        }
      }
    };
    walk(saved);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) expect(real.has(ref.split("#")[0]!) || index.has(ref), ref).toBe(true);
  });

  it("is discovered by capabilities.list", () => {
    const report = capabilities.list({ appRoot: ROOT, workspaceRoot: null });
    const ids = new Set(
      report.items.filter((item) => item.tree === "tools").map((item) => item.id),
    );
    for (const id of TOOLKIT_IDS) expect(ids.has(id), `capabilities.list missing ${id}`).toBe(true);
  });

  it("runs every action example and every old id on its old sample", async () => {
    const { tmp, repo } = fixtures();
    try {
      for (const { id, toolkit, name, action } of actions) {
        if (action.kernelTool) continue;
        const mod = loadModule(toolkit);
        const input = {
          action: name,
          ...action.example,
          root: rootFor(toolkit, tmp, repo),
          probe: true,
        };
        const result = await runBounded(id, () => mod.run(input), 90_000);
        expect(result, `${id} returned nothing`).toBeTruthy();
        expect(typeof result, id).toBe("object");
        expect(String(result.error || ""), id).not.toMatch(/Unknown action|must be one of/);
      }
      const index = aliasIndex(toolkits);
      for (const legacy of LEGACY_IDS) {
        const { toolkit, alias } = index.get(legacy)!;
        const leaf = legacy.split("/").pop()!;
        const sample = legacySample(leaf, tmp, repo);
        const { action, input } = applyAlias(alias, sample);
        const target = toolkit.manifest.actions[action]!;
        const problems = validateArgs(target.params, withoutRuntimeKeys(input));
        if (LEGACY_SAMPLE_MISSING_REQUIRED.has(legacy)) {
          expect(problems.join(" "), legacy).toMatch(/is required/);
          expect(
            problems.filter((problem) => !/is required/.test(problem)),
            legacy,
          ).toEqual([]);
        } else {
          expect(problems, legacy).toEqual([]);
        }
        if (target.kernelTool) continue;
        const root = sample["root"] ?? rootFor(toolkit, tmp, repo);
        const result = await runBounded(
          legacy,
          () => loadModule(toolkit).run({ ...input, action, root }),
          90_000,
        );
        expect(result, `${legacy} returned nothing`).toBeTruthy();
        expect(typeof result, legacy).toBe("object");
        expect(String(result.error || ""), legacy).not.toMatch(/Unknown action/);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 600_000);

  it("gives the merged actions the old answers", async () => {
    const text = loadModule(toolkits.find((toolkit) => toolkit.id === "tools/text/text-toolkit")!);
    expect(await text.run({ action: "encode", text: "friday", codec: "base64" })).toMatchObject({
      ok: true,
      text: "ZnJpZGF5",
    });
    expect(await text.run({ action: "decode", text: "a &amp; b", codec: "html" })).toMatchObject({
      ok: true,
      text: "a & b",
    });
    expect(await text.run({ action: "lines", text: "b\na", op: "sort" })).toMatchObject({
      ok: true,
      text: "a\nb",
    });
    expect(await text.run({ action: "strip", html: "<p>Hi</p>", kind: "html" })).toMatchObject({
      ok: true,
      text: "Hi",
    });
    expect(await text.run({ action: "hash", text: "friday", algorithm: "md5" })).toMatchObject({
      ok: true,
      algorithm: "md5",
    });
    expect(await text.run({ action: "encode", text: "x", codec: "rot13" })).toMatchObject({
      ok: false,
    });
    const calc = loadModule(toolkits.find((toolkit) => toolkit.id === "tools/math/calc-time")!);
    expect(await calc.run({ action: "calc", op: "sum", text: "1, 2, 3" })).toMatchObject({
      ok: true,
    });
    const sysmon = loadModule(
      toolkits.find((toolkit) => toolkit.id === "tools/system/system-monitor")!,
    );
    const refused = await sysmon.run({ action: "env_var", name: "OPENAI_API_KEY" });
    expect(refused).toMatchObject({ ok: false, refused: true });
    expect(JSON.stringify(refused)).not.toContain("value");
    expect(await sysmon.run({ action: "env_var", name: "PATH" })).toMatchObject({
      ok: true,
      name: "PATH",
    });
    expect(await sysmon.run({ action: "os" })).toMatchObject({
      ok: true,
      uptime: expect.any(Object),
    });
    const git = loadModule(toolkits.find((toolkit) => toolkit.id === "tools/developer/git-code")!);
    expect(
      await git.run({ action: "push", branch: "main", remote: "origin", root: os.tmpdir() }),
    ).toMatchObject({ ok: false, refused: true });
    expect(
      await git.run({ action: "push", branch: "HEAD:master", root: os.tmpdir() }),
    ).toMatchObject({ ok: false, refused: true });
    expect(await git.run({ action: "show", rev: "--output=/tmp/x" })).toMatchObject({ ok: false });
    // A token in a remote URL never reaches the answer.
    const remoteRepo = fs.mkdtempSync(path.join(os.tmpdir(), "friday-remote-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: remoteRepo });
      execFileSync(
        "git",
        ["remote", "add", "origin", "https://owner:tok_probe_123@example.com/a/b.git"],
        { cwd: remoteRepo },
      );
      const remotes = await git.run({ action: "remotes", root: remoteRepo });
      expect(remotes).toMatchObject({ ok: true });
      expect(String(remotes["output"])).toContain("example.com/a/b.git");
      expect(JSON.stringify(remotes)).not.toContain("tok_probe_123");
    } catch (error) {
      // No git on this machine: the redaction has nothing to read.
      if (!/ENOENT/.test(String(error))) throw error;
    } finally {
      fs.rmSync(remoteRepo, { recursive: true, force: true });
    }
    const vault = loadModule(
      toolkits.find((toolkit) => toolkit.id === "tools/system/secrets-vault")!,
    );
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-vault-"));
    try {
      const saved = await vault.run({
        action: "set",
        id: "probe",
        value: "secret-probe",
        root: tmp,
      });
      expect(JSON.stringify(saved)).not.toContain("secret-probe");
      // The save is awaited: the answer says it was stored, not a bare id.
      expect(saved).toMatchObject({ ok: true, id: "probe" });
      expect(await vault.run({ action: "list_ids", root: tmp })).toMatchObject({
        ok: true,
        ids: ["probe"],
      });
      expect(await vault.run({ action: "get_value", id: "probe", root: tmp })).toMatchObject({
        ok: true,
        value: "secret-probe",
      });
      expect(await vault.run({ action: "delete", id: "probe", root: tmp })).toMatchObject({
        ok: true,
        deleted: true,
      });
      expect(await vault.run({ action: "has", id: "probe", root: tmp })).toMatchObject({
        ok: true,
        present: false,
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
