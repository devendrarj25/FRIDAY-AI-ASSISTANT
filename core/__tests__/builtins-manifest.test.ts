/**
 * builtins.json is the build-time record of every capability the installer
 * ships. One generator (scripts/builtins-manifest.cjs) writes it, so a local
 * CMD build and every workflow produce the same bytes, and the runtime can
 * tell a shipped built-in from a copy the owner made.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { essentialPacks } from "../../src/lib/friday/capability-seed";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");

type Entry = { id: string; segment: string; path: string; version: string | null; sha256: string };
type Trees = Record<string, Entry[]> & {
  agents?: Entry[];
  skills?: Entry[];
  tools?: Entry[];
  workflows?: Entry[];
  models?: Entry[];
};
type Manifest = { schema: number; release: string; trees: Trees };
const builtins = require_(path.join(ROOT, "scripts", "builtins-manifest.cjs")) as {
  generate: (appRoot: string, opts?: { release?: string }) => Manifest;
  write: (appRoot: string, outFile: string, opts?: { release?: string }) => Manifest;
  verify: (appRoot: string, file: string) => { ok: boolean; problems: string[] };
  USER_STATE_ITEMS: Record<string, string[]>;
  RETIRED_SEED_ITEMS: Record<string, string[]>;
  isUserStateItem: (tree: string, relPath: string) => boolean;
};

const { isOwnerSegment } = require_("../../electron/friday-contract.cjs") as {
  isOwnerSegment: (tree: string, segment: string) => boolean;
};

let app = "";
const sha = (text: string) => crypto.createHash("sha256").update(text).digest("hex");

const put = (rel: string, body: string) => {
  const file = path.join(app, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
};
const folder = (rel: string, version = "1.0.0", extra: Record<string, string> = {}) => {
  put(`${rel}/manifest.json`, JSON.stringify({ name: rel, version }));
  for (const [name, body] of Object.entries(extra)) put(`${rel}/${name}`, body);
};
const ids = (m: Manifest) =>
  Object.values(m.trees)
    .flat()
    .map((e) => e.id)
    .sort();

beforeEach(() => {
  app = fs.mkdtempSync(path.join(os.tmpdir(), "friday-builtins-"));
});
afterEach(() => {
  fs.rmSync(app, { recursive: true, force: true });
});

describe("builtins.json generator", () => {
  it("writes the same bytes on two runs, whatever the folder order or timestamps", () => {
    folder("agents/core/alpha", "1.2.0", { "agent.md": "hello" });
    folder("skills/core/beta", "2.0.0");
    const first = path.join(app, "one.json");
    const second = path.join(app, "two.json");
    builtins.write(app, first, { release: "1.2.5.8" });
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(path.join(app, "agents", "core", "alpha", "agent.md"), later, later);
    builtins.write(app, second, { release: "1.2.5.8" });
    const a = fs.readFileSync(first);
    expect(a.equals(fs.readFileSync(second))).toBe(true);
    expect(a.toString("utf8")).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });

  it("lists exactly the capabilities in the tree, with schema, release and relative paths", () => {
    folder("agents/core/alpha", "1.2.0");
    folder("tools/system/gamma", "0.1.0");
    put("tools/manifests/flat.json", JSON.stringify({ id: "tools/manifests/flat", name: "Flat" }));
    const m = builtins.generate(app, { release: "1.2.5.8" });
    expect(m.schema).toBe(1);
    expect(m.release).toBe("1.2.5.8");
    expect(ids(m)).toEqual(["agents/core/alpha", "tools/manifests/flat", "tools/system/gamma"]);
    const alpha = m.trees.agents?.[0];
    expect(alpha).toMatchObject({
      id: "agents/core/alpha",
      segment: "core",
      path: "agents/core/alpha",
      version: "1.2.0",
    });
    expect(alpha?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(m)).not.toContain(app);
  });

  it("hashes the sorted relpath, NUL, file hash lines under the item folder", () => {
    folder("skills/core/beta", "2.0.0", { "b.txt": "bee", "a/inner.txt": "ay" });
    const manifestText = JSON.stringify({ name: "skills/core/beta", version: "2.0.0" });
    const lines = [
      ["a/inner.txt", sha("ay")],
      ["b.txt", sha("bee")],
      ["manifest.json", sha(manifestText)],
    ]
      .map(([rel, hash]) => `${rel}\0${hash}\n`)
      .join("");
    expect(builtins.generate(app, { release: "1" }).trees.skills?.[0]?.sha256).toBe(sha(lines));
  });

  it("changes the item hash when a file inside it changes and leaves the others alone", () => {
    folder("agents/core/alpha", "1.0.0", { "x.txt": "one" });
    folder("agents/core/omega", "1.0.0");
    const before = builtins.generate(app, { release: "1" }).trees.agents ?? [];
    put("agents/core/alpha/x.txt", "two");
    const after = builtins.generate(app, { release: "1" }).trees.agents ?? [];
    const pick = (list: Entry[], id: string) => list.find((e) => e.id === id)?.sha256;
    expect(pick(after, "agents/core/alpha")).not.toBe(pick(before, "agents/core/alpha"));
    expect(pick(after, "agents/core/omega")).toBe(pick(before, "agents/core/omega"));
  });

  it("hashes text the same with CRLF or LF line ends so CMD and CI agree", () => {
    folder("agents/core/alpha", "1.0.0", { "note.txt": "a\nb\n" });
    const lf = builtins.generate(app, { release: "1" }).trees.agents?.[0]?.sha256;
    put("agents/core/alpha/note.txt", "a\r\nb\r\n");
    expect(builtins.generate(app, { release: "1" }).trees.agents?.[0]?.sha256).toBe(lf);
  });

  it("ignores runtime caches and OS droppings, so a build that ran a module hashes the same", () => {
    folder("agents/core/alpha", "1.0.0", { "main.py": "print(1)\n" });
    const clean = builtins.generate(app, { release: "1" }).trees.agents?.[0]?.sha256;
    put("agents/core/alpha/__pycache__/main.cpython-312.pyc", "compiled");
    put("agents/core/alpha/stray.pyc", "compiled");
    put("agents/core/alpha/Thumbs.db", "x");
    put("agents/core/alpha/desktop.ini", "x");
    put("agents/core/alpha/.DS_Store", "x");
    put("agents/core/alpha/node_modules/pkg/index.js", "x");
    expect(builtins.generate(app, { release: "1" }).trees.agents?.[0]?.sha256).toBe(clean);
    put("agents/core/alpha/main.py", "print(2)\n");
    expect(builtins.generate(app, { release: "1" }).trees.agents?.[0]?.sha256).not.toBe(clean);
  });

  it("fails when two ids differ only by case", () => {
    put("tools/manifests/one.json", JSON.stringify({ id: "tools/manifests/dup", name: "A" }));
    put("tools/manifests/two.json", JSON.stringify({ id: "tools/manifests/DUP", name: "B" }));
    expect(() => builtins.generate(app, { release: "1" })).toThrow(/duplicate|case/i);
  });

  it("fails on an id that is not lowercase", () => {
    put("tools/manifests/up.json", JSON.stringify({ id: "tools/manifests/Upper", name: "U" }));
    expect(() => builtins.generate(app, { release: "1" })).toThrow(/lowercase/i);
  });

  it("keeps user-state segments and the models tree out of the manifest", () => {
    folder("agents/core/alpha");
    folder("workflows/core/shipped");
    folder("workflows/saved/his-own");
    folder("workflows/active/running");
    folder("workflows/history/old-run");
    folder("workflows/schedules/nightly");
    folder("models/downloaded/weights");
    const m = builtins.generate(app, { release: "1" });
    expect(ids(m)).toEqual(["agents/core/alpha", "workflows/core/shipped"]);
    expect(m.trees.models).toBeUndefined();
    expect(m.trees.workflows?.map((e) => e.segment)).toEqual(["core"]);
  });

  it("verify passes on the tree it came from and names what drifted", () => {
    folder("agents/core/alpha", "1.0.0", { "x.txt": "one" });
    folder("skills/core/beta");
    const out = path.join(app, "builtins.json");
    builtins.write(app, out, { release: "1.2.5.8" });
    expect(builtins.verify(app, out)).toEqual({ ok: true, problems: [] });
    put("agents/core/alpha/x.txt", "changed");
    fs.rmSync(path.join(app, "skills", "core", "beta"), { recursive: true });
    const res = builtins.verify(app, out);
    expect(res.ok).toBe(false);
    expect(res.problems.join("\n")).toContain("agents/core/alpha");
    expect(res.problems.join("\n")).toContain("skills/core/beta");
  });

  it("verify reports a missing or unreadable file instead of throwing", () => {
    expect(builtins.verify(app, path.join(app, "nope.json")).ok).toBe(false);
    fs.writeFileSync(path.join(app, "bad.json"), "{not json");
    expect(builtins.verify(app, path.join(app, "bad.json")).ok).toBe(false);
  });

  it("describes the real source tree: unique lowercase ids, every item hashed", () => {
    const m = builtins.generate(ROOT, { release: "9.9.9.9" });
    const all = Object.values(m.trees).flat();
    expect(all.length).toBeGreaterThan(100);
    expect(new Set(all.map((e) => e.id.toLowerCase())).size).toBe(all.length);
    expect(all.every((e) => e.id === e.id.toLowerCase() && /^[0-9a-f]{64}$/.test(e.sha256))).toBe(
      true,
    );
    expect(m.trees.workflows?.every((e) => e.segment === "core" || e.segment === "templates")).toBe(
      true,
    );
  });
});

describe("the starter kit a used FRIDAY folder holds is not a built-in", () => {
  it("leaves the seeded items out of the manifest and keeps the shipped items beside them", () => {
    folder("skills/custom/code.review", "1.0.0");
    folder("skills/core/shipped-skill", "1.0.0");
    // Whatever else lies in a folder of the owner's is his, or was left behind there by an update: never a built-in.
    folder("skills/custom/his-skill", "1.0.0");
    folder("plugins/disabled/his-plugin", "1.0.0", { "plugin.json": "{}" });
    folder("modules/ai/his-module", "1.0.0");
    folder("tools/custom/his-tool", "1.0.0");
    folder("plugins/installed/env-doctor", "1.0.0");
    folder("plugins/core/shipped-plugin", "1.0.0", { "plugin.json": "{}" });
    folder("tools/network/http-client", "1.0.0");
    folder("tools/network/dns-lookup", "1.0.0");
    folder("workflows/templates/morning-briefing", "1.0.0");
    folder("workflows/core/shipped-flow", "1.0.0");
    folder("agents/installed/data-agent", "1.0.0");
    const m = builtins.generate(app, { release: "1.2.5.8" });
    const paths = Object.values(m.trees)
      .flat()
      .map((e) => e.path)
      .sort();
    expect(paths).toEqual([
      "plugins/core/shipped-plugin",
      "skills/core/shipped-skill",
      "tools/network/dns-lookup",
      "workflows/core/shipped-flow",
    ]);
    const out = path.join(app, "builtins.json");
    builtins.write(app, out, { release: "1.2.5.8" });
    expect(builtins.verify(app, out).ok).toBe(true);
  });

  it("matches an item folder and what is inside it, never a folder that only shares the prefix", () => {
    expect(builtins.isUserStateItem("skills", "skills/custom/code.review")).toBe(true);
    expect(builtins.isUserStateItem("skills", "skills/custom/code.review/inner/x.md")).toBe(true);
    expect(builtins.isUserStateItem("skills", "skills\\custom\\code.review")).toBe(
      path.sep === "\\",
    );
    expect(builtins.isUserStateItem("skills", "skills/custom/code.review-extra")).toBe(false);
    expect(builtins.isUserStateItem("tools", "tools/network/dns-lookup")).toBe(false);
    expect(builtins.isUserStateItem("models", "models/x")).toBe(false);
  });

  it("is the list the app seeds, the list .gitignore keeps out of git and the list the package filters carry", () => {
    const listed = Object.entries(builtins.USER_STATE_ITEMS).flatMap(([tree, items]) =>
      items.map((item) => `${tree}/${item}`),
    );
    expect(listed.length).toBeGreaterThanOrEqual(45);
    // 1. The starter-kit packs of capability-seed.ts, minus the shipped, tracked ones (dns-lookup is a tracked tool).
    const git = (args: string[]) => spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
    const hasGit = fs.existsSync(path.join(ROOT, ".git"));
    // Seeded schedules sit in workflows/schedules, which USER_STATE_SEGMENTS drops whole.
    const seeded = essentialPacks()
      .map((pack) => `${pack.tree}/${pack.segment}/${pack.slug}`)
      .filter((dir) => !dir.startsWith("workflows/schedules/"));
    const tracked = (dir: string) =>
      hasGit ? git(["ls-files", dir]).stdout.trim().length > 0 : dir === "tools/network/dns-lookup";
    // Plus what an older starter kit seeded and the current one no longer does (what it did ships built in): a
    // FRIDAY folder may still hold those, so they stay out of git, the manifest and the package, and are never seeded.
    const retired = Object.entries(builtins.RETIRED_SEED_ITEMS).flatMap(([tree, items]) =>
      items.map((item) => `${tree}/${item}`),
    );
    // The six agents, the eighteen skills, the five tools, the eight small plugins, the three empty modules and the four
    // empty workflows of the past.
    expect(retired).toHaveLength(44);
    for (const dir of retired) expect(seeded, dir).not.toContain(dir);
    // What ships built in is never seeded a second time.
    expect(
      essentialPacks().filter((pack) =>
        ["agents", "skills", "tools", "plugins", "workflows"].includes(pack.tree),
      ),
    ).toEqual([]);
    expect(
      [...listed].filter((dir) => !dir.endsWith("/data") && !retired.includes(dir)).sort(),
    ).toEqual(seeded.filter((dir) => !tracked(dir)).sort());
    // 2. and 3. None of them is source, so Git passes it by and the package leaves it out: both lists are written from PATHS.
    const { classOf, packList } = require_("../../electron/friday-contract.cjs") as {
      classOf: (rel: string) => { kind: string };
      packList: (top: string) => string[];
    };
    for (const dir of listed)
      expect(["custom", "data"], dir).toContain(classOf(`${dir}/manifest.json`).kind);
    if (hasGit) {
      const asked = listed.map((dir) => `${dir}/manifest.json`);
      const said = spawnSync("git", ["check-ignore", "--no-index", "--stdin"], {
        cwd: ROOT,
        input: asked.join("\n"),
        encoding: "utf8",
      });
      expect(said.stdout.trim().split(/\r?\n/)).toEqual(asked);
    }
    const yaml = require_("js-yaml") as {
      load: (text: string) => { extraResources: { from: string; filter?: string[] }[] };
    };
    const config = yaml.load(fs.readFileSync(path.join(ROOT, "electron-builder.yml"), "utf8"));
    for (const [tree, items] of Object.entries(builtins.USER_STATE_ITEMS)) {
      const filter = config.extraResources.find((row) => row.from === tree)?.filter ?? [];
      expect(filter).toEqual(packList(tree));
      // Its folder is not packed at all, or the item is taken out of it by name.
      for (const item of items)
        expect(
          !filter.includes(`${item.split("/")[0]}/**`) || filter.includes(`!${item}/**`),
          `${tree}/${item}`,
        ).toBe(true);
    }
  });
});
