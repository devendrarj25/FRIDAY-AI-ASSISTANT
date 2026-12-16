import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..");

type Run = { status: number; tail: string };
const pack = require_(path.join(ROOT, "scripts/electron-pack.cjs")) as {
  SEVENZIP_FAILED_EXIT: number;
  RETRY_COMPRESSION_LEVEL: number;
  isSevenZipEncoderFailure: (text: string) => boolean;
  createTail: (limit?: number) => ((chunk: string) => void) & { text: () => string };
  packWithRetry: (options: {
    run: (env: Record<string, string | undefined>) => Promise<Run>;
    env?: Record<string, string | undefined>;
    log?: (text: string) => void;
  }) => Promise<number>;
};
const pipeline = require_(path.join(ROOT, "scripts/build-pipeline.cjs")) as {
  runNode: (
    script: string,
    args: string[],
    root: string,
    deps: { run: () => { status: number } },
  ) => { notice: boolean };
  failedNext: (phase: { name: string; detail?: string }) => string;
  readySummary: (...args: unknown[]) => string[];
  parseArgs: (argv: string[]) => unknown;
};

const SEVENZIP_TEXT =
  "System ERROR:\nInternal Error: The failure in hardware (RAM or CPU), OS or program";
const FAIL_7Z: Run = { status: 1, tail: `  • packaging\n${SEVENZIP_TEXT}\n` };

/** A scripted packer: returns the given runs in order and records the environment each one got. */
function scripted(runs: Run[]) {
  const seen: Array<Record<string, string | undefined>> = [];
  const run = async (env: Record<string, string | undefined>) => {
    seen.push(env);
    return runs[Math.min(seen.length - 1, runs.length - 1)] as Run;
  };
  return { run, seen };
}

describe("7-Zip encoder failure while packing", () => {
  it("recognises 7-Zip's own messages and nothing else", () => {
    expect(pack.isSevenZipEncoderFailure(SEVENZIP_TEXT)).toBe(true);
    expect(pack.isSevenZipEncoderFailure("ERROR: Can't allocate required memory")).toBe(true);
    expect(pack.isSevenZipEncoderFailure("EBUSY: resource busy or locked, unlink x.exe")).toBe(
      false,
    );
    expect(pack.isSevenZipEncoderFailure("EPERM: operation not permitted")).toBe(false);
    expect(pack.isSevenZipEncoderFailure("")).toBe(false);
  });

  it("retries once at a level without the multithreaded match finder and then succeeds", async () => {
    const { run, seen } = scripted([FAIL_7Z, { status: 0, tail: "" }]);
    const lines: string[] = [];
    const status = await pack.packWithRetry({ run, env: { KEEP: "1" }, log: (t) => lines.push(t) });
    expect(status).toBe(0);
    expect(seen).toHaveLength(2);
    expect(pack.RETRY_COMPRESSION_LEVEL).toBeLessThanOrEqual(3);
    expect(seen[0]?.["ELECTRON_BUILDER_COMPRESSION_LEVEL"]).toBeUndefined();
    expect(seen[1]?.["ELECTRON_BUILDER_COMPRESSION_LEVEL"]).toBe("3");
    expect(seen[1]?.["KEEP"]).toBe("1");
    expect(lines.join("\n")).toContain("NOTICE 7-Zip stopped");
    expect(lines.join("\n")).toContain("7z level 3");
  });

  it("ends with the 7-Zip exit when the retry fails the same way", async () => {
    const { run, seen } = scripted([FAIL_7Z, FAIL_7Z]);
    const status = await pack.packWithRetry({ run, env: {}, log: () => undefined });
    expect(status).toBe(pack.SEVENZIP_FAILED_EXIT);
    expect(pack.SEVENZIP_FAILED_EXIT).toBe(75);
    expect(seen).toHaveLength(2);
  });

  it("passes on the status of a different failure of the retry", async () => {
    const { run } = scripted([FAIL_7Z, { status: 3, tail: "EPERM: operation not permitted" }]);
    expect(await pack.packWithRetry({ run, env: {}, log: () => undefined })).toBe(3);
  });

  it("does not retry a failure that is not 7-Zip's and passes the status through", async () => {
    const { run, seen } = scripted([{ status: 2, tail: "EBUSY: resource busy or locked" }]);
    expect(await pack.packWithRetry({ run, env: {}, log: () => undefined })).toBe(2);
    expect(seen).toHaveLength(1);
  });

  it("returns 0 after one run when packing works", async () => {
    const { run, seen } = scripted([{ status: 0, tail: "" }]);
    expect(await pack.packWithRetry({ run, env: {}, log: () => undefined })).toBe(0);
    expect(seen).toHaveLength(1);
  });

  it.each([
    ["a level of 2 set by the caller", { ELECTRON_BUILDER_COMPRESSION_LEVEL: "2" }],
    ["a level of 0 set by the caller", { ELECTRON_BUILDER_COMPRESSION_LEVEL: "0" }],
    ["FRIDAY_PACK_RETRY=0", { FRIDAY_PACK_RETRY: "0" }],
  ])("does not retry with %s", async (_name, env) => {
    const { run, seen } = scripted([FAIL_7Z, { status: 0, tail: "" }]);
    const lines: string[] = [];
    const status = await pack.packWithRetry({ run, env, log: (t) => lines.push(t) });
    expect(status).toBe(pack.SEVENZIP_FAILED_EXIT);
    expect(seen).toHaveLength(1);
    expect(lines).toEqual([]);
  });

  it("retries when the caller's level is above 3", async () => {
    const { run, seen } = scripted([FAIL_7Z, { status: 0, tail: "" }]);
    const env = { ELECTRON_BUILDER_COMPRESSION_LEVEL: "9" };
    expect(await pack.packWithRetry({ run, env, log: () => undefined })).toBe(0);
    expect(seen[1]?.["ELECTRON_BUILDER_COMPRESSION_LEVEL"]).toBe("3");
  });

  it("keeps only the last characters of the child output", () => {
    const tail = pack.createTail(10);
    tail("0123456789");
    tail("abcde");
    expect(tail.text()).toBe("56789abcde");
    const small = pack.createTail(10);
    small("abc");
    expect(small.text()).toBe("abc");
  });
});

