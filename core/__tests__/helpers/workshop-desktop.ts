/**
 * `window.friday` for the Sandbox, Friday Hub and Import pages: the real electron modules (importer, import repair, Hub lab,
 * sandbox lab, git work) on throwaway folders. Faked are the windows that choose files, GitHub, installs of programs, the
 * pack test of a capability and FRIDAY's own full test run, which take minutes or need the network.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { act } from "react";
import { expect, vi } from "vitest";
import { click, settle, visibleNames } from "./dom-mount";
import { makeTemp, removeTemp } from "./temp-dir";

const require_ = createRequire(import.meta.url);
// Electron modules answer loose JSON.
type Any = any;

export function workshopDesktop() {
  const base = makeTemp("friday-workshop-");
  const root = path.join(base, "FRIDAY");
  const source = path.join(base, "source");
  fs.mkdirSync(root);
  fs.mkdirSync(source);
  const importer = require_("../../../electron/importer.cjs") as Any;
  const repair = require_("../../../electron/import-upgrade.cjs") as Any;
  const hubLab = require_("../../../electron/hub-lab.cjs") as Any;
  const lab = require_("../../../electron/sandbox-lab.cjs") as Any;
  const dev = require_("../../../electron/dev-workflow.cjs") as Any;
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
      cwd: source,
      stdio: "pipe",
    }).toString();
  fs.writeFileSync(path.join(source, "README.md"), "FRIDAY\n");
  git("init", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.invalid");
  git("add", "-A");
  git("commit", "-m", "start");

  const scans = new Map<string, Any>();
  const state = {
    /** What the next native picker answers; null means the owner closed it. */
    picked: null as string | null,
    calls: [] as { name: string; args: Any[] }[],
    opened: [] as string[],
    /** Items whose own test fails. */
    broken: new Set<string>(),
    enabled: {} as Record<string, boolean>,
    ownTests: { ok: true, steps: [{ name: "Typecheck", ok: true }] } as Any,
    regression: { ok: true, checks: [] } as Any,
    pulls: [] as Any[],
    githubSays: "" as string,
    connections: [
      {
        id: "self",
        repo: "",
        label: "FRIDAY",
        role: "self",
        hasToken: false,
        private: false,
        defaultBranch: "main",
        localPath: null,
      },
    ] as Any[],
    selected: "self",
    engines: [] as Any[],
    tools: [
      {
        id: "node",
        label: "Node.js",
        required: true,
        ok: true,
        detail: "v26",
        path: "/node",
        source: "nodejs.org",
      },
      {
        id: "go",
        label: "Go",
        required: false,
        ok: false,
        detail: "spawn go ENOENT",
        path: null,
        source: "go.dev",
      },
    ] as Any[],
  };
  const listeners = {
    output: new Set<(e: Any) => void>(),
    step: new Set<(e: Any) => void>(),
    build: new Set<(e: Any) => void>(),
  };
  const check = (id: string) =>
    state.broken.has(id)
      ? { id, ok: false, enabled: false, error: "it threw: no" }
      : { id, ok: true, enabled: (state.enabled[id] = true) };
  const keepScan = (scan: Any) => (scan.ok && scans.set(scan.id, scan), scan);
  const staged = (id: string) => scans.get(id)?.contentRoot as string | undefined;
  const github = (more: Any) =>
    state.githubSays ? { ok: false, error: state.githubSays } : { ok: true, ...more };
  const doors: Record<string, (...args: Any[]) => unknown> = {
    pickImportZip: () =>
      state.picked ? { ok: true, file: state.picked } : { ok: false, cancelled: true },
    pickImportFolder: () =>
      state.picked ? { ok: true, folder: state.picked } : { ok: false, cancelled: true },
    scanImport: async (from: string) => keepScan(await importer.scanImport({ root, source: from })),
    inspectImport: async (id: string) => {
      const files = importer.stagedPlacements(scans.get(id));
      return { ...(await repair.inspectStaged({ files })), files };
    },
    repairImport: (id: string, wanted: Any) => {
      const done = repair.repairStaged({ dir: staged(id), wanted });
      scans.set(id, importer.refreshScan(scans.get(id)));
      return done;
    },
    verifyImportPacks: (id: string) => {
      const names = importer
        .stagedPlacements(scans.get(id))
        .map((f: Any) => f.dest.split("/").slice(0, 3).join("/"))
        .filter(
          (dest: string, i: number, all: string[]) =>
            /^skills\/custom\/[^.]+$/.test(dest) && all.indexOf(dest) === i,
        );
      const packs = names.map((name: string) => ({
        ...check(name),
        kind: "skill",
        id: name.split("/").pop(),
        detail: state.broken.has(name) ? "it threw: no" : "passed",
      }));
      return { ok: packs.every((p: Any) => p.ok), packs };
    },
    verifyImport: () => state.ownTests,
    applyImport: async (id: string, options: Any) => {
      const done = await importer.applyImport({
        root,
        scan: scans.get(id),
        areas: options?.areas ?? null,
        keepBackup: options?.keepBackup !== false,
      });
      return done.ok ? { ...done, verification: done.capabilities.map(check) } : done;
    },
    rollbackImport: (backup: string) => importer.rollbackImport({ root, backup }),
    revealImport: (target: string) => (state.opened.push(target), true),
    scanWorkspace: () => ({}),
    verifyCapability: check,
    setCapabilityEnabled: (id: string, on: boolean) => ((state.enabled[id] = on), { ok: true }),
    toolPackSettings: () => ({ ok: true, settings: [], keys: [] }),
    hubFiles: (id: string) =>
      staged(id) ? hubLab.listStaged({ dir: staged(id) }) : { ok: false, error: "gone" },
    hubRead: (id: string, file: string) => hubLab.readStaged({ dir: staged(id), file }),
    hubWrite: (id: string, file: string, content: string) =>
      hubLab.writeStaged({ dir: staged(id), file, content }),
    hubAnalyze: (id: string) => hubLab.analyze({ root, dir: staged(id) }),
    hubExtract: (id: string, groups: string[]) => {
      const done = hubLab.extract({ root, dir: staged(id), groups });
      return done.ok ? { ...done, verification: done.capabilities.map(check) } : done;
    },
    hubWorkbench: (id: string, name: string) => {
      const made = lab.createProject(root, { name: `hub-${name}`, template: "blank" });
      lab.importFolder(root, { id: made.project.id, folder: staged(id) });
      return { ok: true, project: made.project };
    },

    githubHubConnections: () => ({
      ok: true,
      selectedId: state.selected,
      connections: state.connections,
    }),
    githubHubAddConnection: ({ repo }: Any) => {
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo))
        return { ok: false, error: "Enter a repository as owner/name." };
      state.connections = [
        ...state.connections,
        {
          id: repo,
          repo,
          label: repo,
          role: "linked",
          hasToken: false,
          private: false,
          visibility: "public",
          defaultBranch: "main",
          localPath: null,
        },
      ];
      state.selected = repo;
      return { ok: true, checkout: { ok: true } };
    },
    githubHubRemoveConnection: (id: string) => {
      state.connections = state.connections.filter((c) => c.id !== id);
      state.selected = "self";
      return { ok: true };
    },
    githubHubSelectConnection: (id: string) => (
      (state.selected = id),
      { ok: true, checkout: { ok: true } }
    ),
    githubHubTestConnection: (id: string) => github({ repo: id }),
    githubHubWorkflows: () =>
      github({
        workflows: [
          { id: 1, name: "Nightly", path: ".github/workflows/nightly.yml", state: "active" },
          { id: 2, name: "Release", path: ".github/workflows/release.yml", state: "active" },
        ],
      }),
    githubHubReleases: () =>
      github({
        releases: [{ tag: "v1", name: "One", url: "https://github.com/a/b/releases/v1", at: 1 }],
      }),
    githubHubDispatchWorkflow: () => ({ ok: true, dispatched: true }),
    githubReleases: () => github({ releases: [], latest: null }),
    githubReleaseRuns: () => github({ runs: [] }),
    githubReleaseStatus: () => github({}),
    githubBuildAndRelease: () => ({ ok: true }),
    githubCheck: () => ({ ok: true }),

    devWorkspace: async () => ({
      ...(await dev.workspace(root, source)),
      hubRole: "self",
      connectedRepo: "a/b",
    }),
    devDiff: (file: string) => dev.diff(root, { dir: source, file }),
    devValidate: async () => ({
      ok: true,
      summary: "3 check(s) passed.",
      results: [{ id: "test", label: "Tests", state: "passed" }],
    }),
    devBranch: (payload: Any) => dev.createBranch(root, { ...payload, dir: source }),
    devCheckoutBranch: (payload: Any) => dev.checkoutBranch(root, { ...payload, dir: source }),
    devPublish: () => ({ ok: true, branch: git("rev-parse", "--abbrev-ref", "HEAD").trim() }),
    devOpenPullRequest: () => ({ ok: true, number: 7, url: "https://github.com/a/b/pull/7" }),
    devPullRequests: () => github({ pulls: state.pulls }),
    devChangeSets: () => ({ ok: true, changeSets: dev.changeSets(root) }),
    devQueueChangeSet: (entry: Any) => dev.queueChangeSet(root, entry),
    devUpdateChangeSet: (id: string, patch: Any) => dev.updateChangeSet(root, id, patch),
    devRemoveChangeSet: (id: string) => dev.removeChangeSet(root, id),
    devListFiles: () => dev.listWorkingFiles(root, { dir: source }),
    devReadFile: (file: string) => dev.readWorkingFile(root, { dir: source, file }),
    devWriteFile: (payload: Any) => dev.writeWorkingFile(root, { ...payload, dir: source }),
    devCommitFiles: (payload: Any) => dev.commitWorkingTree(root, { ...payload, dir: source }),
    devHistory: () => dev.history(root, { dir: source }),
    devMergedPullRequests: () => github({ pulls: [] }),
    devCommit: (sha: string) => dev.commitDetail(root, { dir: source, sha }),
    devRestorePreview: (sha: string) => dev.restorePreview(root, { dir: source, sha }),
    devRevertCommit: (payload: Any) => dev.revertCommit(root, { ...payload, dir: source }),
    devRestoreCommit: (payload: Any) => dev.restoreToCommit(root, { ...payload, dir: source }),

    sandboxSummary: () => lab.summary(root, source),
    sandboxDetectRuntime: () => ({ ok: true, tools: state.tools }),
    sandboxInstallRuntime: (id: string) => {
      state.tools = state.tools.map((t) =>
        t.id === id ? { ...t, ok: true, detail: "installed" } : t,
      );
      return { ok: true };
    },
    sandboxEngines: () => ({
      ok: true,
      engines: state.engines,
      usable: ["process"],
      selected: {
        ok: true,
        id: "process",
        label: "Guarded process",
        isolated: false,
        source: "x",
        cached: false,
        detail: "",
        warning:
          "No OS isolation engine is available on this machine. Tried: docker: spawn docker ENOENT",
      },
    }),
    sandboxStartEngine: () => ({ ok: true, detail: "Docker started." }),
    sandboxInstallEngine: () => ({ ok: false, declined: true }),
    sandboxSetEngine: (id: string, engine: string) => lab.setProjectEngine(root, id, engine),
    sandboxLaunchEngine: () => ({ ok: true, detail: "Windows Sandbox session started." }),
    sandboxCreateProject: (options: Any) => {
      const made = lab.createProject(root, { ...options, sourceRoot: source });
      if (made.ok) lab.setProjectEngine(root, made.project.id, "process");
      return made;
    },
    sandboxRemoveProject: (id: string) => lab.removeProject(root, id),
    sandboxListFiles: (id: string) => lab.listFiles(root, id),
    sandboxPlanChecks: (id: string) => lab.planProjectChecks(root, id),
    sandboxReadFile: (id: string, file: string) => lab.readFile(root, id, file),
    sandboxWriteFile: (id: string, file: string, text: string) =>
      lab.writeFile(root, id, file, text),
    sandboxDeleteFile: (id: string, file: string) => lab.deleteFile(root, id, file),
    sandboxImportFolder: (id: string) =>
      state.picked
        ? lab.importFolder(root, { id, folder: state.picked })
        : { ok: false, cancelled: true },
    sandboxExec: (options: Any) =>
      lab.runCommand(root, options, (event: Any) => listeners.output.forEach((fn) => fn(event))),
    sandboxCancel: (id: string) => lab.cancelRun(id),
    sandboxLog: (id: string) => lab.readLog(root, id),
    sandboxDiff: (id: string) => lab.diffToSource(root, id, source),
    sandboxApply: ({ id, files, note, expect: reviewed }: Any) => {
      const applied = lab.applyToSource(root, id, source, files, { note, expect: reviewed });
      if (!applied.ok || state.regression.ok) return applied.ok ? { ok: true, applied } : applied;
      lab.rollbackApply(root, applied);
      return { ok: false, rolledBack: true, regression: state.regression };
    },
    sandboxRollback: (id: string) => lab.rollbackApply(root, id),
    sandboxReveal: (target: string) => (state.opened.push(target), { ok: true }),

    buildRoot: () => ({ ok: true, root: source, ready: true }),
    factoryListKept: () =>
      fs.existsSync(path.join(root, "kept"))
        ? fs
            .readdirSync(path.join(root, "kept"))
            .map((name) => ({ name, path: path.join(root, "kept", name), bytes: 10, at: 1 }))
        : [],
    factoryKeep: (file: string) => {
      fs.mkdirSync(path.join(root, "kept"), { recursive: true });
      fs.copyFileSync(file, path.join(root, "kept", path.basename(file)));
      return { ok: true, path: file };
    },
    factorySaveAs: () => ({ ok: false, cancelled: true }),
    factoryPickSource: () =>
      state.picked
        ? { ok: true, root: state.picked, name: "notes", version: "2.0.0" }
        : { ok: false, cancelled: true },
    startBuild: (kind: string, options: Any) => {
      const file = path.join(
        base,
        `${options.name}-${options.version}.${kind === "zip" ? "zip" : "exe"}`,
      );
      fs.writeFileSync(file, "built");
      setTimeout(
        () =>
          listeners.build.forEach((fn) =>
            fn({
              id: "b1",
              clientId: options.clientId,
              progress: 100,
              step: "Build finished",
              status: "done",
              artifact: file,
            }),
          ),
        5,
      );
      return { ok: true, id: "b1" };
    },
    cancelBuild: () => ({ ok: true }),
  };
  const plain = (value: unknown) => (value === undefined ? value : structuredClone(value));
  const friday: Record<string, unknown> = {
    isDesktop: true,
    ...Object.fromEntries(
      Object.entries(doors).map(([name, door]) => [
        name,
        async (...args: unknown[]) => {
          state.calls.push({ name, args: args as Any[] });
          return plain(await door(...args.map(plain)));
        },
      ]),
    ),
  };
  const on = (set: Set<(e: Any) => void>) => (fn: (e: Any) => void) => (
    set.add(fn),
    () => set.delete(fn)
  );
  friday["onSandboxOutput"] = on(listeners.output);
  friday["onDevValidateProgress"] = on(listeners.step);
  friday["onBuildProgress"] = on(listeners.build);
  Object.assign(window, { friday });
  return {
    base,
    root,
    source,
    state,
    git,
    called: (name: string) => state.calls.filter((call) => call.name === name),
    folder(name: string, files: Record<string, string>) {
      const dir = path.join(base, "in", name);
      for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), text);
      }
      return dir;
    },
    close() {
      delete (window as { friday?: unknown }).friday;
      removeTemp(base);
    },
  };
}

