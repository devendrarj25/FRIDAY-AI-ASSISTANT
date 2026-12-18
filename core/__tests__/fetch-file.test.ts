/**
 * scripts/fetch-file.cjs: the one-file HTTPS download setup-windows.ps1 runs for the installers it fetches once
 * Node.js is there, with the same coloured percent, size and speed row as the other downloads. A fake `https.get`
 * serves the bytes: no network, no date, no Windows.
 */
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const https = require_("node:https") as { get: (...args: unknown[]) => unknown };
const fetchFile = require_("../../scripts/fetch-file.cjs") as {
  fetchFile: (
    url: string,
    out: string,
    onProgress?: (p: { bytesDone: number; bytesTotal: number }) => void,
  ) => Promise<number>;
  nextUrl: (current: string, location: string) => string | null;
  parseContentRange: (value: unknown) => { start: number; total: number } | null;
  proxyConfigured: (env: Record<string, string>) => boolean;
  main: (argv: string[]) => Promise<number>;
  bundle: (argv: string[]) => Promise<number>;
  failureText: (text: string, stream: { isTTY?: boolean }, env: Record<string, string>) => string;
  makeReporter: (
    label: string,
    stream: unknown,
    env: Record<string, string>,
    now: () => number,
  ) => (
    p: { bytesDone: number; bytesTotal: number },
    state?: string,
    extra?: { sha?: boolean },
  ) => void;
};