describe("the build names the 7-Zip failure", () => {
  const root = ROOT;

  it("turns exit 75 of the pack script into its own message and leaves other codes plain", () => {
    expect(() =>
      pipeline.runNode("scripts/electron-pack.cjs", [], root, { run: () => ({ status: 75 }) }),
    ).toThrow(/failed \(75\): 7-Zip's compressor stopped/);
    expect(() =>
      pipeline.runNode("scripts/electron-pack.cjs", [], root, { run: () => ({ status: 1 }) }),
    ).toThrow(/^scripts\/electron-pack\.cjs failed \(1\)$/);
  });

  it("gives the package phase its 7-Zip next step only for that cause", () => {
    const sevenZip = pipeline.failedNext({
      name: "package",
      detail:
        "scripts/electron-pack.cjs failed (75): 7-Zip's compressor stopped with its own internal error",
    });
    expect(sevenZip).toContain("Memory Diagnostic");
    expect(sevenZip).toContain("build:win");
    expect(sevenZip).not.toContain("antivirus");
    expect(
      pipeline.failedNext({ name: "package", detail: "scripts/electron-pack.cjs failed (1)" }),
    ).toContain("antivirus exclusion");
    expect(pipeline.failedNext({ name: "unknown-phase" })).toBe("");
  });

  it("prints that next step under the failed package phase in the closing table", () => {
    const lines = pipeline.readySummary(
      pipeline.parseArgs(["node", "x", "--caller", "cmd"]),
      {
        ok: false,
        phases: [
          {
            name: "package",
            status: "failed",
            detail:
              "scripts/electron-pack.cjs failed (75): 7-Zip's compressor stopped with its own internal error",
          },
        ],
        notices: [],
      },
      ROOT,
      { readdirSync: () => [], statSync: () => ({ size: 0 }), existsSync: () => false },
      {
        env: { FRIDAY_COLUMNS: "120" },
        hash: () => "0123456789abcdef".repeat(4),
        dirSize: () => 0,
      },
    );
    const text = lines.join(" ").replace(/\s+/g, " ");
    expect(text).toContain("Next: 7-Zip stopped with its own internal error");
  });
});
