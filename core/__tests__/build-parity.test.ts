/**
 * One build, three callers. The CMD pack runs scripts/build-windows.cmd, a thin
 * wrapper over scripts/build-pipeline.cjs; PR Validation, FRIDAY Release and FRIDAY
 * Test Build reach the same wrapper through the friday-build composite action.
 * A green PR only means something for the phases it actually runs, so the
 * phases the PR jobs cover are compared with the whole pipeline: adding a phase
 * fails this test until PR Validation covers it, so the gap can never grow quietly.
 * The workflow files are only read here.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { BUILD_ACTION, phasesRunByPr, pipeline, prBuildSteps } from "./helpers/pr-validation";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const pr = read(".github/workflows/pr-validation.yml");
const packageJob = pr.slice(pr.indexOf("\n  package-windows:\n"), pr.indexOf("\n  validate:\n"));

describe("PR Validation runs every phase of the shared build", () => {
  it("builds through the friday-build action with the production channel and the pr-validation caller", () => {
    const steps = prBuildSteps();
    expect(steps.map((step) => step.job)).toEqual([
      "package-windows",
      "update-windows",
      "lifecycle-windows",
    ]);
    const [pack, update, lifecycle] = steps;
    // The lifecycle job builds only the installer (no setup), strict, and runs the smoke on it afterwards.
    expect(lifecycle?.inputs).toEqual({
      gate: "lifecycle-windows",
      caller: "pr-validation",
      setup: "false",
      through: "package",
      targets: "nsis",
      strict: "true",
    });
    // The lifecycle job: setup and doctor first, the whole pipeline, strict.
    expect(pack?.inputs).toEqual({
      gate: "package-windows",
      caller: "pr-validation",
      setup: "true",
      strict: "true",
      "installer-smoke-elsewhere": "true",
    });
    // The update job: only the installer (no setup, no smoke); the smoke is the hand-run step after it.
    expect(update?.inputs).toEqual({
      gate: "update-windows",
      caller: "pr-validation",
      setup: "false",
      through: "package",
      targets: "nsis",
      strict: "true",
    });
    // The action's default channel is production, the one FRIDAY Release builds.
    const action = read(".github/actions/friday-build/action.yml");
    expect(action).toMatch(
      /channel:\n\s+description:[^\n]*\n\s+required: false\n\s+default: production/,
    );
  });

  it("covers every phase of the pipeline: no gap between a green PR and a release build", () => {
    expect(phasesRunByPr()).toEqual(pipeline.PHASES);
  });

  it("builds both deliverables, unsigned and unpublished", () => {
    const parsed = pipeline.parseArgs([
      "node",
      "build-pipeline.cjs",
      "--channel",
      "production",
      "--caller",
      "pr-validation",
    ]);
    expect(parsed.targets).toEqual(["nsis", "portable"]);
    expect(packageJob).toContain("caller: pr-validation");
    expect(packageJob).not.toContain("--publish");
    expect(packageJob).not.toContain("CSC_");
    expect(packageJob).not.toContain("WINDOWS_SIGNING");
  });

  it("keeps the old separate Windows steps out, so there is one way to build", () => {
    for (const old of [
      "node scripts/electron-pack.cjs",
      "node scripts/verify-build.cjs",
      "-File scripts/windows-installer-smoke.ps1",
      "run: npm run build:desktop",
      "build-pipeline.cjs",
      "electron-builder",
      "Add-MpPreference",
    ]) {
      expect(packageJob, old).not.toContain(old);
    }
  });
});

describe("the update path is proven by every caller", () => {
  it("runs from verify-build, which PR Validation, FRIDAY Release and the CMD pack all run", () => {
    expect(read("scripts/verify-build.cjs")).toContain("verify-update-path.cjs");
    expect(pipeline.PHASE_COMMANDS["verify-artifacts"]).toContain("scripts/verify-build.cjs");
    expect(phasesRunByPr()).toContain("verify-artifacts");
    const release = read(".github/workflows/release.yml");
    // Release builds through the same action, so its build runs verify-artifacts too (the chain test below pins
    // the workflow-to-wrapper path).
    const publish = release.slice(release.indexOf("\n  publish:\n"));
    const at = publish.indexOf(`uses: ${BUILD_ACTION}`);
    expect(at).toBeGreaterThan(-1);
    expect(publish.slice(at, at + 1200)).toMatch(/\n\s+caller: release\n/);
    expect(publish.slice(at, at + 1200)).not.toMatch(/\n\s+through:/);
  });

  it("checks that every electron module is inside the package, from verify-build as well as its own phase", () => {
    const verify = read("scripts/verify-build.cjs");
    expect(verify).toContain("packaged-requires.cjs");
    expect(verify).toContain('"--asar", asar');
    expect(pipeline.PHASE_COMMANDS["packaged-requires"]).toContain("scripts/packaged-requires.cjs");
  });

  it("is exercised by the installer smoke too: install, boot, reinstall, silent update, uninstall", () => {
    const smoke = read("scripts/windows-installer-smoke.ps1");
    for (const step of ["Run-Setup", "Verify-Boot", '"--updated", "--force-run"', "/DELETEDATA"]) {
      expect(smoke).toContain(step);
    }
    expect(phasesRunByPr()).toContain("installer-smoke");
  });
});

describe("the CMD pack is the same build as Release", () => {
  it("is a thin wrapper over the shared pipeline with the production channel", () => {
    const cmd = read("scripts/build-windows.cmd");
    expect(cmd).toContain('scripts\\build-pipeline.cjs" --channel production --caller cmd');
    expect(cmd).not.toContain("electron-pack.cjs");
    expect(cmd).not.toContain("release-manifest.cjs");
  });

  it("builds the same two deliverables and the same manifest as Release", () => {
    const parsed = (
      require_(path.join(ROOT, "scripts/build-pipeline.cjs")) as {
        parseArgs: (argv: string[]) => { targets: string[]; channel: string };
      }
    ).parseArgs(["node", "build-pipeline.cjs", "--channel", "production", "--caller", "cmd"]);
    expect(parsed.targets).toEqual(["nsis", "portable"]);
    expect(pipeline.PHASE_COMMANDS["manifest"]).toEqual(["scripts/release-manifest.cjs"]);
    // Release attaches exactly what the pipeline produces: the installer's block map included.
    const release = read(".github/workflows/release.yml");
    expect(release).toContain('exe.blockmap" \\');
  });
});

describe("builtins.json and the wheelhouse ride the one shared build", () => {
  type Api = {
    PHASES: string[];
    PHASE_COMMANDS: Record<string, string[]>;
    parseArgs: (argv: string[]) => { from: string; through: string; targets: string[] };
    selectedPhases: (options: { from: string; through: string }) => string[];
    installerBounds: (manifest: unknown) => { ceiling: number; floor: number };
    assertPackagedLayout: (input: {
      releaseDir: string;
      manifest: unknown;
      targets: string[];
      env?: Record<string, string | undefined>;
      wheels?: unknown[];
    }) => { ok: boolean };
    writeBuiltins: (input: { root: string; outFile?: string; version?: string }) => {
      schema: number;
      release: string;
      trees: Record<string, unknown[]>;
    };
    assertBuiltins: (resourcesDir: string) => { ok: boolean };
  };
  const api = require_(path.join(ROOT, "scripts/build-pipeline.cjs")) as Api;
  const stripComments = (text: string) =>
    text
      .split("\n")
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");
  const workflowFiles = fs
    .readdirSync(path.join(ROOT, ".github/workflows"))
    .filter((name) => name.endsWith(".yml"));

  it("is reached only through one chain: workflows, the composite action, the CMD wrapper, the pipeline", () => {
    // Every workflow that builds Windows uses the composite action, and no workflow names the pipeline or the packager.
    const builders = workflowFiles.filter((name) =>
      stripComments(read(`.github/workflows/${name}`)).includes(BUILD_ACTION),
    );
    expect(builders.sort()).toEqual(["pr-validation.yml", "release.yml", "test-build.yml"]);
    for (const name of workflowFiles) {
      expect(stripComments(read(`.github/workflows/${name}`)), name).not.toMatch(
        /build-pipeline\.cjs|build-windows\.cmd|electron-pack\.cjs|electron-builder/,
      );
    }
    // The composite runs the CMD wrapper (and nothing below it); the wrapper runs the pipeline.
    const action = stripComments(read(".github/actions/friday-build/action.yml"));
    expect(action).toContain("call scripts\\build-windows.cmd");
    expect(action).not.toMatch(/build-pipeline\.cjs|electron-pack\.cjs|electron-builder/);
    expect(stripComments(read("scripts/build-windows.cmd"))).toContain("build-pipeline.cjs");
    // The pipeline is the only one that runs the packager.
    expect(pipeline.PHASE_COMMANDS["package"]).toContain("scripts/electron-pack.cjs");
  });

  it("is never bypassed: no composite action, workflow or CMD wrapper calls electron-builder or the pack wrapper", () => {
    const actionFiles = fs
      .readdirSync(path.join(ROOT, ".github/actions"))
      .map((dir) => `.github/actions/${dir}/action.yml`);
    const texts = [
      ...workflowFiles.map((name) => [name, read(`.github/workflows/${name}`)] as const),
      ...actionFiles.map((rel) => [rel, read(rel)] as const),
      ["build-windows.cmd", read("scripts/build-windows.cmd")] as const,
    ];
    for (const [name, text] of texts) {
      const live = text
        .split("\n")
        .filter((line) => !/^\s*(#|REM\b)/i.test(line))
        .join("\n");
      expect(live, name).not.toMatch(/electron-builder|electron-pack\.cjs/);
    }
  });

  it("gives every build invocation the package phase, where builtins.json is written", () => {
    // The action runs the wrapper with --from stage-toolchain (and its `through` input); the wrapper
    // adds `--channel production --caller cmd`. Every call the PR jobs, FRIDAY Release and FRIDAY Test Build make,
    // and the CMD build, must pack.
    const invocations: string[] = [];
    const line = (inputs: Record<string, string>) =>
      `--channel ${inputs["channel"] ?? "production"} --caller ${inputs["caller"]} --from stage-toolchain` +
      (inputs["through"] ? ` --through ${inputs["through"]}` : "") +
      // Test Build passes its chosen targets through a step output (nsis, portable, dir or a pair); parseArgs validates them.
      (inputs["targets"]
        ? ` --targets ${inputs["targets"].includes("${{") ? "nsis,portable" : inputs["targets"]}`
        : "");
    for (const { inputs } of prBuildSteps()) invocations.push(line(inputs));
    const yaml = require_("js-yaml") as { load: (text: string) => any };
    for (const [file, job] of [
      ["release.yml", "publish"],
      ["test-build.yml", "test-build"],
    ] as const) {
      const steps = (yaml.load(read(`.github/workflows/${file}`)).jobs[job].steps as any[]).filter(
        (step) => step.uses === BUILD_ACTION,
      );
      expect(steps, `${file} ${job}: one friday-build step`).toHaveLength(1);
      const inputs = steps[0].with as Record<string, string>;
      // The signing inputs are not build flags: they only reach the action's build step.
      expect(Object.keys(inputs), file).toEqual(expect.arrayContaining(["gate", "caller"]));
      invocations.push(line(inputs));
    }
    invocations.push("--channel production --caller cmd");
    expect(invocations.length).toBeGreaterThanOrEqual(5);
    for (const entry of invocations) {
      const options = api.parseArgs(["node", "build-pipeline.cjs", ...entry.split(/\s+/)]);
      expect(api.selectedPhases(options), entry).toContain("package");
    }
    // The action's own build call really has that shape.
    const action = stripComments(read(".github/actions/friday-build/action.yml"));
    expect(action).toContain("--from stage-toolchain");
    const commands = api.PHASE_COMMANDS["package"] ?? [];
    expect(commands.indexOf("scripts/builtins-manifest.cjs")).toBeGreaterThanOrEqual(0);
    expect(commands.indexOf("scripts/builtins-manifest.cjs")).toBeLessThan(
      commands.indexOf("scripts/electron-pack.cjs"),
    );
    expect(api.PHASE_COMMANDS["verify-artifacts"]).toContain("scripts/builtins-manifest.cjs");
    const source = read("scripts/build-pipeline.cjs");
    const packBranch = source.slice(
      source.indexOf('if (phase === "package")'),
      source.indexOf('if (phase === "packaged-requires")'),
    );
    expect(packBranch).toContain("writeBuiltins(");
    expect(packBranch.indexOf("writeBuiltins(")).toBeLessThan(
      packBranch.indexOf('runNode("scripts/electron-pack.cjs"'),
    );
    const verifyBranch = source.slice(
      source.indexOf('if (phase === "verify-artifacts")'),
      source.indexOf('if (phase === "verify-boot")'),
    );
    expect(verifyBranch).toContain("assertBuiltins(");
  });

  it("publishes exactly the assets the release manifest writes, plus the changelog", () => {
    const release = read(".github/workflows/release.yml");
    const loop = /for asset in \\\n([\s\S]*?); do/.exec(release)?.[1] ?? "";
    const listed = [...loop.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? "");
    expect(listed.length).toBeGreaterThan(4);
    expect(listed).toContain("CHANGELOG.md");
    const uploaded = listed
      .filter((entry) => entry !== "CHANGELOG.md")
      .map((entry) =>
        path.posix.basename(entry.replace("${{ steps.plan.outputs.version }}", "9.9.9.9")),
      )
      .sort();
    const dir = fs.mkdtempSync(path.join(require_("node:os").tmpdir(), "friday-parity-"));
    try {
      for (const name of [
        "FRIDAY-Setup-9.9.9.9.exe",
        "FRIDAY-Portable-9.9.9.9.exe",
        "FRIDAY-Setup-9.9.9.9.exe.blockmap",
        "latest.yml",
      ])
        fs.writeFileSync(path.join(dir, name), name);
      const res = path.join(dir, "win-unpacked", "resources");
      fs.mkdirSync(res, { recursive: true });
      fs.writeFileSync(path.join(res, "builtins.json"), '{"builtins":[]}');
      const manifest = (
        require_(path.join(ROOT, "scripts/release-manifest.cjs")) as {
          build: (input: Record<string, unknown>) => { assets: { name: string }[] };
        }
      ).build({
        version: "9.9.9.9",
        releaseDir: dir,
        outDir: dir,
        syncLatest: false,
        resourcesDir: res,
        caller: "release",
        commit: null,
        env: {},
      });
      const written = [
        ...manifest.assets.map((asset) => asset.name),
        ...["SHA256SUMS.txt", "friday-update.json", "friday-bundle.json"].filter((name) =>
          fs.existsSync(path.join(dir, name)),
        ),
      ].sort();
      expect(written).toEqual(uploaded);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the packaging settings and drops only the owner's workflow runs from the pack", () => {
    type Builder = {
      nsis: { perMachine: boolean; deleteAppDataOnUninstall: boolean; guid?: string };
      win: { signExecutable: boolean };
      differentialPackage?: unknown;
      extraResources: { from: string; to?: string; filter?: string[] }[];
    };
    const yaml = require_("js-yaml") as { load: (text: string) => Builder };
    const config = yaml.load(read("electron-builder.yml"));
    expect(config.nsis.perMachine).toBe(false);
    expect(config.nsis.deleteAppDataOnUninstall).toBe(false);
    expect(config.win.signExecutable).toBe(false);
    expect(config.nsis.guid).toBeUndefined();
    expect(config.differentialPackage).toBeUndefined();
    const entry = config.extraResources.find((item) => item.from === "workflows");
    expect(entry?.to).toBe("workflows");
    // Every folder in which his files can lie is a positive list, written from the one table (npm run arrange).
    const { packList, PATHS } = require_(path.join(ROOT, "electron/friday-contract.cjs")) as {
      packList: (top: string) => string[];
      PATHS: { path: string; kind: string }[];
    };
    for (const from of [
      "modules",
      "skills",
      "tools",
      "agents",
      "plugins",
      "workflows",
      "config",
      "resources",
      "installer",
    ]) {
      const filter = config.extraResources.find((item) => item.from === from)?.filter ?? [];
      expect(filter, from).toEqual(packList(from));
      expect(filter, from).not.toContain("**/*");
      expect(filter.slice(-2), from).toEqual(["!**/__pycache__/**", "!**/*.pyc"]);
      for (const { path: at, kind } of PATHS.filter((row) => row.path.startsWith(`${from}/`)))
        if (kind === "settings" || kind === "data" || kind === "custom") {
          const glob = at.slice(from.length + 1) + (at.endsWith("/") ? "**" : "");
          expect(filter, at).not.toContain(glob);
        }
    }
  });

  it("writes builtins.json from the tree that is packed and fails the build when the pack differs", async () => {
    const yaml = require_("js-yaml") as { load: (text: string) => unknown };
    const { getFileMatchers } = require_("app-builder-lib/out/fileMatcher.js") as {
      getFileMatchers: (
        config: unknown,
        name: string,
        destination: string,
        options: Record<string, unknown>,
      ) => Array<{
        from: string;
        isEmpty: () => boolean;
        prependPattern: (pattern: string) => void;
        createFilter: () => (file: string, stat: { isDirectory: () => boolean }) => boolean;
      }>;
    };
    const { copyDir } = require_("builder-util/out/fs.js") as {
      copyDir: (
        src: string,
        destination: string,
        options?: { filter?: (file: string, stat: { isDirectory: () => boolean }) => boolean },
      ) => Promise<void>;
    };
    const os = require_("node:os") as typeof import("node:os");
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "friday-builtins-pack-"));
    try {
      const resources = path.join(work, "win-unpacked", "resources");
      const config = yaml.load(read("electron-builder.yml"));
      const matchers = getFileMatchers(config, "extraResources", resources, {
        macroExpander: (value: string) => value,
        customBuildOptions: {},
        globalOutDir: path.join(work, "out"),
        defaultSrc: ROOT,
      });
      for (const tree of ["agents", "skills", "tools", "modules", "plugins", "workflows"]) {
        const matcher = matchers.find((m) => m.from === path.join(ROOT, tree));
        expect(matcher, tree).toBeTruthy();
        if (!matcher) continue;
        if (matcher.isEmpty()) matcher.prependPattern("**/*");
        await copyDir(matcher.from, path.join(resources, tree), { filter: matcher.createFilter() });
      }
      for (const dropped of ["active", "history", "schedules"])
        expect(fs.existsSync(path.join(resources, "workflows", dropped)), dropped).toBe(false);
      // The list of a tree is source; the app needs only the items.
      expect(fs.existsSync(path.join(resources, "workflows", "index.ts"))).toBe(false);
      expect(fs.readdirSync(path.join(resources, "workflows", "core")).length).toBeGreaterThan(5);

      const manifest = api.writeBuiltins({
        root: ROOT,
        outFile: path.join(resources, "builtins.json"),
        version: "9.9.9.9",
      });
      expect(manifest.release).toBe("9.9.9.9");
      expect(Object.values(manifest.trees).flat().length).toBeGreaterThan(50);
      expect(api.assertBuiltins(resources).ok).toBe(true);

      const first = manifest.trees["skills"]?.[0] as { path: string } | undefined;
      expect(first).toBeTruthy();
      fs.writeFileSync(path.join(resources, first?.path ?? "", "added-after-build.txt"), "x");
      expect(() => api.assertBuiltins(resources)).toThrow(/content differs/);
      fs.rmSync(path.join(resources, "builtins.json"));
      expect(() => api.assertBuiltins(resources)).toThrow(/builtins\.json/);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  });

  it("raises the installer ceiling by the wheelhouse budget and keeps it under 2 GiB", () => {
    const manifest = JSON.parse(read("config/toolchain-manifest.json")) as {
      budgetBytes: number;
      wheelhouse: { budgetBytes: number };
    };
    const bounds = api.installerBounds(manifest);
    expect(bounds.ceiling).toBe(
      manifest.budgetBytes + manifest.wheelhouse.budgetBytes + 800 * 1024 * 1024,
    );
    expect(bounds.ceiling).toBe(1288860800);
    expect(bounds.ceiling).toBeLessThan(2147483648);
  });

  it("requires the staged wheelhouse in the packed app unless FRIDAY_WHEELHOUSE=0", () => {
    const os = require_("node:os") as typeof import("node:os");
    const stageApi = require_(path.join(ROOT, "scripts/stage-toolchain.cjs")) as {
      stagePlan: (manifest: unknown) => { packs: { id: string; dest: string; bytes: number }[] };
    };
    const wheelhouse = require_(path.join(ROOT, "scripts/wheelhouse.cjs")) as {
      writeStoredZip: (file: string, entries: { name: string; body: Buffer }[]) => void;
    };
    const manifest = JSON.parse(read("config/toolchain-manifest.json"));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-wheel-layout-"));
    try {
      const release = path.join(root, "release");
      fs.mkdirSync(release, { recursive: true });
      for (const pack of stageApi.stagePlan(manifest).packs as {
        id: string;
        dest: string;
        bytes: number;
      }[]) {
        const dir = path.join(release, "win-unpacked", "resources", pack.dest, pack.id);
        fs.mkdirSync(dir, { recursive: true });
        // A sparse file of the pinned size: the layout check compares every pack.bin with the manifest.
        const file = path.join(dir, "pack.bin");
        fs.writeFileSync(file, "");
        fs.truncateSync(file, pack.bytes);
      }
      const floor = api.installerBounds(manifest).floor;
      const big = Buffer.alloc(floor, 2);
      fs.writeFileSync(path.join(release, "FRIDAY-Setup-1.0.1.2.exe"), big);
      fs.writeFileSync(path.join(release, "FRIDAY-Portable-1.0.1.2.exe"), big);
      const input = { releaseDir: release, manifest, targets: ["nsis", "portable"] };
      expect(() => api.assertPackagedLayout({ ...input, env: {} })).toThrow(/wheelhouse/i);
      expect(api.assertPackagedLayout({ ...input, env: { FRIDAY_WHEELHOUSE: "0" } }).ok).toBe(true);

      const pack = path.join(release, "win-unpacked", "resources", "toolchain", "wheelhouse");
      fs.mkdirSync(pack, { recursive: true });
      const wheel = Buffer.from("not a real wheel");
      wheelhouse.writeStoredZip(path.join(pack, "pack.bin"), [
        { name: "demo-1.0-py3-none-any.whl", body: wheel },
      ]);
      expect(api.assertPackagedLayout({ ...input, env: {} }).ok).toBe(true);
      const sha = require_("node:crypto").createHash("sha256").update(wheel).digest("hex");
      const good = { filename: "demo-1.0-py3-none-any.whl", sha256: sha, bytes: wheel.length };
      expect(api.assertPackagedLayout({ ...input, env: {}, wheels: [good] }).ok).toBe(true);
      expect(() =>
        api.assertPackagedLayout({
          ...input,
          env: {},
          wheels: [{ ...good, sha256: "0".repeat(64) }],
        }),
      ).toThrow(/SHA-256/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("a used FRIDAY folder never leaks into the package", () => {
  type Matcher = {
    from: string;
    isEmpty: () => boolean;
    prependPattern: (pattern: string) => void;
    createFilter: () => (file: string, stat: { isDirectory: () => boolean }) => boolean;
  };
  type Entry = { from: string; to?: string; filter?: string[] };
  const yaml = require_("js-yaml") as { load: (text: string) => { extraResources: Entry[] } };
  const { getFileMatchers } = require_("app-builder-lib/out/fileMatcher.js") as {
    getFileMatchers: (
      config: unknown,
      name: string,
      destination: string,
      options: Record<string, unknown>,
    ) => Matcher[];
  };
  const { copyDir } = require_("builder-util/out/fs.js") as {
    copyDir: (
      src: string,
      destination: string,
      options?: { filter?: (file: string, stat: { isDirectory: () => boolean }) => boolean },
    ) => Promise<void>;
  };
  const os = require_("node:os") as typeof import("node:os");
  const entries = yaml.load(read("electron-builder.yml")).extraResources;
  const filterOf = (from: string) => entries.find((item) => item.from === from)?.filter ?? [];

  /** Packs `files` (relative paths, each written with a byte) from a throwaway folder through one real extraResources entry. */
  async function pack(from: string, files: string[]) {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "friday-pack-filter-"));
    try {
      const source = path.join(work, "src");
      for (const file of files) {
        fs.mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
        fs.writeFileSync(path.join(source, file), "x");
      }
      const resources = path.join(work, "resources");
      const config = { extraResources: [{ from: source, to: from, filter: filterOf(from) }] };
      const [matcher] = getFileMatchers(config, "extraResources", resources, {
        macroExpander: (value: string) => value,
        customBuildOptions: {},
        globalOutDir: path.join(work, "out"),
        defaultSrc: work,
      });
      if (!matcher) throw new Error(`no matcher for ${from}`);
      if (matcher.isEmpty()) matcher.prependPattern("**/*");
      await copyDir(matcher.from, path.join(resources, from), { filter: matcher.createFilter() });
      const out: string[] = [];
      const walk = (dir: string, rel: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const next = rel ? `${rel}/${entry.name}` : entry.name;
          if (entry.isDirectory()) walk(path.join(dir, entry.name), next);
          else out.push(next);
        }
      };
      if (fs.existsSync(path.join(resources, from))) walk(path.join(resources, from), "");
      return out.sort();
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  it("packs the installer folder's build helpers and nothing place-build.cjs wrote beside them", async () => {
    const wanted = [
      "build/close-friday.ps1",
      "build/repair-runtime.ps1",
      "build/install-python.ps1",
      "build/remove-source-root-data.ps1",
      "build/uninstall-steps.ps1",
      "build/installer.nsh",
      "build/friday-version.nsh",
      "build/license.txt",
    ];
    const never = [
      "installers/1.2.5.8/FRIDAY-Setup-1.2.5.8.exe",
      "installers/1.2.5.8/FRIDAY-Portable-1.2.5.8.exe",
      "manifests/local-build.json",
      "packs/friday-core/pack.bin",
      "logs/build.log",
      "first-run/index.ts",
      "folder-selector/index.ts",
      "migration/index.ts",
      "registration/index.ts",
      "scanner/index.ts",
      "setup/index.ts",
      "uninstall/index.ts",
      "index.ts",
    ];
    expect(await pack("installer", [...wanted, ...never])).toEqual([...wanted].sort());
    // Everything a script or the installer script names under resources\installer is still packed.
    const nsis = read("installer/build/installer.nsh");
    for (const named of nsis.matchAll(/resources\\installer\\([A-Za-z0-9._-]+\\[A-Za-z0-9._-]+)/g))
      expect(wanted, named[1]).toContain((named[1] ?? "").replace(/\\/g, "/"));
  });

  it("packs what the real installer folder holds under build/ and keeps every helper the verifier names", async () => {
    const real: string[] = [];
    const walk = (dir: string, rel: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const next = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(path.join(dir, entry.name), next);
        else real.push(next);
      }
    };
    walk(path.join(ROOT, "installer"), "");
    const packed = await pack("installer", real);
    expect(packed.every((file) => file.startsWith("build/"))).toBe(true);
    expect(packed).toEqual(real.filter((file) => file.startsWith("build/")).sort());
    for (const helper of ["build/close-friday.ps1", "build/repair-runtime.ps1"])
      expect(packed, helper).toContain(helper);
  });

  it("packs no folder of the owner's, no starter-kit item, no plugin data and no seeded template, but every other item", async () => {
    const { OWNER_SEGMENTS } = require_(path.join(ROOT, "electron/friday-contract.cjs")) as {
      OWNER_SEGMENTS: Record<string, string[]>;
    };
    const items = (
      require_(path.join(ROOT, "scripts/builtins-manifest.cjs")) as {
        USER_STATE_ITEMS: Record<string, string[]>;
      }
    ).USER_STATE_ITEMS;
    for (const tree of ["agents", "modules", "plugins", "skills", "tools", "workflows"]) {
      const seeded = (items[tree] ?? []).map((item) => `${item}/manifest.json`);
      const shipped = {
        agents: ["core/kept-item/manifest.json", "system/kept-item/manifest.json"],
        modules: ["communication/kept-item/manifest.json", "repo-import/manifest.json"],
        plugins: ["core/kept-item/plugin.json"],
        skills: ["core/kept-item/SKILL.md", "system/kept-item/manifest.json"],
        tools: ["media/kept-item/tool.json", "math/kept-item/tool.json"],
        workflows: ["core/kept-item/workflow.json"],
      }[tree]!;
      expect(seeded.length, tree).toBeGreaterThan(0);
      // His folders, a loose manifest, and a folder nobody has listed.
      const his = [
        ...OWNER_SEGMENTS[tree]!.map((segment) => `${segment}/neighbour/manifest.json`),
        "manifests/his.json",
        "my-own/his-item/manifest.json",
      ];
      // Beside a seeded item that does not lie in a folder of the owner's, everything else ships.
      const beside = seeded
        .filter((file) => !OWNER_SEGMENTS[tree]!.includes(file.split("/")[0]!))
        .slice(0, 1)
        .filter((file) => file.split("/").length > 2)
        .map((file) => `${file.split("/")[0]}/neighbour/manifest.json`)
        // workflows/templates holds nothing of FRIDAY's any more.
        .filter((file) => file !== "templates/neighbour/manifest.json");
      expect(await pack(tree, [...shipped, ...seeded, ...his, ...beside]), tree).toEqual(
        [...shipped, ...beside].sort(),
      );
    }
  });

  it("packs no setting, key, import or picture of his from config and resources, whatever its name", async () => {
    const his = {
      config: [
        "provider-keys.json",
        "provider-keys.json.bak",
        "mcp-servers.json",
        "window-layouts.json",
        "a-name-nobody-listed.json",
        "kernel.yaml.new",
        "user/rules.json",
        "security/grants.json",
        "connector-imports/mail.json",
      ],
      resources: [
        "voices/me.wav",
        "assets/photo.png",
        "sounds/a.wav",
        "fonts/a.ttf",
        "icons/mine.ico",
        "a-file-of-his.txt",
      ],
    };
    const hers = {
      config: ["kernel.yaml", "friday-version.json", "voice/pronunciation-map.json"],
      resources: ["icons/friday.ico", "samples/notes.txt", "builtins.json", "wake/friday.onnx"],
    };
    for (const from of ["config", "resources"] as const) {
      const work = await pack(from, [...hers[from], ...his[from]]);
      if (from === "config") expect(work).toEqual([...hers[from]].sort());
      else for (const file of his[from]) expect(work, file).not.toContain(file);
    }
  });

  it("packs kernel without its test-runner cache, settings and type-check baseline", async () => {
    const kept = [
      "main.py",
      "requirements.txt",
      "requirements-capabilities.txt",
      "local_engines.json",
    ];
    const never = [
      ".pytest_cache/v/cache/lastfailed",
      "tests/test_x.py",
      "requirements-dev.txt",
      "pytest.ini",
      "pyright-baseline.txt",
      "__pycache__/main.cpython-313.pyc",
    ];
    expect(await pack("kernel", [...kept, ...never])).toEqual([...kept].sort());
  });

  it("packs only the scripts the installed app can run, never the test and gate tooling", async () => {
    const filter = filterOf("scripts");
    for (const dev of [
      "preflight.cjs",
      "validate-local.cjs",
      "test-fast.cjs",
      "check-provenance.cjs",
    ])
      expect(filter, dev).toContain(`!${dev}`);
    // The git hooks require tooling that is not packed, so the folder stays in the checkout.
    expect(filter).toContain("!git-hooks/**");
    const kept = [
      "setup-windows.ps1",
      "doctor.cjs",
      "verify-build.cjs",
      "stage-toolchain.cjs",
      "electron-module.cjs",
      "builtins-manifest.cjs",
    ];
    const packed = await pack("scripts", [
      ...kept,
      "preflight.cjs",
      "cloud-agent-install.sh",
      "git-hooks/pre-push.cjs",
    ]);
    expect(packed).toEqual([...kept].sort());
  });

  it("ships the learning-loop self-test with its helper and its fixed suite, never the owner tooling", async () => {
    const scripts = await pack("scripts", ["brain-selftest.cjs", "core-bench.cjs", "brain-ab.cjs"]);
    expect(scripts).toEqual(["brain-selftest.cjs", "core-bench.cjs"]);
    // Both suite folders land at resources/testing/evals, the place scripts/ resolves them from (ROOT is its parent).
    const suite = fs.readdirSync(path.join(ROOT, "testing", "evals", "brain-selftest"));
    const ab = fs.readdirSync(path.join(ROOT, "testing", "evals", "core-ab"));
    const real = [
      ...suite.map((name) => `brain-selftest/${name}`),
      ...ab.map((name) => `core-ab/${name}`),
    ];
    expect(
      await pack("testing/evals", [...real, "brain-selftest/model.gguf", "adapter.gguf"]),
    ).toEqual([...real].sort());
    const shipped = ["suite.json", "canaries.json", "privacy.json"].map(
      (name) => `brain-selftest/${name}`,
    );
    for (const file of [...shipped, "core-ab/prompts.json", "core-ab/tools.json"])
      expect(real, file).toContain(file);
  });

  it("never packs a script that names a script the same filter leaves out", async () => {
    const real: string[] = [];
    const walk = (dir: string, rel: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const next = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(path.join(dir, entry.name), next);
        else real.push(next);
      }
    };
    walk(path.join(ROOT, "scripts"), "");
    const packed = new Set(await pack("scripts", real));
    const left = new Set(real.filter((file) => !packed.has(file)));
    expect(left.size).toBeGreaterThan(0);
    const broken: string[] = [];
    for (const file of packed) {
      if (!/\.(cjs|js)$/.test(file)) continue;
      const source = read(`scripts/${file}`);
      const base = path.posix.dirname(file);
      const named = new Set<string>();
      for (const m of source.matchAll(/require\(\s*["'`]\.\/([A-Za-z0-9._/-]+)["'`]\s*\)/g))
        named.add(path.posix.normalize(`${base}/${m[1]}`));
      for (const m of source.matchAll(
        /path\.join\([^)]*?["']scripts["']\s*,\s*["']([A-Za-z0-9._-]+\.(?:cjs|js|ps1|py|sh))["']/g,
      ))
        named.add(m[1] as string);
      for (const m of source.matchAll(
        /(?:__dirname|SCRIPTS_DIR)\s*,\s*["']([A-Za-z0-9._-]+\.(?:cjs|js|ps1|py|sh))["']/g,
      ))
        named.add(path.posix.normalize(`${base}/${m[1]}`));
      for (const name of named) {
        const candidates = [name, `${name}.cjs`, `${name}.js`];
        if (candidates.some((candidate) => left.has(candidate))) broken.push(`${file} -> ${name}`);
      }
    }
    // Known and build-time only: wheelhouse.cjs runs from a checkout (stage-toolchain, build-pipeline), never from
    // the installed app, and foundation-readiness pins pin-freshness.cjs as left out. A new pair fails here.
    expect(broken.filter((pair) => pair !== "wheelhouse.cjs -> pin-freshness.cjs")).toEqual([]);
  });
});

describe("the generator and the runtime share one ignore list", () => {
  it("takes its ignore rule from electron/builtins-sync.cjs instead of keeping a second list", () => {
    const generator = read("scripts/builtins-manifest.cjs");
    expect(generator).toContain('require("../electron/builtins-sync.cjs")');
    expect(generator).toContain("builtinsSync.isIgnored(entry.name)");
    const runtime = read("electron/builtins-sync.cjs");
    expect(runtime).toContain("if (isIgnored(entry.name)) continue;");
    const sync = require_(path.join(ROOT, "electron/builtins-sync.cjs")) as {
      IGNORED_NAMES: string[];
      isIgnored: (name: string) => boolean;
    };
    for (const name of [
      "__pycache__",
      "node_modules",
      ".git",
      "Thumbs.db",
      "desktop.ini",
      ".DS_Store",
      "x.pyc",
    ])
      expect(sync.isIgnored(name), name).toBe(true);
    expect(sync.isIgnored("main.py")).toBe(false);
    expect(sync.IGNORED_NAMES.every((name) => name === name.toLowerCase())).toBe(true);
  });
});

describe("the build record is one of the published files", () => {
  it("is written beside the update manifest, named by it, and picked up by the publish script", () => {
    const dir = fs.mkdtempSync(path.join(require_("node:os").tmpdir(), "friday-parity-bundle-"));
    const res = fs.mkdtempSync(path.join(require_("node:os").tmpdir(), "friday-parity-res-"));
    try {
      for (const name of ["FRIDAY-Setup-9.9.9.9.exe", "FRIDAY-Portable-9.9.9.9.exe", "latest.yml"])
        fs.writeFileSync(path.join(dir, name), name);
      fs.writeFileSync(path.join(res, "builtins.json"), "{}");
      const manifest = (
        require_(path.join(ROOT, "scripts/release-manifest.cjs")) as {
          build: (input: Record<string, unknown>) => { bundle?: { name: string } };
        }
      ).build({
        version: "9.9.9.9",
        releaseDir: dir,
        outDir: dir,
        syncLatest: false,
        resourcesDir: res,
        caller: "release",
        commit: null,
        env: {},
      });
      const written = fs.readdirSync(dir).sort();
      expect(written).toEqual(
        expect.arrayContaining(["SHA256SUMS.txt", "friday-bundle.json", "friday-update.json"]),
      );
      expect(manifest.bundle?.name).toBe("friday-bundle.json");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(res, { recursive: true, force: true });
    }
    const publish = read("scripts/ci-publish-release.sh");
    expect(publish).toContain("friday-bundle.json");
    expect(publish).toContain("2147483648");
  });
});