const realGet = https.get;
const roots: string[] = [];
const temp = () => {
  const root = mkdtempSync(path.join(tmpdir(), "friday-fetch-"));
  roots.push(root);
  return root;
};
afterEach(() => {
  https.get = realGet;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Reply = { status: number; headers?: Record<string, string>; body?: Buffer; cut?: boolean };
/** The options (headers) of every request the fake served, in order. */
let sentOptions: { headers?: Record<string, string> }[] = [];
/** A fake https.get: each call takes the next reply; the asked URLs are recorded. */
function serve(replies: Reply[]) {
  const asked: string[] = [];
  sentOptions = [];
  https.get = (...args: unknown[]) => {
    const callback = args[2] as (res: unknown) => void;
    asked.push(String(args[0]));
    sentOptions.push(args[1] as { headers?: Record<string, string> });
    const reply = replies.shift() ?? { status: 500 };
    const req = new EventEmitter() as EventEmitter & { destroy: (e?: Error) => void };
    req.destroy = (error?: Error) => void (error && req.emit("error", error));
    setImmediate(() => {
      const res = new PassThrough() as PassThrough & {
        statusCode: number;
        headers: Record<string, string>;
        setTimeout: () => void;
      };
      res.statusCode = reply.status;
      res.headers = reply.headers ?? {};
      res.setTimeout = () => {};
      callback(res);
      if (reply.cut) {
        if (reply.body) res.write(reply.body);
        setImmediate(() => res.emit("aborted"));
      } else if (reply.body) res.end(reply.body);
      else res.end();
    });
    return req;
  };
  return asked;
}

describe("fetch-file counts its bytes for the run", () => {
  const runBytes = require_("../../electron/run-bytes.cjs") as {
    read: (o: { root: string; runId: string }) => {
      total: number;
      engines: Record<string, number>;
    };
  };
  const saved = { id: process.env["FRIDAY_RUN_ID"], root: process.env["FRIDAY_ROOT"] };
  afterEach(() => {
    if (saved.id === undefined) delete process.env["FRIDAY_RUN_ID"];
    else process.env["FRIDAY_RUN_ID"] = saved.id;
    if (saved.root === undefined) delete process.env["FRIDAY_ROOT"];
    else process.env["FRIDAY_ROOT"] = saved.root;
  });

  it("adds the bytes that crossed the network while the run has an id, and a speed sample", async () => {
    const root = temp();
    process.env["FRIDAY_RUN_ID"] = "run-fetch";
    process.env["FRIDAY_ROOT"] = root;
    const body = Buffer.alloc(4096, 7);
    serve([{ status: 200, headers: { "content-length": String(body.length) }, body }]);
    await fetchFile.fetchFile("https://a.example/tool.msi", path.join(root, "tool.msi"));
    const record = runBytes.read({ root, runId: "run-fetch" }) as {
      total: number;
      engines: Record<string, number>;
      samples: { engine: string; id: string; bytes: number }[];
    };
    expect(record.total).toBe(4096);
    expect(record.engines["fetch-file"]).toBe(4096);
    expect(record.samples.at(-1)).toMatchObject({
      engine: "fetch-file",
      id: "tool.msi",
      bytes: 4096,
    });
  });

  it("does not count the bytes a kept part already had", async () => {
    const root = temp();
    process.env["FRIDAY_RUN_ID"] = "run-resume";
    process.env["FRIDAY_ROOT"] = root;
    const body = Buffer.alloc(4096, 9);
    const out = path.join(root, "kept.msi");
    writeFileSync(`${out}.part`, body.subarray(0, 1000));
    serve([
      {
        status: 206,
        headers: {
          "content-range": `bytes 1000-4095/4096`,
          "content-length": String(body.length - 1000),
        },
        body: body.subarray(1000),
      },
    ]);
    await fetchFile.fetchFile("https://a.example/kept.msi", out);
    expect(runBytes.read({ root, runId: "run-resume" }).total).toBe(4096 - 1000);
  });

  it("keeps no record, and nothing throws, outside a setup run", async () => {
    const root = temp();
    delete process.env["FRIDAY_RUN_ID"];
    process.env["FRIDAY_ROOT"] = root;
    const body = Buffer.from("plain");
    serve([{ status: 200, headers: { "content-length": String(body.length) }, body }]);
    await fetchFile.fetchFile("https://a.example/plain.msi", path.join(root, "plain.msi"));
    expect(existsSync(path.join(root, "runtime", "run-bytes.json"))).toBe(false);
  });
});

describe("fetch-file", () => {
  it("writes the file through a .part name and reports each chunk", async () => {
    const body = Buffer.from("installer bytes");
    const asked = serve([
      { status: 200, headers: { "content-length": String(body.length) }, body },
    ]);
    const out = path.join(temp(), "node.msi");
    const seen: number[] = [];
    const size = await fetchFile.fetchFile("https://a.example/node.msi", out, (p) =>
      seen.push(p.bytesDone),
    );
    expect(size).toBe(body.length);
    expect(readFileSync(out).equals(body)).toBe(true);
    expect(seen.at(-1)).toBe(body.length);
    expect(asked).toEqual(["https://a.example/node.msi"]);
    expect(readdirSync(path.dirname(out))).toEqual(["node.msi"]);
  });

  it("follows an https redirect and refuses one that leaves https", async () => {
    const body = Buffer.from("ok");
    const asked = serve([
      { status: 302, headers: { location: "https://cdn.example/x/node.msi" } },
      { status: 200, headers: { "content-length": "2" }, body },
    ]);
    const out = path.join(temp(), "a.bin");
    await fetchFile.fetchFile("https://a.example/node.msi", out);
    expect(asked).toEqual(["https://a.example/node.msi", "https://cdn.example/x/node.msi"]);
    expect(fetchFile.nextUrl("https://a.example/p", "/other")).toBe("https://a.example/other");
    expect(fetchFile.nextUrl("https://a.example/p", "http://evil.example/x")).toBeNull();

    serve([{ status: 302, headers: { location: "http://evil.example/x" } }]);
    const refused = path.join(temp(), "b.bin");
    await expect(fetchFile.fetchFile("https://a.example/n", refused)).rejects.toThrow(/not https/);
    expect(existsSync(refused)).toBe(false);
  });

  it("leaves nothing behind on an HTTP error or a short body", async () => {
    serve([{ status: 404 }]);
    const dir = temp();
    await expect(
      fetchFile.fetchFile("https://a.example/n", path.join(dir, "a.bin")),
    ).rejects.toThrow(/HTTP 404/);
    serve([{ status: 200, headers: { "content-length": "10" }, body: Buffer.from("short") }]);
    await expect(
      fetchFile.fetchFile("https://a.example/n", path.join(dir, "b.bin")),
    ).rejects.toThrow(/got 5 of 10/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("keeps the .part of a cut connection and continues it with a Range request", async () => {
    const dir = temp();
    const out = path.join(dir, "big.bin");
    serve([
      { status: 200, headers: { "content-length": "10" }, body: Buffer.from("abcde"), cut: true },
    ]);
    await expect(fetchFile.fetchFile("https://a.example/big", out)).rejects.toThrow(/cut/);
    expect(existsSync(out)).toBe(false);
    expect(readFileSync(`${out}.part`, "utf8")).toBe("abcde");

    serve([
      {
        status: 206,
        headers: { "content-range": "bytes 5-9/10", "content-length": "5" },
        body: Buffer.from("fghij"),
      },
    ]);
    const seen: number[] = [];
    const size = await fetchFile.fetchFile("https://a.example/big", out, (p) =>
      seen.push(p.bytesDone),
    );
    expect(sentOptions[0]?.headers?.["Range"]).toBe("bytes=5-");
    expect(size).toBe(10);
    expect(readFileSync(out, "utf8")).toBe("abcdefghij");
    expect(seen.at(-1)).toBe(10);
    expect(readdirSync(dir)).toEqual(["big.bin"]);
  });

  it("starts over when the server ignores the range, sends the wrong one, or refuses it", async () => {
    const full = Buffer.from("0123456789");
    const dir = temp();
    const out = path.join(dir, "r.bin");
    const keep = () => writeFileSync(`${out}.part`, "stale");

    keep();
    serve([{ status: 200, headers: { "content-length": "10" }, body: full }]);
    await fetchFile.fetchFile("https://a.example/r", out);
    expect(sentOptions[0]?.headers?.["Range"]).toBe("bytes=5-");
    expect(readFileSync(out).equals(full)).toBe(true);

    keep();
    serve([
      { status: 206, headers: { "content-range": "bytes 0-9/10" }, body: full },
      { status: 200, headers: { "content-length": "10" }, body: full },
    ]);
    await fetchFile.fetchFile("https://a.example/r", out);
    expect(sentOptions.map((o) => o.headers?.["Range"])).toEqual(["bytes=5-", undefined]);
    expect(readFileSync(out).equals(full)).toBe(true);

    keep();
    serve([{ status: 416 }, { status: 200, headers: { "content-length": "10" }, body: full }]);
    await fetchFile.fetchFile("https://a.example/r", out);
    expect(sentOptions.map((o) => o.headers?.["Range"])).toEqual(["bytes=5-", undefined]);
    expect(readFileSync(out).equals(full)).toBe(true);
    expect(readdirSync(dir)).toEqual(["r.bin"]);
  });

  it("reads a Content-Range header and nothing else", () => {
    expect(fetchFile.parseContentRange("bytes 5-9/10")).toEqual({ start: 5, total: 10 });
    expect(fetchFile.parseContentRange("bytes 5-9/*")).toEqual({ start: 5, total: 0 });
    expect(fetchFile.parseContentRange("items 5-9/10")).toBeNull();
    expect(fetchFile.parseContentRange(undefined)).toBeNull();
  });

  it("leaves a proxy to curl.exe and Invoke-WebRequest", () => {
    expect(fetchFile.proxyConfigured({ HTTPS_PROXY: "http://proxy.example:8080" })).toBe(true);
    expect(fetchFile.proxyConfigured({ PATH: "/usr/bin" })).toBe(false);
  });

  it("draws the coloured percent, size and speed row on a console and plain tenths in a log", () => {
    const MB = 1e6; // sizes are decimal on every console table
    const rows: string[] = [];
    let clock = 0;
    const console_ = { isTTY: true, write: (text: string) => void rows.push(text) };
    const draw = fetchFile.makeReporter("node.msi", console_, { FORCE_COLOR: "1" }, () => clock);
    draw({ bytesDone: 0, bytesTotal: 40 * MB });
    clock = 1000;
    draw({ bytesDone: 10 * MB, bytesTotal: 40 * MB });
    const shown = rows.join("");
    expect(shown).toContain("\x1b[");
    const flat = shown.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
    expect(flat).toContain("25%");
    expect(flat).toContain("10.0 MB/40.0 MB");
    expect(flat).toContain("MB/s");

    const lines: string[] = [];
    const log = { isTTY: false, write: (text: string) => void lines.push(text) };
    const plain = fetchFile.makeReporter("node.msi", log, {}, () => 0);
    for (let done = 0; done <= 40; done += 1) plain({ bytesDone: done * MB, bytesTotal: 40 * MB });
    plain({ bytesDone: 40 * MB, bytesTotal: 40 * MB }, "done");
    expect(lines.every((line) => !line.includes("\x1b["))).toBe(true);
    expect(lines.length).toBeLessThanOrEqual(13);
    expect(lines.at(-1)).toContain("] DONE  40.0 MB");
    expect(lines.some((line) => /\[(?:FRIDAY|friday)\]/.test(line))).toBe(false);
  });
});

describe("a small file prints one closing row, not a row per tenth (G39)", () => {
  it("writes nothing while a 23 KB file arrives, on a console or in a log, then one readable closing row", () => {
    const KB = 1024;
    for (const isTTY of [true, false]) {
      const out: string[] = [];
      const stream = { isTTY, write: (text: string) => void out.push(text) };
      const draw = fetchFile.makeReporter("GGUF converter", stream, {}, () => 0);
      for (const done of [0, 4, 8, 12, 16, 20, 23])
        draw({ bytesDone: done * KB, bytesTotal: 23 * KB });
      expect(out).toEqual([]);
      draw({ bytesDone: 23 * KB, bytesTotal: 23 * KB }, "done", { sha: true });
      const flat = out.join("").replace(/\x1b\[[0-9;]*[A-Za-z]|\r/g, "");
      expect(flat.split("\n").filter(Boolean)).toHaveLength(1);
      expect(flat).toContain("GGUF converter");
      expect(flat).not.toContain("…");
    }
  });
});

describe("a failed download clears the live row first", () => {
  it("failureText: red and led by the row-clearing code on a console, plain in a log", () => {
    const tty = { isTTY: true };
    expect(fetchFile.failureText("boom", tty, { FORCE_COLOR: "1" })).toBe(
      "\r\x1b[K\x1b[31mboom\x1b[0m\n",
    );
    expect(fetchFile.failureText("boom", tty, { NO_COLOR: "1" })).toBe("\r\x1b[Kboom\n");
    expect(fetchFile.failureText("boom", { isTTY: false }, { FORCE_COLOR: "1" })).toBe("boom\n");
  });

  it("main prints the SHA-256 mismatch line that way and removes the file", async () => {
    const body = Buffer.from("installer bytes");
    const wrong = "0".repeat(64);
    const written: string[] = [];
    const realWrite = process.stderr.write.bind(process.stderr);
    const stderr = process.stderr as unknown as { isTTY?: boolean; write: unknown };
    const hadTty = stderr.isTTY;
    const names = [
      "FORCE_COLOR",
      "NO_COLOR",
      "HTTPS_PROXY",
      "https_proxy",
      "ALL_PROXY",
      "all_proxy",
    ];
    const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    const run = async (tty: boolean) => {
      serve([{ status: 200, headers: { "content-length": String(body.length) }, body }]);
      const out = path.join(temp(), "node.msi");
      written.length = 0;
      stderr.isTTY = tty;
      process.env["FORCE_COLOR"] = "1";
      for (const name of names.slice(1)) delete process.env[name];
      stderr.write = (text: string) => {
        written.push(String(text));
        return true;
      };
      try {
        const code = await fetchFile.main([
          "--url",
          "https://a.example/node.msi",
          "--out",
          out,
          "--label",
          "node.msi",
          "--sha256",
          wrong,
        ]);
        return { code, out, lines: [...written] };
      } finally {
        stderr.write = realWrite;
        if (hadTty === undefined) delete stderr.isTTY;
        else stderr.isTTY = hadTty;
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    };
    const onConsole = await run(true);
    expect(onConsole.code).toBe(1);
    expect(existsSync(onConsole.out)).toBe(false);
    const last = onConsole.lines.at(-1) ?? "";
    expect(last.startsWith("\r\x1b[K\x1b[31m")).toBe(true);
    expect(last).toContain("SHA-256 does not match; the file was removed");
    const inLog = await run(false);
    const plain = inLog.lines.at(-1) ?? "";
    expect(plain.startsWith("[FRIDAY] node.msi: SHA-256 does not match")).toBe(true);
    expect(plain).not.toContain("\x1b");
  });
});

describe("bundle refuses a path that could leave its folder", () => {
  it("returns the usage code for backslash, colon, empty, dot, dotdot and absolute parts", async () => {
    const root = temp();
    const sha = "a".repeat(64);
    const realWrite = process.stderr.write.bind(process.stderr);
    (process.stderr as unknown as { write: unknown }).write = () => true;
    try {
      for (const rel of [
        "a\\b.py",
        "C:x.py",
        "a//b.py",
        "./b.py",
        "a/./b.py",
        "../b.py",
        "/etc/x",
        "",
      ]) {
        const list = path.join(root, "list.json");
        writeFileSync(list, JSON.stringify({ [rel]: sha }));
        const code = await fetchFile.bundle([
          "--bundle",
          list,
          "--base-url",
          "https://a.example/x",
          "--out-dir",
          path.join(root, "out"),
        ]);
        expect(code, rel).toBe(2);
      }
    } finally {
      (process.stderr as unknown as { write: unknown }).write = realWrite;
    }
  });
});
