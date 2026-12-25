/**
 * The packs that once only reached the kernel (apps, input, screen, Android, Bluetooth, casting) and the packs added
 * for flagged gaps (ffmpeg, vault, port check, git commit/push/merge, reminders, clipboard history, cookie dump) keep
 * their old ids as aliases of toolkit actions. Through the real runtime (electron/tools.cjs) a kernel-backed alias
 * sends the exact kernel tool name and arguments to the kernel it is given, and the others run on their old samples.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { aliasIndex, loadToolkits } from "./helpers/toolkit-catalog";

const ROOT = path.resolve(__dirname, "../..");
const require_ = createRequire(import.meta.url);

type Roots = { appRoot: string; workspaceRoot: string };
type Kernel = (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
type Result = {
  ok: boolean;
  value?: Record<string, unknown>;
  error?: string;
  needsKernel?: boolean;
  kernelTool?: string;
  toolkitId?: string;
  action?: string;
  [key: string]: unknown;
};
const tools = require_(path.join(ROOT, "electron/tools.cjs")) as {
  invoke: (
    roots: Roots,
    id: string,
    input: Record<string, unknown>,
    ctx: { allowDisabled?: boolean; kernel?: Kernel },
  ) => Promise<Result>;
};

/** Each former kernel-only id, the kernel tool it must reach, and a sample that names no real app or device. */
const WAS_STUBBED: [string, string, Record<string, unknown>][] = [
  ["tools/applications/app-focus", "app.focus", { title: "FRIDAY probe window" }],
  ["tools/applications/app-close", "app.close", { title: "FRIDAY probe window" }],
  ["tools/system/window-list", "app.list_windows", {}],
  ["tools/automation/input-click", "input.click", { x: 1, y: 2 }],
  ["tools/automation/input-hotkey", "input.hotkey", { keys: ["ctrl", "s"] }],
  ["tools/automation/input-type", "input.type", { text: "hello" }],
  ["tools/system/screen-read-text", "screen.read_text", { lang: "eng" }],
  ["tools/devices/android/android-list", "android.list", {}],
  ["tools/devices/android/android-open-app", "android.open_app", { app: "com.example.probe" }],
  [
    "tools/devices/android/android-transfer",
    "android.transfer",
    { direction: "pull", local: "a.jpg", remote: "/sdcard/a.jpg" },
  ],
  ["tools/devices/android/android-mirror", "android.mirror", { serial: "probe" }],
  ["tools/devices/bluetooth/bluetooth-list", "bluetooth.list", {}],
  ["tools/devices/bluetooth/bluetooth-scan", "bluetooth.scan", { seconds: 0.2 }],
  ["tools/devices/bluetooth/bluetooth-media", "bluetooth.media", { command: "pause" }],
  [
    "tools/devices/bluetooth/bluetooth-send-file",
    "bluetooth.send_file",
    { path: "a.jpg", device: "probe" },
  ],
  ["tools/devices/network/network-discover", "network.discover", { kind: "mdns", seconds: 0.2 }],
  [
    "tools/devices/network/network-cast",
    "network.cast",
    { controlUrl: "http://192.0.2.1/control" },
  ],
];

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

/** A stand-in kernel that records what it was asked to run. */
function fakeKernel() {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const kernel: Kernel = async (name, args) => {
    calls.push({ name, args });
    return { ok: true, ran: name };
  };
  return { calls, kernel };
}

