/**
 * Shipped tools catalogue: the 20 toolkits under tools/<category>/<toolkit>/tool.json (manifest v2). Every
 * action has a strict schema, a risk-gated default (safe on, write ask, exec off, sensitive off) and an example
 * that validates and runs; every kernel tool is reached by an action; and every one of the 178 single-purpose
 * ids the toolkits replaced still resolves (as an alias) and runs on its old sample input.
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

const TOOLKIT_IDS = [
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
  "tools/developer/shell#cmd",
  "tools/developer/shell#powershell",
  "tools/developer/shell#workspace",
  "tools/devices/devices-hub#android_input",
  "tools/network/network-doctor#port_check",
  "tools/system/secrets-vault#get_value",
];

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
  it("ships exactly the 20 toolkits, with v2 manifests and no leftover single-purpose packs", () => {
    expect(toolkits.map((toolkit) => toolkit.id)).toEqual(TOOLKIT_IDS);
    expect(fs.readdirSync(path.join(TOOLS, "custom")).every((name) => name === "index.ts")).toBe(
      true,
    );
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
    expect(actions.length).toBeGreaterThanOrEqual(165);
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
    for (const [name, ids] of mirroredBy) expect(ids, name).toHaveLength(1);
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
