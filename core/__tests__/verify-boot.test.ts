/**
 * scripts/verify-boot.cjs serves the built renderer over HTTP and asks it for the shell. It used to listen on the fixed
 * port 4179 with no error handler, so any program holding that port ended the build check with an unhandled EADDRINUSE.
 * The script runs on load, so the browser stage is cut out of its source and run here against a throwaway bundle.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const source = fs.readFileSync(path.join(ROOT, "scripts/verify-boot.cjs"), "utf8");

type Stage = {
  verifyBrowser: () => Promise<string | null>;
  serveBundle: (port?: number) => Promise<http.Server>;
};

function browserStage(root: string): Stage {
  const start = source.indexOf("function bundle()");
  const end = source.indexOf(
    "// ------------------------------------------------------------ electron (exe)",
  );
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const factory = new Function(
    "http",
    "fs",
    "path",
    "root",
    "sleep",
    `${source.slice(start, end)}\nreturn { verifyBrowser, serveBundle };`,
  );
  return factory(
    http,
    fs,
    path,
    root,
    (ms: number) => new Promise((r) => setTimeout(r, ms)),
  ) as Stage;
}

function builtApp() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-boot-"));
  const dist = path.join(root, "dist-desktop");
  fs.mkdirSync(path.join(dist, "assets"), { recursive: true });
  fs.writeFileSync(
    path.join(dist, "index.html"),
    '<html><body><div id="root"></div><script src="/assets/app.js"></script></body></html>',
  );
  fs.writeFileSync(path.join(dist, "assets", "app.js"), `// ${"x".repeat(2000)}`);
  return root;
}

const hold = (port: number) =>
  new Promise<net.Server>((resolve, reject) => {
    const blocker = net.createServer();
    blocker.once("error", reject);
    blocker.listen(port, "127.0.0.1", () => resolve(blocker));
  });

describe("verify-boot browser stage", () => {
  it("no longer depends on a fixed port", () => {
    expect(source).not.toContain("4179");
    expect(source).toMatch(/serveBundle\(0\)/);
  });

  it("passes while the old fixed port is held by another program", async () => {
    const root = builtApp();
    let blocker: net.Server | null = null;
    try {
      blocker = await hold(4179).catch(() => null); // already held elsewhere is the same situation
      const stage = browserStage(root);
      await expect(stage.verifyBrowser()).resolves.toBeNull();
    } finally {
      if (blocker) await new Promise((r) => blocker?.close(r));
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("reports a listen error as a stage problem and never as an unhandled error", async () => {
    const root = builtApp();
    const blocker = await hold(0);
    try {
      const port = (blocker.address() as net.AddressInfo).port;
      const stage = browserStage(root);
      await expect(stage.serveBundle(port)).rejects.toThrow(/EADDRINUSE/);
    } finally {
      await new Promise((r) => blocker.close(r));
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("answers a missing bundle with a plain reason", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-boot-empty-"));
    try {
      await expect(browserStage(root).verifyBrowser()).resolves.toMatch(
        /renderer bundle is missing/,
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the packaged boot stage", () => {
  it("has no vite-rebuild repair, because a rebuild cannot change release/win-unpacked", () => {
    const at = source.indexOf('name: "Packaged FRIDAY.exe boot"');
    expect(at).toBeGreaterThan(-1);
    const block = source.slice(at, source.indexOf("];", at));
    expect(block).toMatch(/repair: null/);
    expect(block).not.toMatch(/repair: buildDesktop/);
    expect(block).toMatch(/npm run build:win/);
    // The loop skips a stage with no repair, so the boot is tried once, not three times.
    expect(source).toMatch(/repairEnabled && stage\.repair && attempt < 2/);
  });
});
