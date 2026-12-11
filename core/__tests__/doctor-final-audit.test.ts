/**
 * Doctor final audit (D01, D02, D08, D10, D12, D16): the by-hand advice names the row's page and mentions a restart only on
 * Windows, a lock held by FRIDAY is told apart from a scan and a plain permission error, an all-down reach map reads as
 * offline, a crash leaves a not-ready record, and a voice item that is not planned says why. Unverified on Windows.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const engine = require_("../../scripts/doctor-fix.cjs");

describe("D01 by-hand advice", () => {
  const row = {
    id: "ollama-running",
    phase: "services",
    blocker: true,
    ok: false,
    url: "https://www.electronjs.org/docs",
  };
  it("names the row page and says restart Windows only on Windows", () => {
    const win = engine.afterAttemptNext(null, { platform: "win32" }, [], row);
    expect(win).toContain("https://www.electronjs.org/docs");
    expect(win).toContain("restart Windows");
    const linux = engine.afterAttemptNext(null, { platform: "linux" }, [], row);
    expect(linux).toContain("by hand from its official page");
    expect(linux).not.toContain("restart Windows");
  });
});

describe("D08 failure kinds", () => {
  it("separates a running FRIDAY, a scan and a plain permission error", () => {
    expect(
      engine.failureKind("EBUSY: resource busy, rename release\\win-unpacked\\FRIDAY.exe"),
    ).toBe("busy");
    expect(engine.failureKind("EBUSY: resource busy or locked, rename")).toBe("av");
    expect(engine.failureKind("operation did not complete: quarantined by virus scan")).toBe("av");
    expect(engine.failureKind("EACCES: permission denied, mkdir 'C:\\x'")).toBe("perm");
    expect(engine.failureKind("The operation was canceled by the user")).toBe("uac");
    expect(engine.failureKind("ENOENT")).toBe("");
  });
});

describe("D02 offline detection", () => {
  it("is offline only when every probed host is down", () => {
    const down = () => ({
      "github.com": { state: "down" },
      "pypi.org": { state: "down" },
      "registry.npmjs.org": { state: "down" },
      "huggingface.co": { state: "down" },
    });
    expect(engine.allHostsDown(down)).toBe(true);
    expect(engine.allHostsDown(() => ({ ...down(), "pypi.org": { state: "up" } }))).toBe(false);
    expect(engine.allHostsDown(() => ({}))).toBe(false);
    expect(
      engine.allHostsDown(() => {
        throw new Error("x");
      }),
    ).toBe(false);
    expect(engine.allHostsDown(undefined)).toBe(false);
  });
});

describe("D12 voice rows", () => {
  it("an offline PC says not planned now, not NOT in the setup plan", () => {
    const src = readFileSync(path.join(__dirname, "../../scripts/voice-stack.cjs"), "utf8");
    expect(src).toContain("is not planned now");
  });
});

describe("D16 crash record", () => {
  it("a crashing step leaves a not-ready readiness record", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "friday-doctor-crash-"));
    try {
      const doctor = require_("../../scripts/doctor.cjs");
      const readiness = require_("../../scripts/setup-readiness.cjs");
      const env: Record<string, string> = { FRIDAY_ROOT: root, FRIDAY_DOCTOR_ONCE: "1" };
      await expect(
        doctor.runCommand(["--once"], env, {
          root,
          log: () => {},
          steps: {
            [Symbol.iterator]() {
              throw new Error("boom");
            },
          },
        }),
      ).rejects.toThrow();
      const record = JSON.parse(
        readFileSync(path.join(root, "runtime", readiness.FILE_NAME), "utf8"),
      );
      expect(record.ready).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
