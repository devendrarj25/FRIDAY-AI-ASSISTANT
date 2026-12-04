/**
 * scripts/fetch-file.cjs runs its own dependency-free https transport under the one download engine
 * (electron/model-download.cjs `fetchWithFallback`): the CLI and exit codes stay, `--alt` adds a mirror that is used
 * only with a pinned --sha256 on an allowlisted host. A fake `https.get` answers; no network.
 */
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const https = require_("node:https") as { get: (...args: unknown[]) => unknown };
const fetchFile = require_("../../scripts/fetch-file.cjs");

const realGet = https.get;
const dirs: string[] = [];
afterEach(() => {
  https.get = realGet;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function serve(replies: Record<string, { status: number; body?: Buffer }>) {
  const asked: string[] = [];
  https.get = (...args: unknown[]) => {
    const url = String(args[0]);
    const callback = args[2] as (res: unknown) => void;
    asked.push(new URL(url).hostname);
    const reply = replies[new URL(url).hostname] ?? { status: 500 };
    const req = new EventEmitter() as EventEmitter & { destroy: (e?: Error) => void };
    req.destroy = (error?: Error) => void (error && req.emit("error", error));
    setImmediate(() => {
      const res = new PassThrough() as PassThrough & {
        statusCode: number;
        headers: Record<string, string>;
        setTimeout: () => void;
      };
      res.statusCode = reply.status;
      res.headers = reply.body ? { "content-length": String(reply.body.length) } : {};
      res.setTimeout = () => {};
      callback(res);
      res.end(reply.body);
    });
    return req;
  };
  return asked;
}

const body = Buffer.from("node installer bytes");
const sha = createHash("sha256").update(body).digest("hex");
const OFFICIAL = "https://nodejs.org/dist/v22.0.0/node-v22.0.0-x64.msi";
const ALT = "https://cdn.npmmirror.com/binaries/node/v22.0.0/node-v22.0.0-x64.msi";

async function quietly<T>(run: () => Promise<T>): Promise<T> {
  const stderr = process.stderr as unknown as { write: unknown };
  const real = stderr.write;
  // This machine's own proxy would send main() to exit code 3 (curl's turn), so the proxy variables are cleared.
  const names = ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  stderr.write = () => true;
  try {
    return await run();
  } finally {
    stderr.write = real;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe("fetch-file through the download engine", () => {
  it("moves to the --alt mirror when the official host fails and the pin matches", async () => {
    const asked = serve({
      "nodejs.org": { status: 503 },
      "cdn.npmmirror.com": { status: 200, body },
    });
    const dir = mkdtempSync(path.join(os.tmpdir(), "friday-ff-"));
    dirs.push(dir);
    const out = path.join(dir, "node.msi");
    const code = await quietly(() =>
      fetchFile.main(["--url", OFFICIAL, "--out", out, "--sha256", sha, "--alt", ALT]),
    );
    expect(code).toBe(0);
    expect(asked).toEqual(["nodejs.org", "cdn.npmmirror.com"]);
    expect(readFileSync(out)).toEqual(body);
    expect(existsSync(`${out}.part`)).toBe(false);
  });

  it("never uses the --alt mirror without a pinned SHA-256", async () => {
    const asked = serve({
      "nodejs.org": { status: 503 },
      "cdn.npmmirror.com": { status: 200, body },
    });
    const dir = mkdtempSync(path.join(os.tmpdir(), "friday-ff-"));
    dirs.push(dir);
    const code = await quietly(() =>
      fetchFile.main(["--url", OFFICIAL, "--out", path.join(dir, "n.msi"), "--alt", ALT]),
    );
    expect(code).toBe(1);
    expect(asked).toEqual(["nodejs.org"]);
  });

  it("keeps the usage exit code for a bad --alt and reads every --alt", async () => {
    expect(
      await quietly(() => fetchFile.main(["--url", OFFICIAL, "--out", "x", "--alt", "http://x"])),
    ).toBe(2);
    expect(fetchFile.argValues(["--alt", "a", "--x", "--alt", "b"], "--alt")).toEqual(["a", "b"]);
  });
});