/** A skill as it comes in from outside. */
export const SKILL_FILES = {
  "skill.json": JSON.stringify({
    name: "word-tally",
    version: "1.0.0",
    kind: "skill",
    description: "Counts words.",
    entry: "index.mjs",
    capabilities: ["count words"],
  }),
  "index.mjs": "export async function run() { return { ok: true }; }\n",
};

/** Pressing and reading a page the way the owner does. */
export const wait = async (ms = 40) => {
  await settle(3);
  await act(async () => {
    await new Promise((next) => setTimeout(next, ms));
  });
  await settle(3);
};
export const until = (check: () => void) =>
  vi.waitFor(async () => {
    await settle(2);
    check();
  }, 20_000);
export const names = () => visibleNames(document.body);
const label = (node: Element) =>
  (node.getAttribute("aria-label") ?? node.textContent ?? "").replace(/\s+/g, " ").trim();
export const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")]
    .filter((b) => label(b) === name)
    .at(-1);
export const press = async (name: string) => {
  await until(() => {
    expect(button(name), name).toBeTruthy();
    expect(button(name)!.disabled, `"${name}" is off: ${button(name)!.title}`).toBe(false);
  });
  await click(button(name));
  await wait();
};
export const tab = async (name: string) => {
  const node = [...document.querySelectorAll<HTMLElement>('[role="tab"]')]
    .filter((t) => (t.textContent ?? "").trim().startsWith(name))
    .at(-1);
  await click(node);
  await wait();
};
export const type = async (name: string, value: string) => {
  const field = [
    ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input,textarea"),
  ]
    .filter((f) => (f.getAttribute("aria-label") ?? "").startsWith(name))
    .at(-1);
  expect(field, name).toBeTruthy();
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(field, value);
    field!.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
/** Opens a menu (Radix reads the pointer) and picks one entry. */
export const pick = async (menu: string, entry: string) => {
  const opener = button(menu)!;
  await act(async () => {
    opener.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  await wait();
  const item = [...document.querySelectorAll('[role="menuitem"]')].find((i) =>
    label(i).startsWith(entry),
  );
  await click(item);
  await wait();
};
