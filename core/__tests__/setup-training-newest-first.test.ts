/**
 * The training kit follows the one rule of setup: read the newest stable version from its official source, read what the
 * PC has (the interpreter is started, the package version is read), reuse silently when equal, update when older,
 * install when missing, place it properly and record it once. Every PC touch is injected: no network, no uv, no GPU,
 * temp folders only, and nothing depends on today's date.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(__dirname, "..", "..");
type Step = { label: string; args: string[] };
type Deps = Record<string, any>;
const kit: any = require_(path.join(repo, "scripts/setup-training.cjs"));
const real = JSON.parse(readFileSync(path.join(repo, "config", "training-envs.json"), "utf8"));
const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const GB = 1024 ** 3;

let tmp = "";
beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "friday-newest-"));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("LLaMA-Factory: newest stable PyPI release against the installed one", () => {
  const spec = () => kit.llamaFactorySpec(real);
  const envDir = () => path.join(tmp, "training", "envs", "friday-train-llamafactory");
  const python = () => path.join(envDir(), "bin", "python");
  const place = () => {
    mkdirSync(path.join(envDir(), "bin"), { recursive: true });
    writeFileSync(python(), "");
    writeFileSync(path.join(envDir(), "bin", "llamafactory-cli"), "");
  };
  const run = (installed: string, newest: string, extra: Deps = {}) => {
    const calls: Step[] = [];
    const out = kit.ensureLlamaFactory(spec(), tmp, {
      uv: "uv",
      platform: "linux",
      newest,
      readPkgVersion: () => installed,
      exec: (label: string, args: string[]) => (calls.push({ label, args }), { status: 0 }),
      now: () => Date.UTC(2030, 0, 1),
      ...extra,
    });
    return { out, calls };
  };

  it("reads the newest stable from the PyPI JSON (info.version) and nothing else", async () => {
    const seen: string[] = [];
    const fetchImpl = async (url: string) => {
      seen.push(url);
      return { ok: true, json: async () => ({ info: { version: "0.9.5" } }) };
    };
    expect(await kit.newestOnPypi("llamafactory", fetchImpl)).toBe("0.9.5");
    expect(seen).toEqual(["https://pypi.org/pypi/llamafactory/json"]);
    expect(await kit.newestOnPypi("x", async () => ({ ok: false }))).toBe("");
    expect(
      await kit.newestOnPypi("x", async () => ({
        ok: true,
        json: async () => ({ info: { version: "garbage" } }),
      })),
    ).toBe("");
    expect(
      await kit.newestOnPypi("x", async () => {
        throw new Error("offline");
      }),
    ).toBe("");
  });

  it("the installed version is the newest: reused, no uv call at all", () => {
    place();
    const { out, calls } = run("0.9.5", "0.9.5");
    expect(out).toMatchObject({ status: "kept", version: "0.9.5", newest: "0.9.5" });
    expect(calls).toEqual([]);
  });

  it("compares versions as numbers: 0.9.10 is newer than 0.9.5 and is never downgraded", () => {
    place();
    expect(run("0.9.10", "0.9.5").out.status).toBe("kept");
    const { out, calls } = run("0.9.5", "0.9.10");
    expect(out).toMatchObject({ status: "updated", from: "0.9.5", newest: "0.9.10" });
    expect(calls).toHaveLength(1);
  });

  it("an older install is upgraded in place (binary only, no new venv) and its record gains the version", () => {
    place();
    let installed = "0.8.0";
    const { out, calls } = run("0.8.0", "0.9.5", {
      readPkgVersion: () => installed,
      exec: (label: string, args: string[]) => {
        installed = "0.9.5";
        return { status: 0, label, args };
      },
    });
    expect(out.status).toBe("updated");
    void calls;
    const record = JSON.parse(readFileSync(path.join(envDir(), "friday-env.json"), "utf8"));
    expect(record).toMatchObject({ version: "0.9.5", newest: "0.9.5" });
    expect(record.checkedAt).toBe("2030-01-01T00:00:00.000Z");
  });

  it("the upgrade command is uv pip install --upgrade, binary only, into that env's python", () => {
    place();
    const { calls } = run("0.8.0", "0.9.5");
    const args = calls[0]!.args;
    expect(args.slice(0, 3)).toEqual(["uv", "pip", "install"]);
    expect(args).toEqual(
      expect.arrayContaining(["--only-binary", ":all:", "--upgrade", "--python", python()]),
    );
    expect(args.at(-1)).toBe("llamafactory");
    expect(args).not.toContain("venv");
  });

  it("a version that cannot be read is upgraded once, and a failed upgrade keeps the env and reports it", () => {
    place();
    expect(run("", "0.9.5").out.status).toBe("updated");
    const failed = run("0.8.0", "0.9.5", { exec: () => ({ status: 2 }) });
    expect(failed.out.status).toBe("failed");
    expect(failed.out.reason).toMatch(/llamafactory 0\.9\.5 failed \(exit 2\)/);
    expect(existsSync(python())).toBe(true);
  });

  it("with no newest known (offline) the installed trainer is kept as it is", () => {
    place();
    const { out, calls } = run("0.8.0", "");
    expect(out.status).toBe("kept");
    expect(calls).toEqual([]);
  });
});

describe("environments: the interpreter is started, not just found", () => {
  const env = { name: "friday-train-voice", python: "3.14", lockSha256: "a".repeat(64) };
  const dir = () => path.join(tmp, "training", "envs", env.name);
  const place = (record: object = { lockSha256: env.lockSha256 }) => {
    mkdirSync(path.join(dir(), "bin"), { recursive: true });
    writeFileSync(path.join(dir(), "bin", "python"), "");
    writeFileSync(path.join(dir(), "friday-env.json"), JSON.stringify(record));
  };

  it("an env whose interpreter starts on the lock minor is installed", () => {
    place();
    expect(kit.installedState(tmp, env, { platform: "linux", readPyVersion: () => "3.14.2" })).toBe(
      true,
    );
  });

  it("a venv whose base Python is gone (it does not start) is not installed", () => {
    place();
    expect(kit.installedState(tmp, env, { platform: "linux", readPyVersion: () => "" })).toBe(
      false,
    );
  });

  it("a venv on another minor than the lock's is not installed", () => {
    place();
    expect(kit.installedState(tmp, env, { platform: "linux", readPyVersion: () => "3.13.9" })).toBe(
      false,
    );
  });

  it("uvCommands recreates an existing env with --clear and keeps --allow-existing for a new one", () => {
    const cmds = (clear: boolean) =>
      kit.uvCommands(
        "uv",
        { ...env, indexUrl: [], extraIndexUrls: [] },
        "/e",
        "/l",
        "linux",
        "/py",
        clear,
      );
    expect(cmds(true)[0].args).toContain("--clear");
    expect(cmds(true)[0].args).not.toContain("--allow-existing");
    expect(cmds(false)[0].args).toContain("--allow-existing");
    expect(cmds(false)[0].args).not.toContain("--clear");
  });
});

describe("a full run: rebuild, CUDA torch first, once-a-day probe, silence for reuse, the record", () => {
  const card = {
    vendor: "nvidia",
    name: "RTX",
    driver: "580.00",
    computeCap: 8.9,
    vramTotalMb: 24576,
  };
  const cpu = `torch==2.15.0+cpu \\\n    --hash=sha256:${"a".repeat(64)}\n    # via x\nx==1 \\\n    --hash=sha256:${"b".repeat(64)}\n`;
  let manifestFile = "";
  let repoRoot = "";
  let root = "";
  let lock = "";
  const lockBody = (text: string) => {
    lock = text;
    writeFileSync(
      path.join(repoRoot, "config", "training-envs", "friday-train-voice.lock.txt"),
      text,
    );
  };
  const manifestWith = (text: string) => {
    lockBody(text);
    writeFileSync(
      manifestFile,
      JSON.stringify({
        version: 1,
        envs: [
          {
            name: "friday-train-voice",
            python: "3.14",
            lock: "config/training-envs/friday-train-voice.lock.txt",
            lockSha256: sha(text),
            lockCompiled: "2026-12-04",
            sizeBytes: GB,
            gpuTorch: "runtime",
            packages: [{}],
            indexUrl: [],
            extraIndexUrls: [],
          },
        ],
        gpuTorch: real.gpuTorch,
      }),
    );
  };
  beforeEach(() => {
    repoRoot = path.join(tmp, "repo");
    root = path.join(tmp, "friday");
    manifestFile = path.join(tmp, "m.json");
    mkdirSync(path.join(repoRoot, "config", "training-envs"), { recursive: true });
    mkdirSync(root, { recursive: true });
    manifestWith(cpu);
  });

  type Over = Deps;
  const go = (over: Over = {}, argv: string[] = []) => {
    const calls: (Step & { lockText?: string })[] = [];
    const logs: string[] = [];
    let probes = 0;
    const result = kit.main(["--root", root, ...argv], {
      manifestFile,
      repoRoot,
      platform: "linux",
      env: {},
      uv: "uv",
      freeBytes: 500 * GB,
      ramGb: 32,
      gpus: [card],
      driverCuda: "13.2",
      findPython: () => ({ path: "/py/python", via: "test" }),
      probe: (args: string[]) => {
        probes += 1;
        const tag = args[args.indexOf("--index") + 1]!.split("/").at(-1)!;
        return { status: 0, stdout: `torch==${over["torchVersion"] || "2.15.0"}+${tag}\n` };
      },
      exec: (label: string, args: string[]) => {
        const entry: Step & { lockText?: string } = { label, args };
        if (label.endsWith("venv")) {
          const bin = path.join(args.at(-1)!, "bin");
          mkdirSync(bin, { recursive: true });
          writeFileSync(path.join(bin, "python"), "");
        }
        if (label.endsWith("packages")) entry.lockText = readFileSync(args.at(-1)!, "utf8");
        calls.push(entry);
        return { status: over["failOverlay"] && /torch cu/.test(label) ? 1 : 0 };
      },
      readPyVersion: () => "3.14.2",
      log: (m: string) => logs.push(m),
      out: () => {},
      tally: () => true,
      notice: () => {},
      clearNotice: () => {},
      dirBytes: () => 1,
      ...over,
    });
    return { calls, logs, result, probes: () => probes };
  };
  const envDir = () => path.join(root, "training", "envs", "friday-train-voice");
  const record = () => JSON.parse(readFileSync(path.join(envDir(), "friday-env.json"), "utf8"));

  it("lockWithout drops exactly the torch entries with their hashes and via lines", () => {
    const out = kit.lockWithout(cpu, ["torch"]);
    expect(out).not.toContain("torch==");
    expect(out).not.toContain("a".repeat(64));
    expect(out).toContain("x==1");
    expect(out).toContain("b".repeat(64));
  });

  it("a new env on a card installs the lock WITHOUT the CPU torch, then the CUDA torch once, and records both", () => {
    const { calls, logs } = go();
    const packages = calls.find((c) => c.label.endsWith("packages"))!;
    expect(packages.lockText).not.toMatch(/^torch==/m);
    expect(packages.lockText).toContain("x==1");
    const overlay = calls.find((c) => /torch cu\d+/.test(c.label))!;
    expect(overlay.args).not.toContain("--reinstall-package");
    expect(calls.map((c) => c.label)).toEqual([
      "friday-train-voice venv",
      "friday-train-voice packages",
      overlay.label,
    ]);
    expect(record()).toMatchObject({
      lockSha256: sha(cpu),
      python: { version: "3.14.2" },
      gpuTorch: { version: "2.15.0+cu132", newest: "2.15.0+cu132", driver: "580.00" },
    });
    expect(logs.some((l) => /CUDA torch 2\.15\.0\+cu132/.test(l))).toBe(true);
    expect(existsSync(path.join(root, "training", "envs", ".friday-train-voice.lock.txt"))).toBe(
      false,
    );
  });

  it("if the CUDA overlay fails the lock's own CPU torch is installed, so the env is never left without torch", () => {
    const { calls } = go({ failOverlay: true });
    const installs = calls.filter((c) => c.label.endsWith("packages"));
    expect(installs).toHaveLength(2);
    expect(installs[1]!.lockText).toMatch(/^torch==2\.15\.0\+cpu/m);
    expect(record().gpuTorch).toBeUndefined();
  });

  it("a PC without a card installs the whole lock in one step", () => {
    const { calls } = go({ gpus: [] });
    expect(calls.map((c) => c.label)).toEqual([
      "friday-train-voice venv",
      "friday-train-voice packages",
    ]);
    expect(calls[1]!.lockText).toMatch(/^torch==2\.15\.0\+cpu/m);
  });

  it("a kept env prints its one kept line and nothing else: no 'already installed' line, no uv call", () => {
    go();
    const again = go();
    expect(again.calls).toEqual([]);
    expect(again.logs.join("\n")).not.toMatch(/already (installed|in place)/);
    expect(
      again.logs.filter((l) => /^ok friday-train-voice: kept \(lock [0-9a-f]{12}, /.test(l)),
    ).toHaveLength(1);
    expect(again.logs.join("\n")).not.toMatch(/friday-train-voice: (installed|updated)/);
    expect(again.result.results.map((r: { status: string }) => r.status)).toEqual(["kept"]);
  });

  it("the CUDA index is probed once a day, not every run", () => {
    go();
    const same = go({ now: () => Date.now() });
    expect(same.probes()).toBe(0);
    const old = JSON.parse(readFileSync(path.join(envDir(), "friday-env.json"), "utf8"));
    old.gpuTorch.checkedAt = "2020-01-01T00:00:00.000Z";
    writeFileSync(path.join(envDir(), "friday-env.json"), JSON.stringify(old));
    const next = go();
    expect(next.probes()).toBeGreaterThan(0);
    expect(next.calls).toEqual([]);
  });

  it("a newer torch on the same index tag is applied (a real version compare), an equal or newer one is not", () => {
    go();
    const age = () => {
      const old = record();
      old.gpuTorch.checkedAt = "2020-01-01T00:00:00.000Z";
      writeFileSync(path.join(envDir(), "friday-env.json"), JSON.stringify(old));
    };
    age();
    expect(go({ torchVersion: "2.9.0" }).calls).toEqual([]);
    age();
    const upgrade = go({ torchVersion: "2.16.0" });
    expect(upgrade.calls.map((c) => c.label)).toEqual(["friday-train-voice torch cu132"]);
    expect(upgrade.calls[0]!.args).toContain("--reinstall-package");
    expect(record().gpuTorch).toMatchObject({ version: "2.16.0+cu132", newest: "2.16.0+cu132" });
  });

  it("a torch changed by hand (installed != recorded) is noticed at once and put back", () => {
    go();
    const fixed = go({ readPkgVersion: () => "2.0.0+cpu" });
    expect(fixed.calls.map((c) => c.label)).toEqual(["friday-train-voice torch cu132"]);
  });

  it("another lock on an env that already exists recreates it (--clear) instead of installing over the old closure", () => {
    go({ gpus: [] });
    manifestWith(cpu.replace("x==1", "x==2"));
    const { calls } = go({ gpus: [] });
    expect(calls[0]!.args).toContain("--clear");
    expect(calls[0]!.args).not.toContain("--allow-existing");
  });

  it("a venv whose interpreter no longer starts is rebuilt with --clear", () => {
    go({ gpus: [] });
    const { calls } = go({ gpus: [], readPyVersion: () => "" });
    expect(calls[0]!.label).toBe("friday-train-voice venv");
    expect(calls[0]!.args).toContain("--clear");
  });

  it("records every item once in the ledger and the inventory, and a later stage of the same run skips it", () => {
    const items: Record<string, any> = {};
    const inventory: Record<string, any> = {};
    const ledger = {
      setItem: (id: string, patch: any) => ((items[id] = patch), true),
      recordInventory: (id: string, entry: any) => ((inventory[id] = entry), true),
      checkedThisRun: (id: string, runId: string) =>
        items[id]?.runId === runId && items[id]?.checkedAt ? { action: items[id].action } : null,
      inventoryStatus: (id: string) => (inventory[id] ? "ok" : "unknown"),
    };
    const env = { FRIDAY_RUN_ID: "run-1" };
    go({ env, ledger, gpus: [] });
    expect(items["training:friday-train-voice"]).toMatchObject({
      state: "verified",
      action: "install",
      runId: "run-1",
    });
    expect(items["training:friday-train-voice"].checkedAt).toMatch(/^20\d\d-/);
    expect(inventory["training:friday-train-voice"]).toMatchObject({
      home: "friday-training",
      path: path.join(envDir(), "friday-env.json"),
    });
    // same run, same PC: not looked at again (the interpreter is not even started)
    let started = 0;
    const second = go({ env, ledger, gpus: [], readPyVersion: () => (started++, "3.14.2") });
    expect(second.calls).toEqual([]);
    expect(items["training:friday-train-voice"].action).toBe("install");
    // a new run checks it again and records a reuse
    go({ env: { FRIDAY_RUN_ID: "run-2" }, ledger, gpus: [] });
    expect(items["training:friday-train-voice"]).toMatchObject({ action: "reuse", runId: "run-2" });
  });

  it("names a hash lock past the 30-day cap once, from the date in the manifest", () => {
    const stale = go({ gpus: [], now: () => Date.UTC(2027, 5, 1) });
    expect(stale.logs.filter((l) => /hash locks of friday-train-voice/.test(l))).toHaveLength(1);
    const fresh = go({ gpus: [], now: () => Date.UTC(2026, 11, 10) });
    expect(fresh.logs.join("\n")).not.toMatch(/hash locks/);
    expect(kit.lockAgeDays("2026-12-04", Date.UTC(2026, 11, 14))).toBe(10);
    expect(kit.lockAgeDays("nonsense", Date.now())).toBe(0);
  });
});

describe("the closure of today is compiled on this PC, the committed lock is the fallback", () => {
  const hashed = (name: string, version: string) =>
    `${name}==${version} \\\n    --hash=sha256:${"c".repeat(64)}\n`;
  const lockText = `# friday-train-lite: committed\n# Inputs: jiwer gguf<0.20\n${hashed("jiwer", "1.0")}${hashed("gguf", "0.19")}`;
  const newest = `# compiled\n${hashed("jiwer", "1.1")}${hashed("gguf", "0.19")}`;
  const env = {
    name: "friday-train-x",
    python: "3.14",
    indexUrl: [],
    extraIndexUrls: ["https://i/x"],
  };

  it("reads the Inputs of the committed lock, keeps a cap, and asks uv for hashes from the env's own indexes", () => {
    expect(kit.lockInputs(lockText)).toEqual(["jiwer", "gguf<0.20"]);
    let seen: { args: string[]; input: string } | null = null;
    const out = kit.compileFreshLock({
      uv: "uv",
      env,
      lockText,
      platform: "win32",
      run: (args: string[], input: string) => (
        (seen = { args, input }),
        { status: 0, stdout: newest }
      ),
    });
    expect(out.ok).toBe(true);
    expect(out.sha256).toBe(sha(out.text));
    expect(out.text).toContain("jiwer==1.1");
    expect(seen!.input).toBe("jiwer\ngguf<0.20\n");
    expect(seen!.args).toEqual(
      expect.arrayContaining([
        "--generate-hashes",
        "--python-platform",
        "windows",
        "--only-binary",
        "--extra-index-url",
        "https://i/x",
      ]),
    );
  });

  it("refuses a closure with an unhashed entry, a missing input, or a resolver failure", () => {
    const run = (stdout: string, status = 0) =>
      kit.compileFreshLock({
        uv: "uv",
        env,
        lockText,
        platform: "linux",
        run: () => ({ status, stdout }),
      });
    expect(run("jiwer==1.1\n").reason).toMatch(/no hash/);
    expect(run(hashed("jiwer", "1.1")).reason).toMatch(/gguf is missing/);
    expect(run("", 2).reason).toMatch(/exit 2/);
    expect(
      kit.compileFreshLock({ uv: "uv", env, lockText: "", platform: "linux", run() {} }).ok,
    ).toBe(false);
  });

  it("pinsOf reads the name==version lines only; pinsSha adds the CUDA tag; pinChanges names what moved", () => {
    const a = `# h\n${hashed("Jiwer", "1.0")}    # via x\n${hashed("gguf", "0.19")}`;
    const b = `# other\n${hashed("gguf", "0.19").replace(/c{64}/, "e".repeat(64))}${hashed("jiwer", "1.0")}`;
    expect(kit.pinsOf(a)).toEqual(["gguf==0.19", "jiwer==1.0"]);
    expect(kit.pinsSha(a, "")).toBe(kit.pinsSha(b, ""));
    expect(kit.pinsSha(a, "cu126")).not.toBe(kit.pinsSha(a, "cu132"));
    const c = `${hashed("jiwer", "1.1")}${hashed("peft", "0.9")}`;
    expect(kit.pinChanges(a, c)).toEqual([
      { name: "gguf", from: "0.19", to: "" },
      { name: "jiwer", from: "1.0", to: "1.1" },
      { name: "peft", from: "", to: "0.9" },
    ]);
  });

  describe("in a run", () => {
    let repoRoot = "";
    let root = "";
    let manifestFile = "";
    const go = (over: Deps = {}) => {
      const calls: (Step & { lockText?: string })[] = [];
      const logs: string[] = [];
      kit.main(["--root", root], {
        manifestFile,
        repoRoot,
        platform: "linux",
        env: {},
        uv: "uv",
        freeBytes: 500 * GB,
        ramGb: 32,
        gpus: [],
        findPython: () => ({ path: "/py/python", via: "test" }),
        probe: () => ({ status: 1, stdout: "" }),
        exec: (label: string, args: string[]) => {
          const entry: Step & { lockText?: string } = { label, args };
          if (label.endsWith("venv")) {
            mkdirSync(path.join(args.at(-1)!, "bin"), { recursive: true });
            writeFileSync(path.join(args.at(-1)!, "bin", "python"), "");
          }
          if (label.endsWith("packages")) entry.lockText = readFileSync(args.at(-1)!, "utf8");
          calls.push(entry);
          return {
            status: over["failCompiled"] && entry.lockText === over["compiledText"] ? 1 : 0,
          };
        },
        readPyVersion: () => "3.14.2",
        log: (m: string) => logs.push(m),
        out: () => {},
        tally: () => true,
        notice: () => {},
        clearNotice: () => {},
        dirBytes: () => 1,
        ...over,
      });
      return { calls, logs };
    };
    const record = () =>
      JSON.parse(
        readFileSync(
          path.join(root, "training", "envs", "friday-train-lite", "friday-env.json"),
          "utf8",
        ),
      );
    const closure = (text: string) => () => ({ ok: true, text, sha256: sha(text) });
    beforeEach(() => {
      repoRoot = path.join(tmp, "repo");
      root = path.join(tmp, "friday");
      manifestFile = path.join(tmp, "m.json");
      mkdirSync(path.join(repoRoot, "config", "training-envs"), { recursive: true });
      mkdirSync(root, { recursive: true });
      writeFileSync(path.join(repoRoot, "config", "training-envs", "l.lock.txt"), lockText);
      writeFileSync(
        manifestFile,
        JSON.stringify({
          version: 1,
          envs: [],
          liteKit: {
            name: "friday-train-lite",
            python: "3.14",
            lock: "config/training-envs/l.lock.txt",
            lockSha256: sha(lockText),
            lockCompiled: "2026-12-04",
            sizeBytes: GB,
            packages: [{}],
            indexUrl: [],
            extraIndexUrls: [],
          },
          gpuTorch: real.gpuTorch,
        }),
      );
    });

    it("installs the closure compiled now, records it as compiled, reuses it, and updates when a newer one resolves", () => {
      const first = go({ compileLock: closure(newest) });
      expect(first.calls.find((c) => c.label.endsWith("packages"))!.lockText).toBe(newest);
      expect(record()).toMatchObject({ lockSha256: sha(newest), lockSource: "compiled" });
      expect(existsSync(path.join(root, "training", "locks", "friday-train-lite.lock.txt"))).toBe(
        true,
      );
      expect(record().lockPins).toBe(kit.pinsSha(newest, ""));
      // the same closure again: nothing is installed, and the kept kit says so in one line
      const again = go({ compileLock: closure(newest) });
      expect(again.calls).toEqual([]);
      expect(again.logs).toContain(
        `ok friday-train-lite: kept (lock ${sha(newest).slice(0, 12)}, 2 packages)`,
      );
      // a newer closure (a pin moved): the env is rebuilt with --clear, named as an update with what changed
      const newer = `# compiled\n${hashed("jiwer", "1.2")}${hashed("gguf", "0.19")}`;
      const third = go({ compileLock: closure(newer) });
      expect(third.calls[0]!.args).toContain("--clear");
      expect(record().lockSha256).toBe(sha(newer));
      expect(third.logs).toContain(
        "NOTE friday-train-lite: a newer closure (1 package changed: jiwer 1.1 -> 1.2)",
      );
      expect(
        third.logs.some((l) =>
          /^ok friday-train-lite: updated to the newest closure in \d+s \(1 package changed\)$/.test(
            l,
          ),
        ),
      ).toBe(true);
      expect(third.logs.join("\n")).not.toMatch(/friday-train-lite: installed in/);
    });

    it("a kit's uv install adds the growth of uv's cache to the run's counter, never the environment's size", () => {
      const runBytes = require_(path.join(repo, "electron/run-bytes.cjs"));
      const archive = path.join(root, "cache", "uv", "archive-v0");
      go({
        compileLock: closure(newest),
        env: { FRIDAY_RUN_ID: "kit-run-1" },
        exec: (label: string, args: string[]) => {
          if (label.endsWith("venv")) {
            mkdirSync(path.join(args.at(-1)!, "bin"), { recursive: true });
            writeFileSync(path.join(args.at(-1)!, "bin", "python"), "");
          }
          if (label.endsWith("packages")) {
            // uv unpacks the fetched wheel into its cache, then links it into the environment
            mkdirSync(path.join(archive, "e1", "jiwer-1.1.dist-info"), { recursive: true });
            writeFileSync(path.join(archive, "e1", "jiwer.bin"), Buffer.alloc(6_000));
            const site = path.join(root, "training", "envs", "friday-train-lite", "lib");
            mkdirSync(site, { recursive: true });
            writeFileSync(path.join(site, "jiwer.bin"), Buffer.alloc(80_000));
          }
          return { status: 0 };
        },
      });
      expect(record().lockPins).toBe(kit.pinsSha(newest, ""));
      expect(runBytes.read({ root, runId: "kit-run-1" }).engines).toEqual({ uv: 6_000 });
    });

    it("a closure that differs only in hash lines or notes keeps the kit: nothing is rebuilt", () => {
      go({ compileLock: closure(newest) });
      const churn = `# compiled\n${hashed("jiwer", "1.1").replace(/c{64}/, "d".repeat(64))}    # via friday\n${hashed("gguf", "0.19")}`;
      expect(sha(churn)).not.toBe(sha(newest));
      const again = go({ compileLock: closure(churn) });
      expect(again.calls).toEqual([]);
      expect(again.logs.some((l) => /^ok friday-train-lite: kept \(lock /.test(l))).toBe(true);
      expect(record().lockSha256).toBe(sha(newest));
    });

    it("the committed lock installed as the fallback records its pins, so a compile with the same pins keeps it", () => {
      go({ compileLock: () => ({ ok: false, reason: "offline" }) });
      expect(record()).toMatchObject({
        lockSha256: sha(lockText),
        lockPins: kit.pinsSha(lockText, ""),
      });
      const samePins = `# compiled\n${hashed("gguf", "0.19")}${hashed("jiwer", "1.0")}`;
      const again = go({ compileLock: closure(samePins) });
      expect(again.calls).toEqual([]);
      expect(record().lockSha256).toBe(sha(lockText));
    });

    it("a record from before the pins were kept, whose compiled lock is proven, is compared pin by pin and gets its pins", () => {
      go({ compileLock: closure(newest) });
      const file = path.join(root, "training", "envs", "friday-train-lite", "friday-env.json");
      const old = JSON.parse(readFileSync(file, "utf8"));
      delete old.lockPins;
      writeFileSync(file, JSON.stringify(old));
      expect(record().lockPins).toBeUndefined();
      // one more hash line (a release gained a wheel file): the same pins, so nothing is rebuilt
      const churn = `${newest}${hashed("gguf", "0.19").replace(/c{64}/, "f".repeat(64))}`;
      expect(sha(churn)).not.toBe(sha(newest));
      expect(kit.pinsOf(churn)).toEqual(kit.pinsOf(newest));
      const kept = go({ compileLock: closure(churn) });
      expect(kept.calls).toEqual([]);
      expect(kept.logs).toContain(
        `ok friday-train-lite: kept (lock ${sha(newest).slice(0, 12)}, 2 packages)`,
      );
      // the kept record now carries the pins of the lock it was installed from, and keeps the rest of the record
      expect(record()).toMatchObject({
        lockSha256: sha(newest),
        lockSource: "compiled",
        lockPins: kit.pinsSha(newest, ""),
      });
      // a pin that really moved still rebuilds it
      const moved = `# compiled\n${hashed("jiwer", "1.2")}${hashed("gguf", "0.19")}`;
      const rebuilt = go({ compileLock: closure(moved) });
      expect(rebuilt.calls[0]!.args).toContain("--clear");
      expect(rebuilt.logs).toContain(
        "NOTE friday-train-lite: a newer closure (1 package changed: jiwer 1.1 -> 1.2)",
      );
    });

    it("installedPinsProven holds only for the lock text the record names (line endings normalised)", () => {
      expect(kit.installedPinsProven(newest, sha(newest))).toBe(true);
      expect(kit.installedPinsProven(newest.replace(/\n/g, "\r\n"), sha(newest))).toBe(true);
      expect(kit.installedPinsProven(`${newest}# other\n`, sha(newest))).toBe(false);
      expect(kit.installedPinsProven("", sha(newest))).toBe(false);
      expect(kit.installedPinsProven(newest, "")).toBe(false);
    });

    it("a record from before the pins were kept, whose lock cannot be proven, is compared by the whole text, as before", () => {
      go({ compileLock: () => ({ ok: false, reason: "offline" }) });
      const file = path.join(root, "training", "envs", "friday-train-lite", "friday-env.json");
      const old = JSON.parse(readFileSync(file, "utf8"));
      delete old.lockPins;
      writeFileSync(file, JSON.stringify(old));
      // the committed lock on disk is no longer the text the record names (same pins, another note)
      writeFileSync(
        path.join(repoRoot, "config", "training-envs", "l.lock.txt"),
        `${lockText}# edited\n`,
      );
      const samePins = `# compiled\n${hashed("gguf", "0.19")}${hashed("jiwer", "1.0")}`;
      expect(kit.pinsOf(samePins)).toEqual(kit.pinsOf(lockText));
      const rebuilt = go({ compileLock: closure(samePins) });
      expect(rebuilt.calls[0]!.args).toContain("--clear");
      expect(record().lockPins).toBe(kit.pinsSha(samePins, ""));
      // the rebuild of an installed kit is an update, never a first install, even with the same pins
      expect(rebuilt.logs).toContain("NOTE friday-train-lite: a newer closure (the same pins)");
      expect(
        rebuilt.logs.some((l) =>
          /^ok friday-train-lite: updated to the newest closure in \d+s \(the same pins\)$/.test(l),
        ),
      ).toBe(true);
      expect(rebuilt.logs.join("\n")).not.toMatch(/friday-train-lite: installed in/);
    });

    it("a move to another CUDA tag with the same pins rebuilds the kit and names the tag as the update", () => {
      go({ compileLock: closure(newest) });
      const file = path.join(root, "training", "envs", "friday-train-lite", "friday-env.json");
      const was = JSON.parse(readFileSync(file, "utf8"));
      writeFileSync(
        file,
        JSON.stringify({ ...was, cudaTag: "cu126", lockPins: kit.pinsSha(newest, "cu126") }),
      );
      const moved = go({ compileLock: closure(newest) });
      expect(moved.calls[0]!.args).toContain("--clear");
      expect(moved.logs).toContain("NOTE friday-train-lite: a newer closure (CUDA cu126 -> none)");
      expect(
        moved.logs.some((l) =>
          /^ok friday-train-lite: updated to the newest closure in \d+s \(CUDA cu126 -> none\)$/.test(
            l,
          ),
        ),
      ).toBe(true);
      expect(record().lockPins).toBe(kit.pinsSha(newest, ""));
      expect(record().cudaTag).toBeUndefined();
    });

    it("an uncompilable closure installs the committed lock and says so; a compiled one that fails to install falls back too", () => {
      const offline = go({ compileLock: () => ({ ok: false, reason: "offline" }) });
      expect(offline.logs.join("\n")).toMatch(/newest closure was not compiled \(offline\)/);
      expect(record()).toMatchObject({ lockSha256: sha(lockText) });
      expect(record().lockSource).toBeUndefined();
      rmSync(path.join(root, "training"), { recursive: true, force: true });
      const broken = go({ compileLock: closure(newest), failCompiled: true, compiledText: newest });
      expect(broken.logs.join("\n")).toMatch(/did not install/);
      expect(record()).toMatchObject({ lockSha256: sha(lockText) });
    });

    it("names a newer Python series python-fit chose, once", () => {
      const { logs } = go({ compileLock: closure(newest), pythonFit: { minor: "3.15" } });
      expect(logs.filter((l) => /python-fit now chooses Python 3\.15/.test(l))).toHaveLength(1);
      expect(go({ pythonFit: { minor: "3.14" } }).logs.join("\n")).not.toMatch(/python-fit now/);
    });
  });
});

describe("the pinned converter", () => {
  const body = "print('lora')\n";
  const manifest = () => ({
    ggufConvert: {
      script: "training/tools/convert_lora_to_gguf.py",
      tag: "b12230",
      scriptSha256: sha(body),
    },
  });

  it("compares the pinned tag with the newest by the b-number (b9999 is older than b12230)", () => {
    expect(kit.bNumber("b12230")).toBe(12230);
    expect(kit.bNumber("v1")).toBe(0);
    const logs: string[] = [];
    const run = (newestLlamaTag: string) => {
      logs.length = 0;
      const root = path.join(tmp, "friday");
      mkdirSync(path.join(root, "training", "tools"), { recursive: true });
      writeFileSync(path.join(root, "training", "tools", "convert_lora_to_gguf.py"), body);
      const manifestFile = path.join(tmp, "m2.json");
      writeFileSync(
        manifestFile,
        JSON.stringify({ version: 1, envs: [], liteKit: null, ...manifest() }),
      );
      kit.main(["--root", root], {
        manifestFile,
        repoRoot: tmp,
        platform: "linux",
        env: {},
        uv: "uv",
        gpus: [],
        freeBytes: 500 * GB,
        ramGb: 32,
        exec: () => ({ status: 0 }),
        log: (m: string) => logs.push(m),
        out: () => {},
        tally: () => true,
        notice: () => {},
        clearNotice: () => {},
        newestLlamaTag,
        sha256File: () => sha(body),
      });
      return logs.join("\n");
    };
    expect(run("b9999")).not.toMatch(/the newest is/);
    expect(run("b12230")).not.toMatch(/the newest is/);
    expect(run("b12231")).toMatch(/pinned to llama\.cpp b12230, the newest is b12231/);
    // The note says plainly why the pin stays and the one command that moves the whole record.
    expect(run("b12231")).toMatch(
      /stays on purpose because the kernel runs only converter files whose SHA-256 is recorded .*written by the owner \(the change step of config\/version-caps\.json gguf-converter-llama-tag\)/,
    );
    // a converter in place that matches its pin says nothing
    expect(run("b12230")).not.toMatch(/already in place/);
  });

  it("writes the newest llama.cpp tag it read to the ledger beside the pin, once per tag", () => {
    const items: Record<string, any> = {};
    const root = path.join(tmp, "friday");
    mkdirSync(path.join(root, "training", "tools"), { recursive: true });
    writeFileSync(path.join(root, "training", "tools", "convert_lora_to_gguf.py"), body);
    const manifestFile = path.join(tmp, "m3.json");
    writeFileSync(
      manifestFile,
      JSON.stringify({ version: 1, envs: [], liteKit: null, ...manifest() }),
    );
    kit.main(["--root", root], {
      manifestFile,
      repoRoot: tmp,
      platform: "linux",
      env: { FRIDAY_RUN_ID: "r1" },
      uv: "uv",
      gpus: [],
      freeBytes: 500 * GB,
      ramGb: 32,
      exec: () => ({ status: 0 }),
      log: () => {},
      out: () => {},
      tally: () => true,
      notice: () => {},
      clearNotice: () => {},
      newestLlamaTag: "b12300",
      sha256File: () => sha(body),
      ledger: {
        setItem: (id: string, patch: any) => ((items[id] = patch), true),
        recordInventory: () => true,
        checkedThisRun: () => null,
        inventoryStatus: () => "unknown",
      },
    });
    expect(items["training:llama-cpp"]).toMatchObject({
      version: "b12230",
      newest: "b12300",
      action: "update",
      runId: "r1",
    });
  });
});

describe("downloads behind a proxy: exit 3 of fetch-file goes through curl, verified and placed atomically", () => {
  const body = "pinned bytes\n";
  const curlWrites = (content: string, calls: string[][]) => (args: string[]) => {
    calls.push(args);
    writeFileSync(args[args.indexOf("--output") + 1]!, content);
    return { status: 0 };
  };

  it("fetchPinnedFile keeps the engine's answer unless it is exit 3", () => {
    const out = path.join(tmp, "a.py");
    const viaEngine = kit.fetchPinnedFile(
      { label: "x", url: "https://e.invalid/a", out, sha256: sha(body) },
      { exec: () => ({ status: 0 }), curlRun: () => ({ status: 99 }) },
    );
    expect(viaEngine.status).toBe(0);
  });

  it("exit 3 downloads the same URL with curl into a .part, checks the pinned SHA-256 and renames it", () => {
    const out = path.join(tmp, "dl", "a.py");
    const calls: string[][] = [];
    const got = kit.fetchPinnedFile(
      { label: "x", url: "https://e.invalid/a", out, sha256: sha(body) },
      { exec: () => ({ status: 3 }), curlRun: curlWrites(body, calls) },
    );
    expect(got.status).toBe(0);
    expect(readFileSync(out, "utf8")).toBe(body);
    expect(existsSync(`${out}.part`)).toBe(false);
    expect(calls[0]).toEqual(
      expect.arrayContaining([
        "--fail",
        "--location",
        "--proto",
        "=https",
        "--continue-at",
        "-",
        "https://e.invalid/a",
      ]),
    );
  });

  it("bytes that do not match the pin are removed and are a failure, never placed", () => {
    const out = path.join(tmp, "dl", "b.py");
    const got = kit.fetchPinnedFile(
      { label: "x", url: "https://e.invalid/b", out, sha256: sha(body) },
      { exec: () => ({ status: 3 }), curlRun: curlWrites("tampered", []) },
    );
    expect(got.status).not.toBe(0);
    expect(existsSync(out)).toBe(false);
    expect(existsSync(`${out}.part`)).toBe(false);
  });

  it("a complete .part from an interrupted run is accepted by its hash even when curl answers 416", () => {
    const out = path.join(tmp, "dl", "c.py");
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(`${out}.part`, body);
    const got = kit.downloadViaCurl("https://e.invalid/c", out, sha(body), {
      curlRun: () => ({ status: 33 }),
    });
    expect(got.status).toBe(0);
    expect(readFileSync(out, "utf8")).toBe(body);
  });

  it("the converter script and its modules both arrive on a proxied PC", () => {
    const root = path.join(tmp, "friday");
    const mod = "# base\n";
    const manifest = {
      ggufConvert: {
        script: "training/tools/convert_lora_to_gguf.py",
        tag: "b12230",
        scriptSha256: sha(body),
        siblings: { "conversion/base.py": sha(mod) },
      },
    };
    const urls: string[] = [];
    const curlRun = (args: string[]) => {
      const url = args.at(-1)!;
      urls.push(url);
      writeFileSync(args[args.indexOf("--output") + 1]!, url.endsWith("base.py") ? mod : body);
      return { status: 0 };
    };
    const out = kit.ensureConvertScript(manifest, root, { exec: () => ({ status: 3 }), curlRun });
    expect(out.status).toBe("downloaded");
    expect(urls).toEqual([
      "https://raw.githubusercontent.com/ggml-org/llama.cpp/b12230/convert_lora_to_gguf.py",
      "https://raw.githubusercontent.com/ggml-org/llama.cpp/b12230/conversion/base.py",
    ]);
    expect(existsSync(path.join(root, "training", "tools", "conversion", "base.py"))).toBe(true);
  });
});

describe("converter modules of an older tag are removed", () => {
  it("pruneStaleModules deletes unlisted files in conversion/ and gguf-py/gguf/ and nothing else", () => {
    const tools = path.join(tmp, "tools");
    const put = (rel: string, text = "x") => {
      mkdirSync(path.dirname(path.join(tools, rel)), { recursive: true });
      writeFileSync(path.join(tools, rel), text);
    };
    put("conversion/keep.py");
    put("conversion/old_model.py");
    put("conversion/__pycache__/old.cpython-314.pyc");
    put("gguf-py/gguf/keep.py");
    put("gguf-py/gguf/gone.py");
    put("convert_lora_to_gguf.py");
    put("notes.txt");
    const removed = kit.pruneStaleModules(tools, {
      "conversion/keep.py": "x",
      "gguf-py/gguf/keep.py": "x",
    });
    expect(
      removed.map((f: string) => path.relative(tools, f).split(path.sep).join("/")).sort(),
    ).toEqual(["conversion/old_model.py", "gguf-py/gguf/gone.py"]);
    expect(existsSync(path.join(tools, "conversion", "keep.py"))).toBe(true);
    expect(existsSync(path.join(tools, "convert_lora_to_gguf.py"))).toBe(true);
    expect(existsSync(path.join(tools, "notes.txt"))).toBe(true);
    expect(existsSync(path.join(tools, "conversion", "__pycache__", "old.cpython-314.pyc"))).toBe(
      true,
    );
  });

  it("ensureConvertSiblings prunes in the kept case too, so a moved pin cannot leave the kernel refusing the run", () => {
    const root = path.join(tmp, "friday");
    const tools = path.join(root, "training", "tools");
    mkdirSync(path.join(tools, "conversion"), { recursive: true });
    writeFileSync(path.join(tools, "conversion", "keep.py"), "ok");
    writeFileSync(path.join(tools, "conversion", "stale.py"), "old");
    const manifest = {
      ggufConvert: {
        script: "training/tools/convert_lora_to_gguf.py",
        tag: "b1",
        siblings: { "conversion/keep.py": sha("ok") },
      },
    };
    expect(kit.ensureConvertSiblings(manifest, root, {}).status).toBe("kept");
    expect(existsSync(path.join(tools, "conversion", "stale.py"))).toBe(false);
    expect(existsSync(path.join(tools, "conversion", "keep.py"))).toBe(true);
  });
});

describe("standalone Python of the lock minor: real version, newest patch, atomic place", () => {
  const rootDir = path.join(tmp, "x");
  const minor = "3.14";
  const spec = (version: string) => ({
    version,
    file: `cpython-${version}.tar.gz`,
    url: "https://e.invalid/py.tar.gz",
    sha256: "f".repeat(64),
    bytes: 1,
  });
  const base = (root: string, extra: Deps = {}) => {
    const calls: Step[] = [];
    const renames: string[][] = [];
    const removed: string[] = [];
    const standalone = path.join(root, "runtime", "FRIDAY_Python314", "python", "python.exe");
    const deps: Deps = {
      minor,
      standaloneMinor: "3.15",
      env: {},
      platform: "win32",
      uv: "",
      exists: (f: string) => f === standalone,
      mkdir: () => {},
      rename: (a: string, b: string) => renames.push([a, b]),
      removeTree: (p: string) => removed.push(p),
      exec: (label: string, args: string[]) => (calls.push({ label, args }), { status: 0 }),
      ...extra,
    };
    return { deps, calls, renames, removed, standalone };
  };

  it("the same patch as the newest is reused silently: nothing is downloaded or unpacked", () => {
    const { deps, calls, standalone } = base(rootDir, {
      readPyVersion: () => "3.14.2",
      spec: spec("3.14.2"),
    });
    const found = kit.findPython(rootDir, deps);
    expect(found.path).toBe(standalone);
    expect(calls).toEqual([]);
  });

  it("an older patch is replaced: unpacked beside the folder, started, then renamed into place; the archive goes", () => {
    const root = rootDir;
    let staged = false;
    const { deps, calls, renames, removed } = base(root, {
      spec: spec("3.14.5"),
      readPyVersion: (p: string) => (p.includes(".new") ? (staged ? "3.14.5" : "") : "3.14.2"),
      exec: (label: string, args: string[]) => {
        if (/unpack/.test(label)) staged = true;
        calls.push({ label, args });
        return { status: 0 };
      },
    });
    const found = kit.findPython(root, deps);
    expect(found.via).toMatch(/updated/);
    expect(calls.map((c) => c.label.replace(/FRIDAY Python [\d.]+ /, ""))).toEqual([
      "download",
      "unpack",
    ]);
    const dest = path.join(root, "runtime", "FRIDAY_Python314");
    expect(calls[1]!.args).toContain(`${dest}.new`);
    expect(renames).toEqual([[`${dest}.new`, dest]]);
    expect(removed).toContain(path.join(root, "runtime", "downloads", "cpython-3.14.5.tar.gz"));
  });

  it("an interpreter that does not start (an interrupted unpack) is replaced, not accepted forever", () => {
    const { deps, calls } = base(rootDir, {
      spec: spec("3.14.5"),
      readPyVersion: (p: string) => (p.includes(".new") ? "3.14.5" : ""),
    });
    const found = kit.findPython(rootDir, deps);
    expect(found).not.toBeNull();
    expect(calls.map((c) => c.label)).toEqual(
      expect.arrayContaining([expect.stringMatching(/download/), expect.stringMatching(/unpack/)]),
    );
  });

  it("a staged interpreter that does not start leaves the existing folder untouched", () => {
    const { deps, renames, removed } = base(rootDir, {
      spec: spec("3.14.5"),
      readPyVersion: () => "",
    });
    expect(kit.findPython(rootDir, deps)).toBeNull();
    expect(renames).toEqual([]);
    expect(removed).not.toContain(path.join(rootDir, "runtime", "FRIDAY_Python314"));
  });

  it("the newest patch of the minor is looked up even when the PC has one, but only for FRIDAY's own lock-minor Python", async () => {
    const asked: string[] = [];
    const specs = await kit.resolveMissingPythons("D:\\F", ["3.14", "3.13", "3.12"], {
      findPython: (m: string) =>
        m === "3.14"
          ? { path: "p", via: "FRIDAY Python", own: true }
          : m === "3.13"
            ? { path: "q", via: "uv" }
            : null,
      resolve: async (m: string) => (asked.push(m), { spec: { version: `${m}.9` }, notice: null }),
    });
    expect(asked).toEqual(["3.14", "3.12"]);
    expect(Object.keys(specs)).toEqual(["3.14", "3.12"]);
  });
});

describe("version helpers", () => {
  it("isNewer is a real compare, not text order", () => {
    expect(kit.isNewer("0.9.10", "0.9.5")).toBe(true);
    expect(kit.isNewer("0.9.5", "0.9.10")).toBe(false);
    expect(kit.isNewer("2.16.0+cu132", "2.15.0+cu132")).toBe(true);
    expect(kit.isNewer("2.15.0+cu132", "2.15.0+cu132")).toBe(false);
  });
  it("without an injected probe nothing starts a process on a test machine", () => {
    expect(kit.pythonVersionOf("/nope", { exec: () => ({}) })).toBe("");
    expect(kit.packageVersionOf("/nope", "x", { exists: () => true })).toBe("");
  });
});
