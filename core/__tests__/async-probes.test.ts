import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const reg = require_("../../electron/registry-read.cjs");
const lib = require_("../../electron/local-library.cjs");
const sources = require_("../../electron/local-sources.cjs");
const catalog = require_("../../electron/installer-catalog.cjs");

type Cb = (e: Error | null, out: string, err: string) => void;
const regExec =
  (values: Record<string, string>) => (_cmd: string, args: string[], _o: unknown, cb: Cb) => {
    const name = args[3] as string;
    if (name in values) cb(null, `\r\n    ${name}    REG_SZ    ${values[name]}\r\n`, "");
    else cb(new Error("not found"), "", "");
  };

describe("registry reads and version probes are asynchronous", () => {
  it("reads one registry string through an injected exec, and gives null on Linux, on a miss and on a throw", async () => {
    reg.clearRegistryCache();
    const exec = regExec({ InstallSourceDir: "C:\\Builds\\FRIDAY" });
    expect(
      await reg.readRegistryStringAsync("HKCU\\Software\\FRIDAY", "InstallSourceDir", {
        platform: "win32",
        exec,
      }),
    ).toBe("C:\\Builds\\FRIDAY");
    expect(
      await reg.readRegistryStringAsync("HKCU\\Software\\FRIDAY", "Missing", {
        platform: "win32",
        exec,
      }),
    ).toBeNull();
    expect(await reg.readRegistryStringAsync("k", "n", { platform: "linux", exec })).toBeNull();
    expect(
      await reg.readRegistryStringAsync("k2", "n2", {
        platform: "win32",
        exec: () => {
          throw new Error("spawn failed");
        },
      }),
    ).toBeNull();
  });

  it("the sync peek never spawns on the calling thread and answers from the cache", async () => {
    reg.clearRegistryCache();
    let calls = 0;
    const exec = (...a: [string, string[], unknown, Cb]) => {
      calls++;
      setImmediate(() => regExec({ DataMoveNote: "moving" })(...a));
    };
    expect(
      reg.peekRegistryString("HKCU\\Software\\FRIDAY", "DataMoveNote", { platform: "win32", exec }),
    ).toBeNull();
    await new Promise((r) => setImmediate(r));
    expect(
      reg.peekRegistryString("HKCU\\Software\\FRIDAY", "DataMoveNote", { platform: "win32", exec }),
    ).toBe("moving");
    expect(calls).toBe(1);
  });

  it("the async catalog and source readers keep the injected-reader contract", async () => {
    expect(
      await catalog.dataMoveStateOfAsync({
        readRegistry: (_k: string, n: string) => (n === "DataMoveNote" ? "stopped" : null),
      }),
    ).toEqual({ note: "stopped", from: "" });
    expect(await catalog.dataMoveStateOfAsync({ readRegistry: () => null })).toBeNull();
    expect(await catalog.readRegistryStringAsync("k", "n", { platform: "linux" })).toBeNull();
    expect(
      await sources.discoverLocalBundlesAsync("/nonexistent-root", {
        readRegistry: () => null,
        useLocalBuilds: false,
      }),
    ).toEqual([]);
  });

  it("ollama --version is read through execFile (stdout, or stderr on a non-zero exit)", async () => {
    const ok = await lib.readOllamaVersion("ollama", {
      exec: (_c: string, _a: string[], _o: unknown, cb: Cb) =>
        cb(null, "ollama version is 0.12.3\n", ""),
    });
    expect(ok).toBe("0.12.3");
    const warn = await lib.readOllamaVersion("ollama", {
      exec: (_c: string, _a: string[], _o: unknown, cb: Cb) =>
        cb(
          Object.assign(new Error("x"), { code: 1 }),
          "",
          "ollama version is 0.5.1\nWarning: could not connect to a running Ollama instance\n",
        ),
    });
    expect(warn).toBe("0.5.1");
    const found = await lib.findInstalledOllamaAsync({
      env: { PATH: "/opt/bin" },
      exists: (f: string) => f.endsWith("ollama") || f.endsWith("ollama.exe"),
      exec: (_c: string, _a: string[], _o: unknown, cb: Cb) =>
        cb(null, "ollama version is 0.9.0", ""),
    });
    expect(found?.version).toBe("0.9.0");
    expect(lib.findInstalledOllama({ env: { PATH: "" }, exists: () => false })).toBeNull();
  });
});
