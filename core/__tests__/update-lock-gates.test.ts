/**
 * system/update.lock is honoured by every writer of the folder: the build stops while another update holds it (the
 * build an update itself runs is let through by naming the holder), and the wizard Setup refuses with exit code 2 unless
 * the lock is a hand-over to it, is stale, or Setup is the silent --updated run the lock holder started.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
type Any = any;
const pipeline = require_("../../scripts/build-pipeline.cjs") as Any;
const record = require_("../../electron/update-record.cjs") as Any;

let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-lockgate-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("the build honours the update lock", () => {
  it("goes on with no lock, refuses a held one, lets its own update through, and ignores a stale one", () => {
    expect(pipeline.updateLockGate(root, {})).toEqual({ ok: true });
    const lock = record.acquireUpdateLock(root, "cmd", { heartbeat: false });
    expect(lock.ok).toBe(true);
    try {
      const refused = pipeline.updateLockGate(root, {});
      expect(refused.ok).toBe(false);
      expect(refused.message).toMatch(/Another FRIDAY update is running \(cmd/);
      expect(refused.message).toMatch(/Nothing was changed/);
      expect(
        pipeline.updateLockGate(root, { FRIDAY_UPDATE_LOCK_PID: String(process.pid) }),
      ).toEqual({
        ok: true,
      });
      expect(pipeline.updateLockGate(root, { FRIDAY_UPDATE_LOCK_PID: "1" }).ok).toBe(false);
    } finally {
      lock.release();
    }
    // A lock whose heartbeat stopped long ago is taken over by the lock module, so the build is not blocked by it.
    const file = record.lockFile(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ pid: 2 ** 22 + 1, who: "cmd", token: "x", startedAt: 1, heartbeatAt: 1 }),
    );
    expect(pipeline.updateLockGate(root, {})).toEqual({ ok: true });
  });

  it("a running journal with no live lock refuses the build with the exact command and changes nothing", () => {
    const journal = path.join(root, "updates", "source-apply.journal.json");
    fs.mkdirSync(path.dirname(journal), { recursive: true });
    const write = (state: string, v = 1) =>
      fs.writeFileSync(
        journal,
        JSON.stringify({ v, id: "abc", state, steps: [{ name: "swap", status: "running" }] }),
      );
    write("running");
    const before = fs.readFileSync(journal, "utf8");
    const refused = pipeline.updateLockGate(root, {});
    expect(refused.ok).toBe(false);
    expect(refused.message).toBe(
      "An earlier update stopped in the middle (power cut or closed window). Run npm run update:root again (it puts it back or finishes it), then build. Nothing was changed.",
    );
    expect(fs.readFileSync(journal, "utf8")).toBe(before);
    // A stale lock (dead owner) is no live lock: the journal still refuses.
    const file = record.lockFile(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ pid: 2 ** 22 + 1, who: "cmd", token: "x", startedAt: 1, heartbeatAt: 1 }),
    );
    expect(pipeline.updateLockGate(root, {}).ok).toBe(false);
    fs.rmSync(file);
    // Finished journals, an unreadable one and one of another version never refuse.
    for (const state of ["done", "rolled-back", "failed"]) {
      write(state);
      expect(pipeline.updateLockGate(root, {})).toEqual({ ok: true });
    }
    fs.writeFileSync(journal, "{ not json");
    expect(pipeline.updateLockGate(root, {})).toEqual({ ok: true });
    write("running", 999);
    expect(pipeline.updateLockGate(root, {})).toEqual({ ok: true });
  });

  it("while the update lock is held the held rules apply, journal or not (the update's own build goes on)", () => {
    const journal = path.join(root, "updates", "source-apply.journal.json");
    fs.mkdirSync(path.dirname(journal), { recursive: true });
    fs.writeFileSync(journal, JSON.stringify({ v: 1, id: "abc", state: "running", steps: [] }));
    const lock = record.acquireUpdateLock(root, "cmd", { heartbeat: false });
    expect(lock.ok).toBe(true);
    try {
      expect(pipeline.updateLockGate(root, {}).message).toMatch(/Another FRIDAY update is running/);
      expect(
        pipeline.updateLockGate(root, { FRIDAY_UPDATE_LOCK_PID: String(process.pid) }),
      ).toEqual({ ok: true });
    } finally {
      lock.release();
    }
  });

  it("the update's own build is told the holder", () => {
    const engine = fs.readFileSync(
      path.resolve(__dirname, "../../scripts/update-root.cjs"),
      "utf8",
    );
    expect(engine).toMatch(/FRIDAY_UPDATE_LOCK_PID: String\(process\.pid\)/);
    const build = fs.readFileSync(
      path.resolve(__dirname, "../../scripts/build-pipeline.cjs"),
      "utf8",
    );
    expect(build).toMatch(/const gate = updateLockGate\(\);[\s\S]{0,200}leave\(2\)/);
  });
});

describe("the installer honours the update lock", () => {
  const nsh = fs
    .readFileSync(path.resolve(__dirname, "../../installer/build/installer.nsh"), "utf8")
    .replace(/\r\n/g, "\n");
  const gate = /Function FridayUpdateLockGate\n([\s\S]*?)\nFunctionEnd/.exec(nsh)?.[1] ?? "";

  it("checks the lock before the program folder is chosen, and only reads it", () => {
    expect(gate).toContain("system\\update.lock");
    expect(nsh).toMatch(
      /Call FridayUpdateLockGate\n\s+StrCpy \$INSTDIR "\$FridayRoot\\\$\{FRIDAY_APP_DIR\}"/,
    );
    expect(gate).not.toMatch(/Delete |RMDir|FileWrite/);
  });

  it("goes on for a hand-over, a stale lock and the silent updater, and otherwise stops with exit code 2", () => {
    expect(gate).toContain('w ":{"'); // the hand-over is the only object inside the lock
    expect(gate).toContain("6000000000"); // ten minutes in 100 ns steps
    expect(gate).toMatch(/\$FridayIsUpdate == "1"/);
    expect(gate).toMatch(/SetErrorLevel 2\n\s+Call FridayDropEmptyFolders\n\s+Abort/);
    expect(gate).toMatch(/MessageBox MB_ICONSTOP[^\n]*\/SD IDOK/);
  });

  it("is plain ASCII", () => {
    expect(/^[\x00-\x7f]*$/.test(gate)).toBe(true);
  });
});