describe("former kernel-only and flagged tool ids", () => {
  it("never samples app-launch with an application name (a Windows run would open a real window)", () => {
    // `cmd /c start "" <name>` opens a window even for a name that does not
    // exist; it then sits in front of the real desktop and a test that reads
    // the foreground title (or any other live desktop state) sees it.
    for (const file of ["stubbed-tools.test.ts", "tools-catalog.test.ts"]) {
      const source = fs.readFileSync(path.join(import.meta.dirname, file), "utf8");
      expect(source, file).not.toMatch(/app-launch"\s*:\s*\{\s*app\s*:/);
      expect(source, file).not.toMatch(/app-launch",\s*"app\.launch",\s*\{\s*app\s*:/);
    }
  });

  it("maps every former kernel-only id onto a kernel-backed toolkit action that is off or read-only", () => {
    const index = aliasIndex(loadToolkits());
    for (const [legacy, kernelTool] of [
      ...WAS_STUBBED,
      ["tools/applications/app-launch", "app.launch"] as const,
    ]) {
      const hit = index.get(legacy);
      expect(hit, legacy).toBeDefined();
      const { toolkit, alias } = hit!;
      const names = alias.action
        ? [alias.action]
        : Object.values(alias.presetByInput!.map).map((target) =>
            typeof target === "string" ? target : target.action,
          );
      for (const name of names) {
        const action = toolkit.manifest.actions[name]!;
        expect(action.kernelTool, legacy).toBe(kernelTool);
        expect(fs.existsSync(path.join(toolkit.dir, "index.cjs")), legacy).toBe(true);
        // Listing or scanning is read-only and on; anything that acts on the PC or a device is off and asks.
        if (action.risk === "safe") expect(action.default, legacy).toBe("on");
        else expect(action.default, legacy).toBe("off");
      }
    }
  });

  it("sends the exact kernel tool and arguments for each old id, and nothing without a kernel", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-stubbed-kernel-"));
    const roots = { appRoot: ROOT, workspaceRoot: tmp };
    try {
      for (const [legacy, kernelTool, sample] of WAS_STUBBED) {
        const { calls, kernel } = fakeKernel();
        const ran = await tools.invoke(roots, legacy, sample, { allowDisabled: true, kernel });
        expect(ran.ok, `${legacy}: ${ran.error}`).toBe(true);
        expect(calls, legacy).toEqual([{ name: kernelTool, args: sample }]);
        const offline = await tools.invoke(roots, legacy, sample, { allowDisabled: true });
        expect(offline, legacy).toMatchObject({ ok: false, needsKernel: true, kernelTool });
      }
      // The old Android sample put the gesture in `action`; the kernel still reads it there.
      const { calls, kernel } = fakeKernel();
      const tap = await tools.invoke(
        roots,
        "tools/devices/android/android-input",
        { action: "tap", x: 3, y: 4 },
        { allowDisabled: true, kernel },
      );
      expect(tap.ok, tap.error).toBe(true);
      expect(calls).toEqual([{ name: "android.input", args: { action: "tap", x: 3, y: 4 } }]);
      // A rename is a kernel move inside the same folder; a name with a folder in it is refused before the kernel.
      const renamed = fakeKernel();
      const moved = await tools.invoke(
        roots,
        "tools/filesystem/file-rename",
        { path: "notes/a.txt", name: "b.txt" },
        { allowDisabled: true, kernel: renamed.kernel },
      );
      expect(moved.ok, moved.error).toBe(true);
      expect(renamed.calls).toEqual([
        { name: "fs.move", args: { from: "notes/a.txt", to: "notes/b.txt" } },
      ]);
      const escape = fakeKernel();
      const refused = await tools.invoke(
        roots,
        "tools/filesystem/file-rename",
        { path: "a.txt", name: "../b.txt" },
        { allowDisabled: true, kernel: escape.kernel },
      );
      expect(refused.ok).toBe(false);
      expect(escape.calls).toEqual([]);
      // Missing required input is refused before the kernel is asked.
      const empty = fakeKernel();
      const bad = await tools.invoke(
        roots,
        "tools/applications/app-launch",
        {},
        { allowDisabled: true, kernel: empty.kernel },
      );
      expect(bad.ok).toBe(false);
      expect(empty.calls).toEqual([]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("runs the flagged packs on their old samples through their aliases", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-stubbed-tools-"));
    const roots = { appRoot: ROOT, workspaceRoot: tmp };
    const call = (id: string, input: Record<string, unknown>, at: Roots = roots) =>
      runBounded(id, () => tools.invoke(at, id, input, { allowDisabled: true }), 45_000);
    try {
      const samples: [string, Record<string, unknown>][] = [
        ["tools/media/ffmpeg-transcode", { input: "a.wav", output: "a.mp3", probe: true }],
        ["tools/system/credential-vault", { action: "set", id: "probe", value: "secret-probe" }],
        ["tools/network/port-scan", { host: "127.0.0.1", ports: [1], timeoutMs: 200 }],
        ["tools/developer/git-commit", { message: "probe", probe: true }],
        ["tools/developer/git-push", { branch: "feature/probe", probe: true }],
        ["tools/developer/git-merge", { branch: "feature/probe", probe: true }],
        ["tools/time/reminder-engine", { action: "add", text: "pay GST in 2 days" }],
        ["tools/system/clipboard-history", { action: "capture", text: "clipboard-probe" }],
        ["tools/browser/cookie-dump", { domain: "example.com" }],
      ];
      for (const [id, input] of samples) {
        const result = await call(id, input);
        expect(result, id).toBeTruthy();
        expect(String(result.error || ""), id).not.toMatch(/Bad input|not found|Pick one/);
      }
      const saved = await call("tools/system/credential-vault", {
        action: "set",
        id: "probe2",
        value: "secret-two",
      });
      expect(JSON.stringify(saved)).not.toContain("secret-two");
      const vault = await call("tools/system/credential-vault", { action: "list" });
      expect(vault.ok, vault.error).toBe(true);
      expect(vault.action).toBe("list_ids");
      expect(vault.value?.["ids"]).toEqual(expect.arrayContaining(["probe", "probe2"]));
      const reminder = await call("tools/time/reminder-engine", { action: "list" });
      expect(reminder.ok, reminder.error).toBe(true);
      expect(Number(reminder.value?.["count"])).toBeGreaterThan(0);
      const clip = await call("tools/system/clipboard-history", { action: "list" });
      expect((clip.value?.["items"] as { text: string }[])[0]?.text).toBe("clipboard-probe");
      const ports = await call("tools/network/port-scan", {
        host: "127.0.0.1",
        ports: [1],
        timeoutMs: 200,
      });
      expect(ports.ok, ports.error).toBe(true);
      expect(ports.value?.["scanned"]).toBe(1);
      const main = await call("tools/developer/git-push", { branch: "main" });
      expect(main.ok).toBe(false);
      expect(String(main.error)).toMatch(/main or master is refused/);

      let ffmpegOnPath = false;
      try {
        execFileSync(process.platform === "win32" ? "where" : "which", ["ffmpeg"], {
          timeout: 4000,
          windowsHide: true,
        });
        ffmpegOnPath = true;
      } catch {
        ffmpegOnPath = false;
      }
      if (ffmpegOnPath) {
        const wav = path.join(tmp, "sine.wav");
        const mp3 = path.join(tmp, "sine.mp3");
        execFileSync(
          "ffmpeg",
          ["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.15", wav],
          {
            timeout: 8000,
            windowsHide: true,
            stdio: "pipe",
          },
        );
        const trans = await call("tools/media/ffmpeg-transcode", {
          input: wav,
          output: mp3,
          args: ["-ac", "1"],
        });
        expect(trans.ok, trans.error).toBe(true);
        expect(fs.existsSync(mp3)).toBe(true);
        expect(fs.statSync(mp3).size).toBeGreaterThan(100);
      }

      const repo = path.join(tmp, "git-repo");
      fs.mkdirSync(repo);
      execFileSync("git", ["init"], { cwd: repo, stdio: "pipe" });
      execFileSync("git", ["config", "user.email", "probe@example.com"], { cwd: repo });
      execFileSync("git", ["config", "user.name", "Probe"], { cwd: repo });
      fs.writeFileSync(path.join(repo, "a.txt"), "hello\n");
      const committed = await call(
        "tools/developer/git-commit",
        { message: "probe commit", paths: ["a.txt"] },
        { appRoot: ROOT, workspaceRoot: repo },
      );
      expect(committed.ok, committed.error).toBe(true);
      expect(String(committed.value?.["output"] || "")).toMatch(/probe commit/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 180_000);
});
