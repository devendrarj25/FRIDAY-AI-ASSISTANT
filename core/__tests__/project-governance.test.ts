/**
 * FRIDAY - project governance contract.
 *
 * The GitHub/project-management layer is part of the product: versioning,
 * release runbook, architecture map, security policy, dependency policy and
 * issue structure must exist, stay ASCII/parsable, stay in sync with the real
 * shipping version, and must never grant themselves build/release powers.
 *
 * These tests protect only those contracts. They do not duplicate the CI
 * contract in ci-workflows.test.ts or the docs contract in
 * documentation-contract.test.ts.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { load as parseYaml } from "js-yaml";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const exists = (rel: string) => fs.existsSync(path.join(ROOT, rel));
const engine = require("../../scripts/release-engine.cjs") as {
  readCanonicalIdentity: (opts?: { root?: string }) => { releaseVersion: string };
};
const version = engine.readCanonicalIdentity({ root: ROOT }).releaseVersion;

const GOVERNANCE_DOCS = ["VERSIONING.md", "RELEASE.md", "ARCHITECTURE.md", "SECURITY.md"];

describe("governance documents", () => {
  it("ships the required project documents with real content", () => {
    for (const file of [...GOVERNANCE_DOCS, "CHANGELOG.md"]) {
      expect(exists(file), `${file} is missing`).toBe(true);
      expect(read(file).trim().length, file).toBeGreaterThan(500);
    }
  });

  it("names the current shipping version, never a stale one", () => {
    for (const file of GOVERNANCE_DOCS) {
      const body = read(file);
      expect(body, `${file} does not name v${version}`).toContain(version);
      const stale = [
        ...body.matchAll(/FRIDAY-(?:Test-)?(?:Setup|Portable)-(\d+\.\d+\.\d+(?:\.\d+)?)/g),
      ]
        .map((m) => m[1])
        .filter((v) => v !== version);
      expect(stale, `${file} references stale artifact versions`).toEqual([]);
    }
  });

  it("states the version policy: rebuild keeps the version, update increments it", () => {
    const policy = read("VERSIONING.md");
    expect(policy).toMatch(/rebuild/i);
    expect(policy).toMatch(/same version/i);
    expect(policy).toMatch(/update/i);
    expect(policy).toMatch(/auto/i);
    // Channels stay separated in writing as well as in the workflows.
    expect(policy).toContain("dev.friday.desk.test");
    expect(policy).toMatch(/prerelease/i);
    // Version handoff must be documented as "never stale".
    expect(policy).toMatch(/handoff/i);
  });

  it("documents all three build paths in the release runbook", () => {
    const runbook = read("RELEASE.md");
    for (const token of [
      "npm run build:win",
      "test-build.yml",
      "prepare",
      "publish",
      "release-engine.cjs handoff",
      "friday-update.json",
      "SHA256",
    ]) {
      expect(runbook, token).toContain(token);
    }
  });

  it("keeps the security policy honest about secrets and permissions", () => {
    const security = read("SECURITY.md");
    for (const token of [
      "GitHub Secrets",
      "WINDOWS_SIGNING_CERTIFICATE_BASE64",
      "least privilege",
      "Auto-merge is disabled",
      "SHA256",
    ]) {
      expect(security.toLowerCase(), token).toContain(token.toLowerCase());
    }
    // A policy document must never contain a credential.
    expect(security).not.toMatch(/gh[pousr]_[A-Za-z0-9]{20,}/);
  });

  it("links the new documents from the README", () => {
    const readme = read("README.md");
    for (const file of GOVERNANCE_DOCS) expect(readme, file).toContain(`(${file})`);
  });
});

describe("dependency policy", () => {
  const file = ".github/dependabot.yml";
  const doc = parseYaml(read(file)) as any;

  it("is a valid Dependabot v2 configuration covering npm and actions", () => {
    expect(doc.version).toBe(2);
    const ecosystems = doc.updates.map((u: any) => u["package-ecosystem"]);
    expect(ecosystems).toContain("npm");
    expect(ecosystems).toContain("github-actions");
  });

  it("checks npm and pip weekly and Actions daily, and holds a version update back a week (the workflow audit's floor)", () => {
    const interval = (name: string) =>
      doc.updates.find((u: any) => u["package-ecosystem"] === name)?.schedule?.interval;
    // Every Dependabot pull request starts the full PR Validation with its Windows jobs: one batch a week for the
    // package ecosystems; github-actions has nothing to bump today and stays daily.
    expect(interval("npm")).toBe("weekly");
    expect(interval("pip")).toBe("weekly");
    expect(interval("github-actions")).toBe("daily");
    for (const update of doc.updates) {
      expect(update.cooldown?.["default-days"], update["package-ecosystem"]).toBe(7);
    }
    // The grouped (version-update) pull requests are the ones the schedule and the cooldown apply to.
    for (const update of doc.updates) {
      for (const group of Object.values<any>(update.groups)) {
        expect(group["applies-to"]).toBe("version-updates");
      }
    }
    // The reasons are written next to them: the Windows CI cost, security updates at once, and zizmor's floor.
    const src = read(file);
    expect(src).toContain("dependabot-cooldown");
    expect(src).toContain("Windows build per ecosystem per day");
    expect(src).toContain("SECURITY updates do not follow");
  });

  it("follows the actions of .github/actions too: one explicit directory per composite action folder", () => {
    const actions = doc.updates.find((u: any) => u["package-ecosystem"] === "github-actions");
    expect(actions.directory).toBeUndefined();
    const onDisk = fs
      .readdirSync(path.join(ROOT, ".github", "actions"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `/.github/actions/${entry.name}`)
      .sort();
    expect([...actions.directories].sort()).toEqual(["/", ...onDisk].sort());
    // Not a glob: its support for this ecosystem is unconfirmed.
    for (const directory of actions.directories) expect(directory).not.toContain("*");
    expect(actions.cooldown["default-days"]).toBe(7);
    expect(actions.schedule.interval).toBe("daily");
  });

  it("lets av follow the newest release: no cap and no ignore, and no upper bound in the requirements", () => {
    // PyAV 19 removed the av.open keyword faster-whisper 1.2.1 still passes; kernel/audio_decode.py decodes files
    // without it, so av has no cap in config/version-caps.json and Dependabot proposes it like any other package.
    const pip = doc.updates.find((u: any) => u["package-ecosystem"] === "pip");
    expect((pip.ignore ?? []).map((i: any) => i["dependency-name"])).not.toContain("av");
    const caps = JSON.parse(read("config/version-caps.json")).caps as { id: string }[];
    expect(caps.map((c) => c.id).filter((id) => /^av-/.test(id))).toEqual([]);
    const requirements = read("kernel/requirements.txt");
    expect(requirements).toMatch(/^av>=\d+\.\d+(\.\d+)?$/m);
    expect(requirements).not.toMatch(/^av[^\n]*<\s*\d/m);
    expect(fs.existsSync(path.join(ROOT, "kernel", "audio_decode.py"))).toBe(true);
  });

  it("never auto-merges, proposes majors in their own pull request, and ignores only the proven caps", () => {
    const src = read(file);
    expect(src).not.toMatch(/auto-?merge/i);
    for (const update of doc.updates) {
      // One pull request for minor and patch, one for majors, so a major that needs code cannot hold the rest back.
      expect(update["open-pull-requests-limit"]).toBe(2);
      const groups = Object.values<any>(update.groups ?? {});
      expect(groups).toHaveLength(2);
      for (const group of groups) {
        expect(group.patterns).toEqual(["*"]);
        expect(group["applies-to"]).toBe("version-updates");
      }
      expect(groups.map((g) => [...g["update-types"]].sort())).toEqual([
        ["minor", "patch"],
        ["major"],
      ]);
      // No blanket ignore: a version is held back only by a cap of config/version-caps.json.
      expect((update.ignore ?? []).map((i: any) => i["dependency-name"])).not.toContain("*");
    }
    // Every ignore entry names the cap that holds it, and that cap is still in config/version-caps.json: when a cap
    // lifts and its entry there goes, this fails until the ignore goes too.
    const caps = JSON.parse(read("config/version-caps.json")).caps as Array<{
      id: string;
      dependabot?: Array<{ ecosystem: string; package: string; updateTypes: string[] }>;
    }>;
    const capIds = caps.map((c) => c.id);
    const capsNamed = [...src.matchAll(/# cap ([a-z0-9-]+) \(config\/version-caps\.json\)/g)].map(
      (m) => m[1],
    );
    expect(capsNamed.length).toBe(
      doc.updates.reduce((n: number, u: any) => n + (u.ignore ?? []).length, 0),
    );
    for (const id of capsNamed) expect(capIds, id).toContain(id);
    // The ignore list IS the `dependabot` lists of the caps: exactly those packages, per ecosystem, with the same
    // update types, and the comment above each entry names its cap.
    for (const [ecosystem, name] of [
      ["npm", "npm"],
      ["pip", "pip"],
    ] as const) {
      const update = doc.updates.find((u: any) => u["package-ecosystem"] === name);
      const wanted = caps.flatMap((cap) =>
        (cap.dependabot ?? [])
          .filter((entry) => entry.ecosystem === ecosystem)
          .map((entry) => ({ cap: cap.id, ...entry })),
      );
      const have = (update.ignore ?? []).map((i: any) => ({
        package: i["dependency-name"],
        updateTypes: i["update-types"],
      }));
      expect(have, `${name} ignore entries vs the caps`).toEqual(
        wanted.map((w) => ({ package: w.package, updateTypes: w.updateTypes })),
      );
      for (const w of wanted) expect(capsNamed, `${w.cap} is named in the YAML`).toContain(w.cap);
    }
    for (const cap of caps)
      for (const entry of cap.dependabot ?? [])
        expect(["npm", "pip"], cap.id).toContain(entry.ecosystem);
    // Every cap is classified: it either holds back a package Dependabot would propose (listed under `dependabot`),
    // or it is one of these, each with the reason Dependabot never proposes the held version.
    const notProposed: Record<string, string> = {
      "cuda-12-family":
        "a wheel feed and a constant of electron/engine-install.cjs, not a manifest",
      "python-3-15": "an interpreter series, not a package",
      "aec-audio-processing-python-3-14": "an environment marker; no newer release exists",
      "nitro-prerelease-only": "package.json already follows the newest prerelease",
      "torchvision-cu126-0-29-1":
        "a uv lock under config/training-envs, outside the Dependabot folders",
      "xformers-below-0-0-36":
        "a uv lock under config/training-envs, outside the Dependabot folders",
      "training-python-friday-train-memory": "a uv lock under config/training-envs",
      "training-python-friday-train-brain": "a uv lock under config/training-envs",
      "training-python-friday-train-voice": "a uv lock under config/training-envs",
      "moonshine-english-model-set":
        "a model folder pinned in electron/voice-weights.cjs; the package floor stays open",
      "electron-builder-latest-tag-lag":
        "Dependabot reads the npm latest tag, below the committed floor",
      "electron-below-46":
        "46 is published only as alpha and beta builds (the npm latest tag is the stable 45.x), which Dependabot does not propose",
      // The pins of this repository itself (hash-locked files and config floors): no package manifest holds them.
      "gguf-converter-llama-tag":
        "a hash-pinned llama.cpp tag in config/training-envs.json, not a dependency manifest",
      "training-lock-friday-train-brain": "a uv lock under config/training-envs",
      "training-lock-friday-train-voice": "a uv lock under config/training-envs",
      "training-lock-friday-train-memory": "a uv lock under config/training-envs",
      "training-lock-friday-train-lite": "a uv lock under config/training-envs",
      "brain-torch-cu126": "a uv lock under config/training-envs from the PyTorch index",
      "wheelhouse-lock-age": "config/wheelhouse.lock.json is a generated cache",
      "python-fallback-3-14": "an interpreter series in config/toolchain-versions.json",
      "node-lts-line": "the Node line of config/toolchain-versions.json, not a package",
      "node-lts-floors": "the Node and npm floors of config/toolchain-versions.json",
      // Series held by a winget package id or a vendor URL: no package manifest of this repository holds them.
      "winget-postgresql-18": "a winget package id in electron/toolchain.cjs",
      "winget-ruby-4-0": "a winget package id in electron/toolchain.cjs",
      "winget-php-8-6": "a winget package id in electron/toolchain.cjs",
      "winget-windows-sdk-28000": "a winget package id in electron/toolchain.cjs",
      "temurin-lts-25": "a winget id and vendor URLs of the Install Manager rows",
      "dotnet-lts-10": "a winget id and vendor URLs of the Install Manager rows",
      "mariadb-series-13-1": "a series in a tool-sources download address",
      "visual-studio-18": "a channel number in tool-sources download addresses",
    };
    for (const cap of caps) {
      const listed = (cap.dependabot ?? []).length > 0;
      expect(
        listed !== cap.id in notProposed,
        `${cap.id}: list the package under "dependabot" in config/version-caps.json, or give the reason it is never proposed here`,
      ).toBe(true);
    }
    for (const id of Object.keys(notProposed)) expect(capIds, `${id} is stale`).toContain(id);
    // The reason given above for Electron must be what the cap itself says: alpha and beta only, latest is the stable 45.x.
    const electronCap = caps.find((cap) => cap.id === "electron-below-46") as
      { reason?: string; lift?: { kind?: string; package?: string; major?: number } } | undefined;
    expect(electronCap?.reason).toMatch(/alpha and beta/);
    expect(electronCap?.reason).toMatch(/latest tag is the stable 45\./);
    expect(electronCap?.lift).toEqual({
      kind: "npm-latest-major-above",
      package: "electron",
      major: 45,
    });
    const doc2 = read("docs/FRIDAY_GITHUB_ACTIONS.md");
    expect(doc2).toContain("elkjs");
    expect(doc2).toContain("electron-builder-latest-tag-lag");
  });

  it("runs the type check on TypeScript 7, keeps the TypeScript 6 JavaScript API for ESLint, and keeps the calendar and chart libraries on their maintained majors", () => {
    const raw = read("package.json");
    expect(raw.match(/"typescript":/g)).toHaveLength(1);
    expect(raw.match(/"typescript-native":/g)).toHaveLength(1);
    expect(raw.match(/"prettier":/g)).toHaveLength(1);
    expect(raw.match(/"resedit":/g)).toHaveLength(1);
    // rcedit is deprecated on npm (every version); resedit replaced it and must not come back beside it.
    expect(raw).not.toContain('"rcedit"');
    expect(raw).not.toContain("vite-tsconfig-paths");
    // Dependabot cannot raise `minimatch` or `glob` past the majors that eslint, typescript-eslint and
    // electron-builder ask for, so its security update (GHSA-g3hv-75wg-m249, affected >=7.0.0 <11.0.1) failed on
    // every merge: its only path was to downgrade electron-builder. One override selects every minimatch request in
    // that range and sends it to the patched release. The selector is a range, not the exact specs the packages
    // ask for today, so it still applies after eslint or electron-builder change their own range; the older
    // copies inside electron-builder's Squirrel and template code (3.x, 5.x) are outside the range and stay.
    const overrides = (JSON.parse(raw) as { overrides: Record<string, unknown> }).overrides;
    // Overrides are open floors at the fixed release (never an exact pin): npm takes the newest one that fits.
    expect(overrides["minimatch@>=9.0.0 <11.0.1"]).toMatch(/^>=11\.0\.\d+$/);
    expect(overrides["minimatch@^10.0.0"]).toBeUndefined();
    expect(overrides["minimatch@^9.0.0"]).toBeUndefined();
    // glob: the selector covers every request below the patched 14.0.6; tar: node-tar 7 to the patched 8; rimraf 2 (Squirrel's temp, never built) to 6, the
    // only way its glob 7 copy leaves the lockfile.
    expect(overrides["glob@^13.0.0"]).toBeUndefined();
    expect(overrides["glob@>=13.0.0 <14.0.6"]).toMatch(/^>=14\.0\.\d+$/);
    expect(overrides["tar@>=7.0.0 <8.0.2"]).toMatch(/^>=8\.\d+\.\d+$/);
    expect(overrides["rimraf@<4"]).toMatch(/^>=6\.\d+\.\d+$/);
    // semver: app-builder-lib asks for ~7.7.3, below the ReDoS fix of GHSA-rfgr-cjwv-66j6 (fixed 7.8.6); the selector sends every 7.x below it there.
    expect(overrides["semver@>=7.0.0 <7.8.6"]).toMatch(/^>=7\.8\.\d+$/);
    expect(overrides["@electron/asar"]).toMatch(/^>=4\.3\.\d+$/);
    expect(overrides["global-agent"]).toMatch(/^>=4\.1\.\d+$/);
    const pkg = JSON.parse(raw) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    // TypeScript 7 is the native compiler and has no JavaScript compiler API yet; typescript-eslint peers
    // TypeScript below 6.1. Both live side by side: `typescript` is the official TypeScript 6 compat package
    // (the JavaScript API for ESLint and the plugins), `typescript-native` is TypeScript 7, and the type check
    // calls its binary by path because both packages ship a `tsc` bin.
    expect(pkg.devDependencies["typescript"]).toMatch(/^npm:@typescript\/typescript6@\^6\.0\./);
    expect(pkg.devDependencies["typescript-native"]).toMatch(/^npm:typescript@\^7\./);
    const scripts = (JSON.parse(raw) as { scripts: Record<string, string> }).scripts;
    expect(scripts["typecheck"]).toContain("node node_modules/typescript-native/bin/tsc --noEmit");
    expect(scripts["caps:check"]).toBe("node scripts/cap-watch.cjs");
    // The renderer's packages are bundled by Vite into dist-desktop, so they are build-time (dev) dependencies;
    // only what the main process requires at run time is a production dependency (see packaged-dependencies.test.ts).
    // A package no page uses is not declared at all.
    const declared = { ...pkg.devDependencies, ...pkg.dependencies };
    for (const unused of [
      "react-day-picker",
      "recharts",
      "vaul",
      "embla-carousel-react",
      "date-fns",
    ])
      expect(declared, unused).not.toHaveProperty(unused);
  });

  it("keeps no minimatch inside the range of the open advisory (the lockfile is what Dependabot and npm ci read)", () => {
    const lock = JSON.parse(read("package-lock.json")) as {
      packages: Record<string, { version?: string }>;
    };
    const versions = Object.entries(lock.packages)
      .filter(([name]) => name.endsWith("node_modules/minimatch"))
      .map(([name, entry]) => ({ name, version: String(entry.version) }));
    expect(versions.length).toBeGreaterThan(0);
    const affected = versions.filter(({ version }) => {
      const [major = 0, minor = 0] = version.split(".").map(Number);
      // GHSA-g3hv-75wg-m249: >=7.0.0 <11.0.1
      return (
        major >= 7 && (major < 11 || (major === 11 && minor === 0 && version.split(".")[2] === "0"))
      );
    });
    expect(affected).toEqual([]);
  });

  it("keeps no tar or glob inside the range of an open advisory (the lockfile is what Dependabot and npm ci read)", () => {
    const lock = JSON.parse(read("package-lock.json")) as {
      packages: Record<string, { version?: string }>;
    };
    const copies = (name: string) =>
      Object.entries(lock.packages)
        .filter(([key]) => key.endsWith(`node_modules/${name}`))
        .map(([, entry]) => String(entry.version).split(".").map(Number));
    const below = (v: number[], major: number, minor: number, patch: number) =>
      v[0]! < major || (v[0] === major && (v[1]! < minor || (v[1] === minor && v[2]! < patch)));
    // node-tar: every 7.x and the 8.0.0 and 8.0.1 releases carry an advisory (patched 8.0.2); glob: <=14.0.5 (patched 14.0.6)
    expect(copies("tar").filter((v) => below(v, 8, 0, 2))).toEqual([]);
    expect(copies("glob").filter((v) => below(v, 14, 0, 6))).toEqual([]);
  });

  it("caps how many dependency pull requests can be open at once", () => {
    for (const update of doc.updates) {
      expect(update["open-pull-requests-limit"]).toBeGreaterThan(0);
      expect(update["open-pull-requests-limit"]).toBeLessThanOrEqual(5);
    }
  });
});

describe("issue and label structure", () => {
  const DIR = path.join(ROOT, ".github/ISSUE_TEMPLATE");

  it("offers a form for every triage area the project actually uses", () => {
    const forms = fs.readdirSync(DIR).filter((f) => f !== "config.yml");
    expect(forms.sort()).toEqual([
      "bug_report.yml",
      "build_release.yml",
      "feature_request.yml",
      "security_report.yml",
    ]);
    for (const form of forms) {
      const doc = parseYaml(fs.readFileSync(path.join(DIR, form), "utf8")) as any;
      expect(doc.name, form).toBeTruthy();
      expect(Array.isArray(doc.body), form).toBe(true);
      expect(doc.labels, form).toBeTruthy();
    }
  });

  it("routes real vulnerabilities away from public issues", () => {
    const config = parseYaml(fs.readFileSync(path.join(DIR, "config.yml"), "utf8")) as any;
    expect(config.blank_issues_enabled).toBe(false);
    expect(JSON.stringify(config.contact_links)).toMatch(/security/i);
    expect(read(".github/ISSUE_TEMPLATE/security_report.yml")).toMatch(
      /Do not report an exploitable vulnerability here/i,
    );
  });

  it("declares every label the templates apply", () => {
    const labels = (parseYaml(read(".github/labels.yml")) as any[]).map((l) => l.name);
    for (const required of [
      "bug",
      "feature",
      "build",
      "installer",
      "update",
      "security",
      "performance",
      "documentation",
      "dependencies",
      "needs-triage",
    ]) {
      expect(labels, required).toContain(required);
    }
    for (const form of fs.readdirSync(DIR).filter((f) => f !== "config.yml")) {
      const doc = parseYaml(fs.readFileSync(path.join(DIR, form), "utf8")) as any;
      for (const label of doc.labels ?? []) expect(labels, `${form}: ${label}`).toContain(label);
    }
  });
});

describe("CI economics and safety", () => {
  it("installs Node from package.json in the one toolchain action", () => {
    // actions/setup-node and actions/cache are outside this repository, so
    // they cannot be the npm cache. The toolchain still has one implementation.
    const action = read(".github/actions/friday-node/action.yml");
    expect(action).toContain("engines.node");
    expect(action).toContain("nodejs.org/dist/");
    expect(action).not.toMatch(/uses:\s+actions\/setup-node/);
    expect(action).not.toMatch(/uses:\s+actions\/cache/);
  });

  it("does not retain build artifacts indefinitely", () => {
    const src = read(".github/workflows/test-build.yml");
    // The Actions artifact action is not allowed here, so a test build is not
    // stored as an Actions artifact. A published test build keeps only the
    // last 3 TEST prereleases. Any retention-days value still expires within
    // 30 days.
    expect(src).not.toContain("actions/upload-artifact");
    expect(src).toContain("Keep only the last 3 TEST prereleases");
    const days = [...src.matchAll(/retention-days:\s*(\d+)/g)].map((m) => Number(m[1]));
    for (const value of days) expect(value).toBeLessThanOrEqual(30);
  });

  it("keeps governance files free of executable release power", () => {
    for (const file of [".github/dependabot.yml", ".github/labels.yml"]) {
      const src = read(file);
      for (const forbidden of ["gh release", "git push", "git tag", "release-engine.cjs"]) {
        expect(src, `${file}: ${forbidden}`).not.toContain(forbidden);
      }
    }
  });

  // Markdown is rendered by GitHub and may use typography; the YAML files are
  // parsed by tooling on Windows runners and stay strictly ASCII.
  it("keeps every governance config file ASCII so Windows runners parse them byte-identically", () => {
    const files = [
      ".github/dependabot.yml",
      ".github/labels.yml",
      ...fs
        .readdirSync(path.join(ROOT, ".github/ISSUE_TEMPLATE"))
        .map((f) => `.github/ISSUE_TEMPLATE/${f}`),
    ];
    for (const file of files) {
      const offending = [...read(file)].filter((ch) => ch.charCodeAt(0) > 127);
      expect(offending, `${file} contains non-ASCII characters`).toEqual([]);
    }
  });
});

describe("npm 12 install scripts", () => {
  // npm 12 runs no install script of a dependency unless package.json `allowScripts` names it (true or false).
  // A new dependency with an install script would then be skipped silently on the owner's PC, so a bump that
  // brings one must be decided here in the same pull request (the 2026-11-20 setup logs ran npm 12.2.3).
  it("every locked package with an install script is decided in allowScripts, except the macOS-only optional one", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      allowScripts?: Record<string, boolean>;
    };
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8")) as {
      packages: Record<string, { hasInstallScript?: boolean; optional?: boolean }>;
    };
    const decided = new Set(Object.keys(manifest.allowScripts || {}));
    const undecided = Object.entries(lock.packages)
      .filter(([, info]) => info.hasInstallScript && !info.optional)
      .map(([key]) => key.replace(/^.*node_modules\//, ""))
      .filter((name) => !decided.has(name));
    expect(undecided).toEqual([]);
  });

  it("uses no git or remote dependency, which npm 12 refuses by default (--allow-git and --allow-remote are none)", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as Record<
      string,
      Record<string, string>
    >;
    const odd: string[] = [];
    for (const group of ["dependencies", "devDependencies", "optionalDependencies"]) {
      for (const [name, range] of Object.entries(manifest[group] || {})) {
        if (/^(git|github:|https?:|git\+)/i.test(range)) odd.push(`${group}.${name}`);
      }
    }
    expect(odd).toEqual([]);
  });
});
