/**
 * File Safety, Windows Repair, Developer Environment, Private Files and Local Share. Everything that can run anywhere
 * runs for real here: the locked file format and its tamper checks, folders in and out, two-step codes against the
 * RFC 6238 vectors, new projects that pass their own tests, the .env check, PATH rules, and a share opened on this
 * machine's own network address and used by a real HTTP client. What needs Windows answers from saved text through a
 * fake runtime that stands where the fixed .ps1 helpers run, so the whole action path is covered; the administrator
 * helper is proven to get checked values only, to be told to stop, and never to count as done without its answer.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..");

type Result = { ok?: boolean; error?: string; [key: string]: unknown };
type Kit = {
  run: (input: Record<string, unknown>, ctx?: Record<string, unknown>) => Promise<Result>;
  actions: string[];
};
type Manifest = {
  actions: Record<string, { risk: string; default: string; sensitive: boolean; phrases: string[] }>;
};
const kit = (id: string) => require_(path.join(ROOT, id, "index.cjs")) as Kit;
const lib = <T>(file: string) => require_(path.join(ROOT, file)) as T;
const manifest = (id: string) =>
  JSON.parse(fs.readFileSync(path.join(ROOT, id, "tool.json"), "utf8")) as Manifest;

const IDS = {
  safety: "tools/system/file-safety",
  repair: "tools/system/windows-repair",
  dev: "tools/developer/dev-env",
  files: "tools/filesystem/private-files",
  share: "tools/network/local-share",
};
const safety = kit(IDS.safety);
const repair = kit(IDS.repair);
const dev = kit(IDS.dev);
const files = kit(IDS.files);
const share = kit(IDS.share);

const real = lib<
  Record<string, unknown> & { createRuntime: (d: object) => Record<string, unknown> }
>("electron/toolkit-runtime.cjs");
const { createJobs } = lib<{
  createJobs: (o?: object) => {
    list: () => { id: string; kind: string; label: string; meta: Record<string, unknown> }[];
    stopAll: (reason?: string) => number;
    stop: (id: string) => boolean;
  };
}>("electron/toolkit-jobs.cjs");

let root = "";
let jobs = createJobs();
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "friday-pccare-")));
  jobs = createJobs();
});
afterEach(() => {
  jobs.stopAll("test over");
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

type Params = Record<string, unknown>;
/** The real runtime with PowerShell answered by `answer`; each call is kept in `calls`. */
function windows(
  answer: (params: Params, script: string) => Result | Promise<Result>,
  more: Params = {},
) {
  const calls: Params[] = [];
  const runtime = {
    ...real,
    async runPowerShell(script: string, params: Params) {
      calls.push(params);
      return answer(params, path.basename(script));
    },
  };
  return {
    calls,
    ctx: { root, deps: { runtime, jobs, platform: "win32", waitMs: 5000, pollMs: 20, ...more } },
  };
}
const here = (more: Params = {}) => ({ root, deps: { jobs, ...more } });

/** What Start-Process would run elevated: reads the payload and answers like ps/admin.ps1. */
function admin(
  answer: (params: Params) => Result | null | Promise<Result | null>,
  end: Result = { ok: true },
) {
  const seen: { exe: string; args: string[]; params: Params }[] = [];
  return {
    seen,
    powershell: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    async elevated(exe: string, args: string[]) {
      const params = JSON.parse(
        Buffer.from(args[args.indexOf("-Json") + 1]!, "base64").toString("utf8"),
      ) as Params;
      seen.push({ exe, args, params });
      const value = await answer(params);
      if (value) fs.writeFileSync(String(params["result"]), JSON.stringify(value));
      return end;
    },
  };
}
const until = async (ready: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!ready() && Date.now() < end) await new Promise((r) => setTimeout(r, 15));
  expect(ready()).toBe(true);
};

describe("the five toolkits' manifests", () => {
  it("keep every risky action off and every read on", () => {
    const tiers = Object.fromEntries(
      Object.values(IDS).map((id) => [
        id,
        Object.entries(manifest(id).actions)
          .filter(([, action]) => action.risk === "exec")
          .map(([name]) => name),
      ]),
    );
    expect(tiers).toEqual({
      [IDS.safety]: ["make_restore_point", "unblock_file"],
      [IDS.repair]: [
        "image_check",
        "image_scan",
        "image_repair",
        "system_files_check",
        "clear_print_queue",
        "repair_store_app",
        "disk_check",
      ],
      [IDS.dev]: ["hosts_edit"],
      [IDS.files]: ["otp_code"],
      [IDS.share]: ["share_file", "receive_file"],
    });
    for (const id of Object.values(IDS)) {
      const { actions } = manifest(id);
      expect(kit(id).actions.sort()).toEqual(Object.keys(actions).sort());
      for (const [name, action] of Object.entries(actions)) {
        expect(action.default, name).toBe({ safe: "on", write: "ask", exec: "off" }[action.risk]);
        expect(action.sensitive, name).toBe(name === "otp_code");
        expect(
          action.phrases.some((phrase) => /[\u0900-\u097f]/.test(phrase)),
          name,
        ).toBe(true);
      }
    }
  });

  it("never let a model list the two-step names or end a share, and count the desktop shell as PC control", () => {
    const bridge = lib<{ MODEL_EXCLUDED_ACTIONS: Set<string>; PC_CONTROL_ACTIONS: Set<string> }>(
      "electron/tool-model-bridge.cjs",
    );
    expect(bridge.MODEL_EXCLUDED_ACTIONS.has(`${IDS.files}#otp_list`)).toBe(true);
    expect(bridge.MODEL_EXCLUDED_ACTIONS.has(`${IDS.share}#share_stop`)).toBe(true);
    expect(bridge.PC_CONTROL_ACTIONS.has(`${IDS.repair}#restart_explorer`)).toBe(true);
  });
});

/* ============================================================ File Safety */

describe("File Safety", () => {
  const write = (name: string, data: string | Buffer) => {
    fs.writeFileSync(path.join(root, name), data);
    return name;
  };
  const inspect = (name: string, ctx: Params = here()) =>
    safety.run({ action: "inspect_file", path: name }, ctx);

  it("tells a disguised program from a plain document", async () => {
    const program = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(200)]);
    expect(await inspect(write("photo.jpg", program))).toMatchObject({
      ok: true,
      level: "danger",
      realType: "Windows program",
      fitsItsEnding: false,
    });
    const twice = await inspect(write("invoice.pdf.exe", program));
    expect(twice).toMatchObject({ level: "danger", runsCode: true });
    expect(String(twice["reasons"])).toMatch(/really ends in \.exe/);
    expect(await inspect(write("report.pdf", "%PDF-1.7\n..."))).toMatchObject({
      level: "no warning signs",
      realType: "PDF document",
      fitsItsEnding: true,
      sha256: crypto.createHash("sha256").update("%PDF-1.7\n...").digest("hex"),
    });
    expect(await inspect(write("notes.docm", Buffer.from([0x50, 0x4b, 3, 4])))).toMatchObject({
      level: "careful",
    });
    expect(await inspect(write("empty.txt", ""))).toMatchObject({
      level: "no warning signs",
      realType: "empty file",
    });
    expect(await inspect(write("fake.pdf", "<!doctype html><title>x</title>"))).toMatchObject({
      level: "careful",
      realType: "web page",
    });
  });

  it("sees names written backwards and endings pushed out of sight", () => {
    const { nameTricks } = lib<{ nameTricks: (n: string) => { ext: string; tricks: string[] } }>(
      `${IDS.safety}/lib/look.cjs`,
    );
    expect(nameTricks("invoice\u202efdp.exe").tricks).toHaveLength(1);
    expect(nameTricks("cv.pdf                    .scr").tricks.length).toBeGreaterThanOrEqual(2);
    expect(nameTricks("my.report.v2.pdf")).toEqual({ ext: "pdf", tricks: [] });
  });

  it("puts the signature into the verdict", async () => {
    const name = write("setup.exe", Buffer.from("MZ...."));
    const signed = (status: string, subject = "") =>
      windows(() => ({ ok: true, status, subject, issuer: 'CN="Example CA, Ltd", O=X' })).ctx;
    expect(await inspect(name, signed("Valid", 'CN="Contoso, Inc.", O=Contoso'))).toMatchObject({
      level: "no warning signs",
      signature: { state: "valid", signer: "Contoso, Inc.", issuer: "Example CA, Ltd" },
    });
    expect(await inspect(name, signed("NotSigned"))).toMatchObject({ level: "careful" });
    expect(await inspect(name, signed("HashMismatch", "CN=Contoso"))).toMatchObject({
      level: "danger",
    });
    expect(
      await safety.run(
        { action: "verify_signature", path: name },
        signed("NotTrusted", "CN=Someone"),
      ),
    ).toMatchObject({ ok: true, state: "untrusted", signer: "Someone" });
  });

  it("reads the download mark without the parts of an address that can hold a key", async () => {
    const { readMark } = lib<{ readMark: (t: string) => Result | null }>(
      `${IDS.safety}/lib/look.cjs`,
    );
    expect(
      readMark(
        "[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=about:internet\r\nHostUrl=https://u:p@files.example.com/a/setup.exe?token=SECRET#x\r\n",
      ),
    ).toEqual({
      zone: 3,
      from: "the internet",
      downloadedFrom: "https://files.example.com/a/setup.exe",
      page: null,
      blocked: true,
    });
    expect(readMark("nothing here")).toBeNull();
    expect(
      await safety.run({ action: "where_from", path: write("made.txt", "x") }, here()),
    ).toMatchObject({
      ok: true,
      marked: false,
    });
    // On NTFS this is the file's second stream; elsewhere it is a neighbour file with the same name.
    fs.writeFileSync(
      `${path.join(root, "made.txt")}:Zone.Identifier`,
      "[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.org/x\r\n",
    );
    expect(await safety.run({ action: "where_from", path: "made.txt" }, here())).toMatchObject({
      marked: true,
      meaning: "It came from the internet: example.org.",
    });
  });

  const FOUND = [
    "Scan starting...",
    "Scan finished.",
    "Scanning C:\\x\\eicar.com found 1 threats.",
    "",
    "<===========================LIST OF DETECTED THREATS==========================>",
    "----------------------------- Threat information ------------------------------",
    "Threat                  : Virus:DOS/EICAR_Test_File",
    "Resources               : 1 total",
    "    file                : C:\\x\\eicar.com",
    "-------------------------------------------------------------------------------",
  ].join("\r\n");

  it("calls a program a program under any ending Windows does not run by itself", async () => {
    const at = async (name: string, body: string) => {
      fs.writeFileSync(path.join(root, name), body);
      return safety.run({ action: "inspect_file", path: name }, here({ platform: "linux" }));
    };
    for (const name of ["a.xll", "a.ocx", "a.node"])
      expect(await at(name, "MZ\0\0 code"), name).toMatchObject({
        level: "careful",
        runsCode: true,
        reasons: [expect.stringMatching(/signature was not checked/)],
      });
    expect(await at("tool.pl", "#!/usr/bin/perl\n")).toMatchObject({ level: "careful" });
    expect(await at("work.rdp", "full address:s:host")).toMatchObject({ level: "careful" });
  });

  it("sees what Defender found on a Windows in another language, and scans the root of a drive", () => {
    const { readScan } = lib<{ readScan: (o: Params) => Result }>(`${IDS.safety}/lib/look.cjs`);
    const text =
      "\u00dcberpr\u00fcfung...\r\nBedrohung   : Virus:DOS/EICAR_Test_File\r\nDatei : C:\\x\\eicar.com\r\n";
    expect(readScan({ code: 2, text })).toEqual({
      state: "threats",
      threats: ["Virus:DOS/EICAR_Test_File"],
      files: ["C:\\x\\eicar.com"],
    });
    expect(readScan({ code: 2, text: "Fehler: hr = 0x80508023" })).toMatchObject({
      state: "failed",
    });
    const script = fs.readFileSync(path.join(ROOT, IDS.safety, "ps", "safety.ps1"), "utf8");
    // Without it "D:" means the current folder of that drive, and the scan would call the drive clean.
    expect(script).toContain("if ($target -match '^[A-Za-z]:$') { $target += '\\\\' }");
  });

  it("reports a scan as what Defender said: clean, found, or not done", async () => {
    write("a.bin", "x");
    const scan = (answer: Result) =>
      safety.run({ action: "scan_path", path: "a.bin" }, windows(() => answer).ctx);
    expect(
      await scan({ ok: true, code: 0, text: "Scanning a.bin found no threats." }),
    ).toMatchObject({
      ok: true,
      clean: true,
    });
    expect(await scan({ ok: true, code: 2, text: FOUND })).toMatchObject({
      ok: true,
      clean: false,
      threats: ["Virus:DOS/EICAR_Test_File"],
      files: ["C:\\x\\eicar.com"],
    });
    // Exit code 2 also means "failed": that is never read as a threat, nor as clean.
    const off = await scan({
      ok: true,
      code: 2,
      text: "CmdTool: Failed with hr = 0x800106ba. Check C:\\log",
    });
    expect(off.ok).toBe(false);
    expect(off.error).toMatch(/service is off/);
    expect((await scan({ ok: true, code: 0, text: "Scanning a.bin was skipped." })).ok).toBe(false);
    expect((await scan({ ok: false, noDefender: true })).error).toMatch(/not on this PC/);
    expect(jobs.list()).toEqual([]);
  });

  it("runs a long scan as a job: it answers running, Stop reaches Defender, and the result is kept", async () => {
    const notes: string[] = [];
    let cancel = "";
    const { ctx } = windows(
      async (params) => {
        cancel = String(params["cancel"]);
        await until(() => fs.existsSync(cancel));
        return { ok: false, cancelled: true };
      },
      { waitMs: 30 },
    );
    const first = await safety.run(
      { action: "quick_scan" },
      { ...ctx, services: { notify: (title: string) => notes.push(title) } },
    );
    expect(first).toMatchObject({ ok: true, running: true });
    expect(first["note"]).toMatch(/not finished/);
    expect(first).not.toHaveProperty("clean");
    expect((await safety.run({ action: "quick_scan" }, ctx))["busy"]).toBe(true);
    expect(jobs.list()).toHaveLength(1);
    expect(jobs.stopAll("halted")).toBe(1);
    await until(() => !fs.existsSync(path.dirname(cancel)));
    const status = await safety.run(
      { action: "protection_status" },
      windows(() => ({ ok: true, defender: null, products: [] })).ctx,
    );
    expect(status["lastScansByFriday"]).toMatchObject([{ result: { ok: false, stopped: true } }]);
    expect(notes).toEqual([]);
  });

  it("does not start a scan while Stop everything is on", async () => {
    write("a.bin", "x");
    const { ctx, calls } = windows(() => ({ ok: true }), {
      jobs: createJobs({ isHalted: () => true }),
    });
    expect(await safety.run({ action: "scan_path", path: "a.bin" }, ctx)).toMatchObject({
      ok: false,
      halted: true,
    });
    expect(calls).toEqual([]);
    expect(
      (
        await safety.run(
          { action: "scan_path", path: "a.bin" },
          windows(() => ({ ok: true, code: 0, text: "" })).ctx,
        )
      ).ok,
    ).toBe(true);
  });

  it("explains the protection state, another antivirus included", async () => {
    const now = Date.parse("2026-05-20T10:00:00Z");
    const status = (answer: Result) =>
      safety.run({ action: "protection_status" }, windows(() => answer, { now: () => now }).ctx);
    const defender = {
      mode: "Normal",
      antivirus: true,
      realTime: true,
      tamper: true,
      definitions: "1.1",
      definitionsAt: "2026-05-01T10:00:00Z",
      quickScanAt: "2026-05-19T10:00:00Z",
    };
    const stale = await status({
      ok: true,
      defender,
      products: { name: "Windows Defender", state: 397568 },
    });
    expect(stale).toMatchObject({
      ok: true,
      protected: true,
      defender: { definitionDays: 19, quickScanDays: 1 },
    });
    expect(stale["warnings"]).toHaveLength(1);
    expect(
      await status({ ok: true, defender: { ...defender, realTime: false }, products: [] }),
    ).toMatchObject({
      protected: false,
    });
    expect(
      await status({
        ok: true,
        defender: null,
        why: "0x800106ba",
        products: [{ name: "Other AV", state: 266240 }],
      }),
    ).toMatchObject({
      ok: true,
      protected: true,
      meaning: expect.stringMatching(/Other AV protects/),
    });
    expect((await status({ ok: true, defender: null, products: [] })).ok).toBe(false);
  });

  it("lists threats and restore points honestly, and updates definitions", async () => {
    const history = await safety.run(
      { action: "threat_history" },
      windows(() => ({
        ok: true,
        source: "Defender history",
        threats: {
          name: "Trojan:X",
          severity: 5,
          status: 1,
          time: "2026-05-01T00:00:00Z",
          resources: "file:_C:\\bad.exe",
        },
      })).ctx,
    );
    expect(history).toMatchObject({
      count: 1,
      needAttention: 1,
      threats: [{ name: "Trojan:X", severity: "severe", where: ["C:\\bad.exe"] }],
    });
    const points = await safety.run(
      { action: "restore_points" },
      windows(() => ({
        ok: true,
        exact: false,
        enabled: 0,
        points: [{ description: "Old", time: "2026-01-01T00:00:00Z" }],
      })).ctx,
    );
    expect(points).toMatchObject({ ok: true, exact: false, systemProtection: "off", count: 1 });
    expect(points["meaning"]).toMatch(/only to an administrator/);
    const update = (after: string) =>
      safety.run(
        { action: "update_definitions" },
        windows(() => ({ ok: true, before: "1.1", after })).ctx,
      );
    expect((await update("1.1"))["meaning"]).toMatch(/already the newest/);
    expect((await update("1.2"))["meaning"]).toMatch(/from 1\.1 to 1\.2/);
  });

  it("makes a restore point only when Windows really made one", async () => {
    const make = (answer: Result | null, end?: Result) => {
      const helper = admin(() => answer, end);
      return safety
        .run(
          { action: "make_restore_point", description: "Before" },
          windows(() => ({ ok: true }), helper).ctx,
        )
        .then((result) => ({ result, helper }));
    };
    const { result, helper } = await make({
      ok: true,
      created: true,
      points: [{ id: 7, description: "Before", type: 12, time: "2026-05-02" }],
    });
    expect(result).toMatchObject({ ok: true, point: { id: 7, reason: "settings changed" } });
    expect(helper.seen[0]!.params).toMatchObject({ op: "restore_point", description: "Before" });
    const daily = await make({
      ok: true,
      created: false,
      points: [{ id: 6, description: "Update", time: "2026-05-02" }],
    });
    expect(daily.result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/one in 24 hours/),
    });
    expect((await make({ ok: false, protectionOff: true })).result.error).toMatch(
      /System protection is off/,
    );
    expect(
      (await make(null, { ok: false, error: "administrator approval was declined" })).result,
    ).toMatchObject({
      ok: false,
      declined: true,
    });
    // No answer from the helper is a failure, whatever its exit code said.
    expect((await make(null, { ok: true })).result.ok).toBe(false);
  });

  it("unblocks a file you trust and refuses a disguised one", async () => {
    const mark = "[ZoneTransfer]\r\nZoneId=3\r\n";
    const exe = path.join(root, write("doc.pdf.exe", Buffer.from("MZ..")));
    fs.writeFileSync(`${exe}:Zone.Identifier`, mark);
    const { ctx, calls } = windows((params) => {
      if (params["op"] === "signature") return { ok: true, status: "Valid", subject: "CN=A" };
      fs.writeFileSync(`${params["path"]}:Zone.Identifier`, "");
      return { ok: true };
    });
    expect(await safety.run({ action: "unblock_file", path: "doc.pdf.exe" }, ctx)).toMatchObject({
      ok: false,
      refused: true,
    });
    expect(calls.map((call) => call["op"])).toEqual(["signature"]);
    fs.writeFileSync(`${path.join(root, write("plain.pdf", "%PDF-1"))}:Zone.Identifier`, mark);
    expect(await safety.run({ action: "unblock_file", path: "plain.pdf" }, ctx)).toMatchObject({
      ok: true,
      changed: true,
    });
    expect(await safety.run({ action: "unblock_file", path: "plain.pdf" }, ctx)).toMatchObject({
      ok: true,
      changed: false,
    });
  });

  it("stays inside the allowed folders and says when it needs Windows", async () => {
    expect((await inspect(path.join(os.tmpdir(), "elsewhere.txt"))).ok).toBe(false);
    expect((await inspect("missing.txt")).error).toMatch(/does not exist/);
    expect((await inspect(".env")).error).toMatch(/credentials/);
    expect(await safety.run({ action: "quick_scan" }, here({ platform: "linux" }))).toMatchObject({
      unsupported: true,
    });
  });
});

/* ========================================================= Windows Repair */

describe("Windows Repair", () => {
  const elevated = (action: string, answer: Result | null, input: Params = {}, end?: Result) => {
    const helper = admin(() => answer, end);
    return repair
      .run({ action, ...input }, windows(() => ({ ok: true }), helper).ctx)
      .then((result) => ({ result, helper }));
  };

  it("starts one fixed helper as administrator, with nothing of the owner's text in the command", async () => {
    const { helper, result } = await elevated("image_scan", {
      ok: true,
      code: 0,
      text: "[====100.0%====]\r\nNo component store corruption detected.\r\nThe operation completed successfully.\r\n",
    });
    expect(result).toMatchObject({ ok: true, state: "healthy" });
    const [call] = helper.seen;
    expect(call!.exe).toMatch(/^C:\\Windows\\System32/);
    const file = call!.args[call!.args.indexOf("-File") + 1]!;
    expect(file).toBe(`"${path.join(ROOT, IDS.repair, "ps", "admin.ps1")}"`);
    expect(call!.args.filter((arg) => !/^[A-Za-z0-9+/=-]+$/.test(arg))).toEqual([file]);
    expect(call!.params).toMatchObject({ op: "image", mode: "scan" });
    expect(path.basename(path.dirname(String(call!.params["result"])))).toMatch(/^friday-job-/);
  });

  it("reads DISM: healthy, repairable, repaired, failed and beyond repair", async () => {
    const dism = async (action: string, code: number, text: string) =>
      (await elevated(action, { ok: true, code, text })).result;
    expect(await dism("image_check", 0, "The component store is repairable.\r\n")).toMatchObject({
      state: "repairable",
      next: "image_repair",
    });
    expect(
      await dism("image_repair", 0, "The restore operation completed successfully.\r\n"),
    ).toMatchObject({ ok: true, state: "repaired" });
    expect(
      await dism(
        "image_repair",
        3010,
        "The restore operation completed successfully.\r\nRestart Windows to complete this operation.\r\n",
      ),
    ).toMatchObject({ ok: true, restartNeeded: true });
    expect(
      await dism(
        "image_repair",
        -2146498529,
        "Error: 0x800f081f\r\n\r\nThe source files could not be found.\r\n",
      ),
    ).toMatchObject({
      ok: false,
      errorCode: "0x800f081f",
      error: expect.stringMatching(/could not find the files/),
    });
    expect(
      await dism("image_scan", 0, "The component store cannot be repaired.\r\n"),
    ).toMatchObject({ state: "beyond repair" });
    expect(await dism("image_scan", 0, "etwas anderes")).toMatchObject({ state: "unclear" });
  });

  it("reads sfc from its own log first, so a Windows in any language gives the right answer", async () => {
    const sfc = async (answer: Result) =>
      (await elevated("system_files_check", { ok: true, code: 0, ...answer })).result;
    const german = "Der Windows-Ressourcenschutz hat besch\u00e4digte Dateien gefunden.";
    expect(
      await sfc({ text: german, log: { read: true, notRepaired: ["a.dll"], repaired: 1 } }),
    ).toMatchObject({ state: "not all repaired", notRepaired: ["a.dll"], next: "image_repair" });
    expect(
      await sfc({ text: german, log: { read: true, notRepaired: [], repaired: 2 } }),
    ).toMatchObject({ state: "repaired", restartNeeded: true });
    expect(
      await sfc({ text: german, log: { read: true, notRepaired: [], repaired: 0 } }),
    ).toMatchObject({ state: "healthy" });
    expect(await sfc({ text: german, log: { read: false } })).toMatchObject({ state: "unclear" });
    expect(
      await sfc({
        text: "\u0000Windows Resource Protection did not find any integrity violations.",
        log: { read: false },
      }),
    ).toMatchObject({ state: "healthy" });
    expect(
      await sfc({
        code: 1,
        text: "Windows Resource Protection could not perform the requested operation.",
        log: { read: false },
      }),
    ).toMatchObject({ ok: false });
    expect(
      await sfc({
        code: 1,
        text: "There is a system repair pending which requires reboot to complete.",
        log: { read: false },
      }),
    ).toMatchObject({ ok: false, restartNeeded: true });
  });

  it("follows a long repair, and Stop writes the note the helper looks for", async () => {
    let params: Params = {};
    const helper = admin(async (given) => {
      params = given;
      fs.writeFileSync(String(given["progress"]), "42.5   ");
      await until(() => fs.existsSync(String(given["cancel"])));
      return { ok: false, cancelled: true, text: "half" };
    });
    const { ctx } = windows(() => ({ ok: true }), { ...helper, waitMs: 20 });
    expect(await repair.run({ action: "image_repair" }, ctx)).toMatchObject({
      ok: true,
      running: true,
    });
    await until(() => jobs.list()[0]?.meta["percent"] === 42.5);
    expect(await repair.run({ action: "repair_status" }, ctx)).toMatchObject({
      running: [{ percent: 42.5 }],
    });
    expect((await repair.run({ action: "system_files_check" }, ctx))["busy"]).toBe(true);
    expect(jobs.stop(jobs.list()[0]!.id)).toBe(true);
    await until(() => !fs.existsSync(path.dirname(String(params["cancel"]))));
    const after = await repair.run({ action: "repair_status" }, ctx);
    expect(after).toMatchObject({
      running: [],
      last: [{ repair: "image_repair", result: { ok: false, stopped: true } }],
    });
  });

  it("empties the print queue, and says so only when the service runs again", async () => {
    expect(
      (await elevated("clear_print_queue", { ok: true, removed: 4, left: 0, spooler: "Running" }))
        .result,
    ).toMatchObject({ ok: true, removedFiles: 4 });
    expect(
      (await elevated("clear_print_queue", { ok: true, removed: 4, left: 0, spooler: "Stopped" }))
        .result,
    ).toMatchObject({ ok: false });
    expect(
      (
        await elevated(
          "clear_print_queue",
          null,
          {},
          { ok: false, error: "administrator approval was declined" },
        )
      ).result,
    ).toMatchObject({ ok: false, declined: true });
  });

  it("scans a drive read-only and warns about a failing disk", async () => {
    const good = await elevated(
      "disk_check",
      {
        ok: true,
        answer: "NoErrorsFound",
        fileSystem: "NTFS",
        disks: { name: "SSD", health: "Healthy", wearPercent: 3 },
      },
      { drive: "d:" },
    );
    expect(good.result).toMatchObject({
      ok: true,
      drive: "D:",
      state: "healthy",
      disks: [{ wearPercent: 3 }],
    });
    expect(good.helper.seen[0]!.params).toMatchObject({ op: "disk", drive: "D" });
    expect(
      (await elevated("disk_check", { ok: true, answer: "ScanNeeded", disks: [] })).result,
    ).toMatchObject({ state: "errors found" });
    expect(
      (
        await elevated("disk_check", {
          ok: true,
          answer: "NoErrorsFound",
          disks: [{ name: "HDD", health: "Warning" }],
        })
      ).result,
    ).toMatchObject({ state: "drive failing" });
    const bad = await elevated("disk_check", { ok: true }, { drive: "C & del" });
    expect(bad.result.ok).toBe(false);
    expect(bad.helper.seen).toEqual([]);
  });

  it("explains devices, a waiting restart and the small fixes", async () => {
    const run = (action: string, answer: Result, input: Params = {}) =>
      repair.run({ action, ...input }, windows(() => answer).ctx);
    expect(
      await run("driver_problems", {
        ok: true,
        devices: [
          { name: "Bluetooth", code: 22 },
          { name: "Wi-Fi", code: 28 },
          { name: "", code: 999 },
        ],
      }),
    ).toMatchObject({
      count: 3,
      faults: 2,
      devices: [
        { name: "An unknown device" },
        { name: "Wi-Fi", problem: "Wi-Fi has no driver." },
        { fault: false },
      ],
    });
    expect(await run("driver_problems", { ok: true })).toMatchObject({
      count: 0,
      meaning: "Every device works.",
    });
    expect(
      await run("pending_reboot", { ok: true, reasons: "update", pendingFiles: 2 }),
    ).toMatchObject({ restartNeeded: true });
    expect(await run("pending_reboot", { ok: true, reasons: [], pendingFiles: 2 })).toMatchObject({
      restartNeeded: false,
      pendingFileChanges: 2,
    });
    expect(await run("flush_dns", { ok: true, cleared: 1 })).toMatchObject({
      ok: true,
      meaning: expect.stringMatching(/1 stored address removed/),
    });
    expect(await run("restart_explorer", { ok: false, error: "gone" })).toMatchObject({
      ok: false,
    });
    expect(await run("restart_explorer", { ok: true })).toMatchObject({ ok: true });
  });

  it("repairs one Store app, asks when a name fits several, and never resets a part of Windows", async () => {
    const app = (name: string, more: Params = {}) => ({
      name,
      fullName: `${name}_1_x64`,
      status: "Ok",
      signature: "Store",
      ...more,
    });
    const apps = [
      app("Microsoft.Windows.Photos"),
      app("A.Notes"),
      app("B.Notes"),
      app("Microsoft.VCLibs", { framework: true }),
      app("Windows.Shell", { signature: "System" }),
    ];
    const { ctx, calls } = windows((params) =>
      params["op"] === "apps" ? { ok: true, apps } : { ok: true, app: apps[0] },
    );
    expect(await repair.run({ action: "repair_store_app", app: "photos" }, ctx)).toMatchObject({
      ok: true,
      did: expect.stringMatching(/data was kept/),
    });
    expect(calls.at(-1)).toMatchObject({
      op: "app_repair",
      fullName: "Microsoft.Windows.Photos_1_x64",
      reset: false,
    });
    expect(await repair.run({ action: "repair_store_app", app: "notes" }, ctx)).toMatchObject({
      ok: false,
      candidates: ["A.Notes", "B.Notes"],
    });
    expect(await repair.run({ action: "repair_store_app", app: "vclibs" }, ctx)).toMatchObject({
      ok: false,
      candidates: [],
    });
    expect(
      await repair.run({ action: "repair_store_app", app: "windows shell", reset: true }, ctx),
    ).toMatchObject({ refused: true });
  });

  it("joins the other toolkits into one checkup and names what it could not check", async () => {
    const asked: string[] = [];
    const answers: Record<string, Params> = {
      "tools/system/event-logs#app_crashes": { days: 14, byApp: { "game.exe": 5, "once.exe": 1 } },
      "tools/system/event-logs#bluescreens": { days: 14, count: 2 },
      "tools/system/system-monitor#disk": { totalBytes: 500e9, freeBytes: 10e9 },
      "tools/network/network-doctor#snapshot": { online: true },
    };
    const { ctx } = windows((params) => {
      if (params["op"] === "print")
        return { ok: true, spooler: "Running", jobs: { printer: "Office", mask: 2 } };
      if (params["op"] === "drivers") return { ok: true, devices: [{ name: "Camera", code: 10 }] };
      return { ok: true, reasons: ["update"], pendingFiles: 0 };
    });
    const services = {
      invoke: async (id: string) => {
        asked.push(id);
        return answers[id] ? { ok: true, value: answers[id] } : { ok: false, error: "off" };
      },
    };
    const out = await repair.run({ action: "diagnose" }, { ...ctx, services });
    expect(asked).toHaveLength(5);
    expect(out).toMatchObject({
      ok: true,
      notChecked: ["Windows updates"],
      problems: 5,
      before: expect.stringMatching(/restore point/),
    });
    const text = JSON.stringify(out["findings"]);
    for (const part of [
      "blue screen 2 times",
      "Camera cannot start",
      "10.0 GB free",
      "game.exe crashed",
      "1 print job is stuck",
      "restart is waiting",
    ])
      expect(text).toContain(part);
    expect(text).not.toContain("once.exe");
    const none = await repair.run(
      { action: "diagnose" },
      windows(() => ({ ok: false, error: "blocked" })).ctx,
    );
    expect(none).toMatchObject({ ok: false });
  });
});

/* =================================================== Developer Environment */

describe("Developer Environment", () => {
  type Var = { name: string; value: string; kind: string };
  /** A registry in memory behind ps/env.ps1's two operations, with its rule about values that moved. */
  function registry(user: Var[], machine: Var[] = [], more: Params = {}) {
    const store = new Map(user.map((row) => [row.name.toLowerCase(), row]));
    const { ctx, calls } = windows(
      (params) => {
        if (params["op"] === "read") return { ok: true, user: [...store.values()], machine };
        const changes = params["changes"] as {
          name: string;
          value: string | null;
          kind: string;
          expect: string | null;
        }[];
        for (const row of changes)
          if ((store.get(row.name.toLowerCase())?.value ?? null) !== row.expect)
            return { ok: false, moved: row.name };
        for (const { name, value, kind } of changes)
          if (value === null) store.delete(name.toLowerCase());
          else store.set(name.toLowerCase(), { name, value, kind });
        return { ok: true, wrong: [], told: true };
      },
      {
        env: {
          USERPROFILE: "C:\\Users\\asha",
          APPDATA: "C:\\Users\\asha\\AppData\\Roaming",
          PATHEXT: ".EXE;.CMD",
        },
        exists: (folder: string) => !/gone|old/i.test(folder),
        names: () => [],
        ...more,
      },
    );
    return { store, ctx, calls, path: () => store.get("path")?.value };
  }
  const PATHVAR = (value: string): Var => ({ name: "Path", value, kind: "ExpandString" });

  it("finds a command that is installed but not on PATH, and what is missing, doubled or hidden", async () => {
    const names = (folder: string) =>
      ({
        "C:\\Users\\asha\\AppData\\Roaming\\npm": ["npm.cmd"],
        "C:\\Py": ["python.exe"],
        "C:\\Users\\asha\\AppData\\Local\\Microsoft\\WindowsApps": ["python.exe"],
      })[folder] ?? [];
    const { ctx } = registry(
      [
        PATHVAR(
          "%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps;C:\\Py\\;C:\\gone;c:\\windows\\System32;%NOPE%\\bin",
        ),
      ],
      [{ name: "Path", value: "C:\\Windows\\system32;", kind: "ExpandString" }],
      { names },
    );
    const out = await dev.run({ action: "path_doctor", command: "npm" }, ctx);
    expect(out).toMatchObject({
      ok: true,
      healthy: false,
      counts: { entries: 6, missing: 2, duplicates: 1, shadowed: 1 },
      command: { found: false, installedIn: "C:\\Users\\asha\\AppData\\Roaming\\npm" },
      shadowed: [
        {
          command: "python",
          hides: ["C:\\Py\\python.exe"],
          note: expect.stringMatching(/Store shortcut/),
        },
      ],
    });
    expect(await dev.run({ action: "path_doctor", command: "python" }, ctx)).toMatchObject({
      command: { found: true },
    });
    expect((await dev.run({ action: "path_doctor", command: "a & b" }, ctx)).ok).toBe(false);
  });

  it("adds, removes and cleans entries as they are written, and undoes each step in turn", async () => {
    const before = "%USERPROFILE%\\bin;C:\\A;c:\\a\\";
    const pc = registry([PATHVAR(before)]);
    expect(await dev.run({ action: "path_add", folder: "C:\\New Tools\\" }, pc.ctx)).toMatchObject({
      ok: true,
      changed: true,
    });
    expect(pc.path()).toBe(`${before};C:\\New Tools`);
    expect(pc.store.get("path")!.kind).toBe("ExpandString");
    expect(
      await dev.run({ action: "path_add", folder: "c:\\users\\asha\\BIN" }, pc.ctx),
    ).toMatchObject({ changed: false });
    expect(await dev.run({ action: "path_dedupe" }, pc.ctx)).toMatchObject({
      removed: [{ entry: "c:\\a\\", why: "listed twice" }],
    });
    expect(await dev.run({ action: "path_remove", folder: "C:\\A" }, pc.ctx)).toMatchObject({
      removed: ["C:\\A"],
    });
    expect(pc.path()).toBe("%USERPROFILE%\\bin;C:\\New Tools");
    for (let i = 0; i < 3; i += 1)
      expect((await dev.run({ action: "undo_last" }, pc.ctx)).ok).toBe(true);
    expect(pc.path()).toBe(before);
    expect((await dev.run({ action: "undo_last" }, pc.ctx)).error).toMatch(/no change to undo/);
  });

  it("refuses unsafe folders, the machine PATH and what FRIDAY's setup keeps", async () => {
    const pc = registry(
      [
        PATHVAR(
          "C:\\Users\\asha\\AppData\\Local\\FRIDAY\\tools\\ffmpeg\\bin;C:\\Users\\asha\\AppData\\Local\\Programs\\nodejs",
        ),
      ],
      [PATHVAR("C:\\Windows")],
    );
    for (const folder of [
      "bin",
      "C:\\a;C:\\b",
      "\\\\server\\share",
      "C:\\gone",
      "\\Windows",
      'C:\\a"b',
      "",
    ])
      expect((await dev.run({ action: "path_add", folder }, pc.ctx)).ok, folder).toBe(false);
    expect((await dev.run({ action: "path_remove", folder: "C:\\Windows" }, pc.ctx)).error).toMatch(
      /machine PATH/,
    );
    for (const folder of [
      "C:\\Users\\asha\\AppData\\Local\\FRIDAY\\tools\\ffmpeg\\bin",
      "C:\\Users\\asha\\AppData\\Local\\Programs\\nodejs",
    ])
      expect(await dev.run({ action: "path_remove", folder }, pc.ctx)).toMatchObject({
        refused: true,
      });
    expect(pc.calls.every((call) => call["op"] === "read")).toBe(true);
  });

  it("sets and removes variables, hides secret values, and leaves Windows' own alone", async () => {
    const pc = registry([{ name: "MY_API_KEY", value: "old-secret-1", kind: "String" }]);
    const set = (name: string, value: string) =>
      dev.run({ action: "set_var", name, value }, pc.ctx);
    expect(await set("JAVA_HOME", "C:\\Java")).toMatchObject({
      ok: true,
      changes: [{ before: null, now: "C:\\Java" }],
    });
    expect((await set("TOOLS", "%JAVA_HOME%\\bin")).ok && pc.store.get("tools")!.kind).toBe(
      "ExpandString",
    );
    const secret = await set("MY_API_KEY", "new-secret-2");
    expect(secret.ok).toBe(true);
    expect(JSON.stringify(secret)).not.toMatch(/old-secret-1|new-secret-2/);
    for (const name of [
      "Path",
      "ComSpec",
      "windir",
      "COR_PROFILER",
      "FRIDAY_PYTHON",
      "a b",
      "1x",
      "",
    ])
      expect((await set(name, "x")).ok, name).toBe(false);
    expect((await set("A", "x\ny")).ok).toBe(false);
    expect(await dev.run({ action: "unset_var", name: "tools" }, pc.ctx)).toMatchObject({
      ok: true,
    });
    expect(pc.store.has("tools")).toBe(false);
    expect((await dev.run({ action: "unset_var", name: "tools" }, pc.ctx)).error).toMatch(
      /no variable/,
    );
  });

  it("changes nothing when another program was faster, for a change and for an undo", async () => {
    const pc = registry([PATHVAR("C:\\A")]);
    const { runtime } = pc.ctx.deps as {
      runtime: { runPowerShell: (s: string, p: Params) => Promise<Result> };
    };
    const ask = runtime.runPowerShell;
    runtime.runPowerShell = async (script, params) => {
      if (params["op"] === "write") pc.store.set("path", PATHVAR("C:\\Other"));
      return ask(script, params);
    };
    expect((await dev.run({ action: "path_add", folder: "C:\\B" }, pc.ctx)).error).toMatch(
      /another program/,
    );
    runtime.runPowerShell = ask;
    expect(pc.path()).toBe("C:\\Other");
    expect((await dev.run({ action: "undo_last" }, pc.ctx)).error).toMatch(/no change to undo/);
    expect((await dev.run({ action: "path_add", folder: "C:\\B" }, pc.ctx)).ok).toBe(true);
    pc.store.set("path", PATHVAR("C:\\Mine"));
    expect((await dev.run({ action: "undo_last" }, pc.ctx)).error).toMatch(/changed again/);
    expect(pc.path()).toBe("C:\\Mine");
  });

  it("keeps the old value when the helper was cut off, and knows what really happened", async () => {
    const pc = registry([PATHVAR("C:\\A")]);
    const inner = pc.ctx.deps.runtime.runPowerShell;
    let cut: "after" | "before" | "" = "after";
    pc.ctx.deps.runtime.runPowerShell = async (script: string, params: Params) => {
      if (params["op"] === "read" || !cut) return inner(script, params);
      if (cut === "after") await inner(script, params);
      return { ok: false, timedOut: true, error: "Stopped after 45 s." };
    };
    const run = (action: string, more: Params = {}) => dev.run({ action, ...more }, pc.ctx);
    expect(await run("path_add", { folder: "C:\\B" })).toMatchObject({
      ok: true,
      changed: true,
      note: expect.stringMatching(/did not finish telling/),
    });
    expect(pc.path()).toBe("C:\\A;C:\\B");
    // The undo is cut off as well, yet it did its work and does not stand in the way afterwards.
    expect(await run("undo_last")).toMatchObject({ ok: true, left: 0 });
    expect(pc.path()).toBe("C:\\A");
    cut = "before";
    expect(await run("path_add", { folder: "C:\\B" })).toMatchObject({ ok: false });
    expect((await run("undo_last")).error).toMatch(/no change to undo/);
  });

  it("hides a password whose name runs into the word before it", async () => {
    const pc = registry([
      { name: "PGPASSWORD", value: "hunter2-old", kind: "String" },
      { name: "NPMAUTHTOKEN", value: "abc-old", kind: "String" },
    ]);
    for (const name of ["PGPASSWORD", "NPMAUTHTOKEN"]) {
      const out = await dev.run({ action: "set_var", name, value: "brand-new" }, pc.ctx);
      expect(out.ok).toBe(true);
      expect(JSON.stringify(out)).not.toMatch(/-old|brand-new/);
    }
  });

  it("reads a .env that older PowerShell saved as UTF-16, and says so", async () => {
    fs.mkdirSync(path.join(root, "p"));
    fs.writeFileSync(path.join(root, "p", ".env"), Buffer.from("\ufeffA=1\r\nB=2\r\n", "utf16le"));
    const out = await dev.run({ action: "env_file_check", folder: "p" }, here());
    expect(out).toMatchObject({ ok: true, good: false, env: { keys: 2 } });
    expect(String(out["problems"])).toMatch(/UTF-16/);
    expect(String(out["problems"])).not.toMatch(/not KEY=value/);
  });

  it("gives a Python project a package name that works", () => {
    const { build } = lib<{ build: (k: string, n: string) => { files: Record<string, string> } }>(
      `${IDS.dev}/lib/templates.cjs`,
    );
    for (const name of ["class", "tests", "random"]) {
      const { files: made } = build("python", name);
      expect(Object.keys(made)).toContain(`${name}_app/__init__.py`);
      expect(made["tests/test_greet.py"]).toContain(`from ${name}_app import greet`);
      expect(made["tests/__init__.py"]).toBe("");
    }
    expect(Object.keys(build("python", "my-app").files)).toContain("my_app/__init__.py");
  });

  it("saves, shows, applies and deletes a profile, and undoes it as one step", async () => {
    const pc = registry([{ name: "APP_ENV", value: "live", kind: "String" }]);
    const run = (action: string, input: Params = {}) => dev.run({ action, ...input }, pc.ctx);
    expect(
      await run("save_profile", {
        name: "Work",
        variables: ["APP_ENV=development", "DB_TOKEN=abc=="],
      }),
    ).toMatchObject({ ok: true, variables: ["APP_ENV", "DB_TOKEN"] });
    const listed = await run("profiles");
    expect(listed).toMatchObject({ count: 1, profiles: [{ name: "Work", active: false }] });
    expect(JSON.stringify(listed)).not.toContain("abc==");
    expect(await run("apply_profile", { name: "work" })).toMatchObject({
      ok: true,
      profile: "Work",
    });
    expect(pc.store.get("db_token")!.value).toBe("abc==");
    expect(await run("profiles")).toMatchObject({ profiles: [{ active: true }] });
    expect((await run("undo_last")).ok).toBe(true);
    expect([pc.store.get("app_env")!.value, pc.store.has("db_token")]).toEqual(["live", false]);
    expect(
      (await run("save_profile", { name: "x", variables: ["Path=C:\\evil"] }))["refused"],
    ).toBe(true);
    expect((await run("apply_profile", { name: "home" })).error).toMatch(/Saved: Work/);
    expect(await run("save_profile", { name: "work", remove: true })).toMatchObject({
      ok: true,
      removed: "Work",
    });
    expect(await run("profiles")).toMatchObject({ count: 0 });
  });

  it("compares .env with its example and never shows a value", async () => {
    fs.mkdirSync(path.join(root, "app"));
    fs.writeFileSync(
      path.join(root, "app", ".env.example"),
      "API_URL=\nTOKEN=changeme\nPORT=3000\n",
    );
    fs.writeFileSync(
      path.join(root, "app", ".env"),
      '\uFEFF# mine\r\nexport API_URL=https://very-private.example\r\nTOKEN=changeme\r\nEMPTY=\r\nbroken line\r\nCERT="-----BEGIN\r\nINNER=not-a-key\r\n-----END"\r\nAPI_URL=again-private\r\n',
    );
    const out = await dev.run({ action: "env_file_check", folder: "app" }, here());
    expect(out).toMatchObject({
      ok: true,
      good: false,
      missing: ["PORT"],
      extra: ["EMPTY", "CERT"],
      env: { keys: 4 },
    });
    const text = JSON.stringify(out);
    expect(text).toMatch(/Listed twice[^"]*API_URL/);
    expect(text).toMatch(/not KEY=value: 5\./);
    expect(text).not.toMatch(/very-private|again-private|changeme|INNER|BEGIN/);
    expect(await dev.run({ action: "env_file_check", folder: "." }, here())).toMatchObject({
      ok: true,
      found: false,
    });
  });

  it("starts projects that pass their own test at once", async () => {
    for (const template of ["node", "api", "python", "web"]) {
      const out = await dev.run(
        { action: "new_project", name: `My-${template}`, template },
        here(),
      );
      expect(out.ok, template).toBe(true);
      const folder = String(out["folder"]);
      for (const file of out["files"] as string[]) {
        expect(fs.existsSync(path.join(folder, file)), file).toBe(true);
        expect(fs.readFileSync(path.join(folder, file), "utf8")).not.toMatch(/\bNAME\b|PKG/);
      }
      if (template === "web") continue;
      const python = process.platform === "win32" ? "python" : "python3";
      const [exe, args] =
        template === "python" ? [python, ["-m", "unittest"]] : [process.execPath, ["--test"]];
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !/^(NODE_|VITEST)/.test(key)),
      );
      const test = spawnSync(exe, args, { cwd: folder, encoding: "utf8", env, timeout: 60_000 });
      if (template === "python" && test.error) continue; // no Python on this machine
      expect(test.status, `${test.stdout}${test.stderr}`).toBe(0);
    }
    expect(await dev.run({ action: "new_project", name: "My-node" }, here())).toMatchObject({
      ok: false,
      exists: true,
    });
    for (const name of ["../up", "con", "a b", ""])
      expect((await dev.run({ action: "new_project", name }, here())).ok, name).toBe(false);
  }, 120_000);

  it("edits hosts through the administrator helper with checked values only", async () => {
    const helper = admin(() => ({ ok: true, entries: "127.0.0.1\tmyapp.test", backup: "b" }));
    const { ctx } = windows(() => ({ ok: true }), helper);
    const hosts = (input: Params) => dev.run({ action: "hosts_edit", ...input }, ctx);
    expect(await hosts({ host: "MyApp.test" })).toMatchObject({
      ok: true,
      entries: [{ host: "myapp.test", ip: "127.0.0.1" }],
    });
    expect(helper.seen[0]!.params).toMatchObject({
      op: "hosts",
      change: "add",
      host: "myapp.test",
      ip: "127.0.0.1",
    });
    for (const input of [
      { host: "a b" },
      { host: "x.test\n1.1.1.1 y" },
      { host: "localhost" },
      { host: "ok.test", ip: "300.1.1.1" },
      { host: "fe2.update.microsoft.com" },
      { host: "10.0.0.1" },
    ])
      expect((await hosts(input)).ok, JSON.stringify(input)).toBe(false);
    expect(helper.seen).toHaveLength(1);
  });
});

/* =========================================================== Private Files */

describe("Private Files", () => {
  const password = "a long enough phrase";
  const run = (action: string, input: Params, more: Params = {}) =>
    files.run({ action, ...input }, here(more));

  it("locks a file, proves it, and opens it again byte for byte", async () => {
    const data = crypto.randomBytes(2 * 1024 * 1024 + 5);
    fs.writeFileSync(path.join(root, "tax.bin"), data);
    const locked = await run("encrypt_file", { path: "tax.bin", password });
    expect(locked).toMatchObject({
      ok: true,
      checked: true,
      original: expect.stringMatching(/kept/),
      remember: expect.stringMatching(/nobody/),
    });
    const file = String(locked["out"]);
    expect(path.basename(file)).toBe("tax.bin.friday");
    expect(fs.readFileSync(file).includes("tax.bin")).toBe(false);
    expect(await run("check_encrypted", { path: file })).toMatchObject({
      locked: true,
      holds: "file",
    });
    expect(await run("check_encrypted", { path: "tax.bin" })).toMatchObject({ locked: false });
    expect((await run("encrypt_file", { path: "tax.bin", password }))["exists"]).toBe(true);
    expect((await run("decrypt_file", { path: file, password }))["exists"]).toBe(true);
    expect(
      (await run("decrypt_file", { path: file, password: "another phrase", to: "open" })).error,
    ).toMatch(/password is wrong/);
    const opened = await run("decrypt_file", { path: file, password, to: "open" });
    expect(fs.readFileSync(String(opened["out"])).equals(data)).toBe(true);
    expect(fs.readdirSync(root).sort()).toEqual(["open", "tax.bin", "tax.bin.friday"]);
    expect(jobs.list()).toEqual([]);
  });

  it("notices every kind of tampering and leaves nothing half-open", async () => {
    const V = lib<{
      lock: (o: Params) => AsyncIterable<Buffer>;
      unlock: (o: Params) => Promise<{ content: AsyncIterable<Buffer> }>;
      HEADER: number;
    }>(`${IDS.files}/lib/vault-format.cjs`);
    const cost = { log2N: 14, r: 8, p: 1 };
    const collect = async (source: AsyncIterable<Buffer>) => {
      const parts: Buffer[] = [];
      for await (const part of source) parts.push(part);
      return parts;
    };
    const content = Buffer.alloc(4096, "abcd");
    const parts = await collect(
      V.lock({ password, kind: "file", meta: { name: "a" }, cost, chunk: 1024, source: [content] }),
    );
    // Header, name, three full chunks and the last one.
    expect(parts).toHaveLength(6);
    const open = async (list: Buffer[]) =>
      Buffer.concat(
        await collect(
          (await V.unlock({ password, source: Readable.from([Buffer.concat(list)]) })).content,
        ),
      );
    expect((await open(parts)).equals(content)).toBe(true);
    const [head, name, a, b, c, last] = parts as [Buffer, Buffer, Buffer, Buffer, Buffer, Buffer];
    const flipped = Buffer.from(b);
    flipped[20]! ^= 1;
    const renamed = Buffer.from(head);
    renamed[9] = 1;
    for (const [what, list] of Object.entries({
      swapped: [head, name, b, a, c, last],
      dropped: [head, name, a, c, last],
      cut: [head, name, a, b, c],
      extended: [head, name, a, b, c, last, last],
      flipped: [head, name, a, flipped, c, last],
      header: [renamed, name, a, b, c, last],
    }))
      await expect(open(list), what).rejects.toThrow(/damaged|cut short/);
    // A header that asks for a huge amount of memory is refused, not obeyed.
    const greedy = Buffer.from(head);
    greedy[10] = 30;
    await expect(open([greedy, name])).rejects.toThrow(/damaged/);
  });

  it("locks an empty file and a file that ends on a chunk", async () => {
    for (const [name, size] of [
      ["empty.txt", 0],
      ["edge.bin", 1024 * 1024],
    ] as const) {
      fs.writeFileSync(path.join(root, name), Buffer.alloc(size, 7));
      expect((await run("encrypt_file", { path: name, password })).ok).toBe(true);
      const out = await run("decrypt_file", { path: `${name}.friday`, password, overwrite: true });
      expect(out).toMatchObject({ ok: true, bytes: size });
    }
  });

  it("locks a folder in one piece and puts it back, names in any script included", async () => {
    const dir = path.join(root, "diary");
    const long = `${"n".repeat(120)}.txt`;
    fs.mkdirSync(path.join(dir, "2026", "empty"), { recursive: true });
    fs.writeFileSync(path.join(dir, "2026", "नमस्ते ü.txt"), "hello");
    fs.writeFileSync(path.join(dir, long), Buffer.alloc(700, 1));
    fs.writeFileSync(path.join(dir, "zero"), "");
    const locked = await run("encrypt_folder", { path: "diary", password });
    expect(locked).toMatchObject({ ok: true, files: 3, skipped: [] });
    const opened = await run("decrypt_file", { path: String(locked["out"]), password, to: "back" });
    expect(opened).toMatchObject({ ok: true, kind: "folder", files: 3, folders: 2 });
    const list = (at: string) =>
      (fs.readdirSync(at, { recursive: true }) as string[])
        .map((n) => n.replaceAll("\\", "/"))
        .sort();
    expect(list(path.join(root, "back", "diary"))).toEqual(list(dir));
    expect(fs.readFileSync(path.join(root, "back", "diary", "2026", "नमस्ते ü.txt"), "utf8")).toBe(
      "hello",
    );
    expect(
      (await run("encrypt_folder", { path: "diary", password, out: "diary/in.friday" })).error,
    ).toMatch(/inside the folder/);
    expect((await run("encrypt_file", { path: "diary", password })).error).toMatch(
      /encrypt_folder/,
    );
  });

  it("never unpacks outside the folder it opens", () => {
    const { placeOf } = lib<{ placeOf: (d: string, r: string) => string }>(
      `${IDS.files}/lib/folder-pack.cjs`,
    );
    for (const bad of ["../x", "a/../../x", "/etc/x", "a//b", "a\\..\\b", "..", ".", "", "a\0b"])
      expect(() => placeOf(root, bad), bad).toThrow(/not allowed/);
    expect(placeOf(root, "a/b.txt")).toBe(path.join(root, "a", "b.txt"));
  });

  it("bins the original only when asked, typed twice, and nothing was left out", async () => {
    const binned: string[] = [];
    const trash = async (file: string) => void binned.push(path.basename(file));
    fs.writeFileSync(path.join(root, "a.txt"), "a");
    const bin = { path: "a.txt", password, binOriginal: true };
    expect((await run("encrypt_file", bin, { trash })).error).toMatch(/second time/);
    expect((await run("encrypt_file", { ...bin, passwordAgain: "other" }, { trash })).ok).toBe(
      false,
    );
    expect(
      (await run("encrypt_file", { ...bin, passwordAgain: password }, { trash: null })).error,
    ).toMatch(/desktop app only/);
    expect(fs.existsSync(path.join(root, "a.txt.friday"))).toBe(false);
    expect(await run("encrypt_file", { ...bin, passwordAgain: password }, { trash })).toMatchObject(
      { ok: true, original: expect.stringMatching(/Recycle Bin/) },
    );
    fs.mkdirSync(path.join(root, "proj"));
    fs.writeFileSync(path.join(root, "proj", "x.txt"), "x");
    fs.writeFileSync(path.join(root, "proj", ".env"), "KEY=1");
    expect(
      await run("encrypt_folder", { ...bin, path: "proj", passwordAgain: password }, { trash }),
    ).toMatchObject({
      ok: true,
      skipped: [{ path: ".env" }],
      warning: expect.stringMatching(/was not moved/),
    });
    expect(binned).toEqual(["a.txt"]);
  });

  it("does not take an original out of a folder FRIDAY may only read", async () => {
    const kept = path.join(root, "kept");
    fs.mkdirSync(kept);
    fs.writeFileSync(path.join(kept, "x.txt"), "x");
    const binned: string[] = [];
    const ctx = {
      root,
      folders: { workspace: root, read: [], write: [], readOnly: [kept] },
      deps: { jobs, trash: async (file: string) => void binned.push(file) },
    };
    const ask = { action: "encrypt_file", path: path.join(kept, "x.txt"), out: "x.txt.friday" };
    expect(
      await files.run({ ...ask, password, passwordAgain: password, binOriginal: true }, ctx),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/read-only.*Nothing was changed/) });
    expect(binned).toEqual([]);
    expect(await files.run({ ...ask, password }, ctx)).toMatchObject({ ok: true });
  });

  it("refuses weak passwords, and Stop ends the work without a trace", async () => {
    fs.writeFileSync(path.join(root, "a.txt"), "a");
    for (const weak of ["", "short", "aaaaaaaaaaaa"])
      expect((await run("encrypt_file", { path: "a.txt", password: weak })).ok, weak).toBe(false);
    const halted = createJobs({ isHalted: () => true });
    expect(await run("encrypt_file", { path: "a.txt", password }, { jobs: halted })).toMatchObject({
      ok: false,
      halted: true,
    });
    fs.writeFileSync(path.join(root, "big.bin"), Buffer.alloc(8 * 1024 * 1024));
    const work = run("encrypt_file", { path: "big.bin", password });
    await until(() => jobs.list().length === 1);
    jobs.stopAll("halted");
    expect((await work).error).toMatch(/Stopped/);
    expect(fs.readdirSync(root).sort()).toEqual(["a.txt", "big.bin"]);
  });

  it("makes the codes of RFC 6238, for all three hashes", () => {
    const totp = lib<{
      code: (r: Params, now: number) => { code: string; secondsLeft: number };
      read: (t: string) => { record?: Params; error?: string };
    }>(`${IDS.files}/lib/totp.cjs`);
    const base32 = (text: string) => {
      let bits = "";
      for (const byte of Buffer.from(text)) bits += byte.toString(2).padStart(8, "0");
      return (bits.match(/.{1,5}/g) ?? [])
        .map((five) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[parseInt(five.padEnd(5, "0"), 2)])
        .join("");
    };
    const seed = (n: number) => "1234567890".repeat(7).slice(0, n);
    for (const [algorithm, n, at, code] of [
      ["SHA1", 20, 59, "94287082"],
      ["SHA256", 32, 59, "46119246"],
      ["SHA512", 64, 59, "90693936"],
      ["SHA1", 20, 1111111109, "07081804"],
      ["SHA256", 32, 1234567890, "91819424"],
      ["SHA512", 64, 20000000000, "47863826"],
    ] as const)
      expect(
        totp.code({ key: base32(seed(n)), algorithm, digits: 8, period: 30 }, at * 1000).code,
      ).toBe(code);
    expect(
      totp.read(
        "otpauth://totp/Example:me%40mail.test?secret=gezd%20gnbvgy3tqojqgezdgnbvgy3tqojq&issuer=Example&digits=8&period=60&algorithm=SHA256",
      ).record,
    ).toEqual({
      algorithm: "SHA256",
      digits: 8,
      period: 60,
      issuer: "Example",
      account: "me@mail.test",
      key: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
    });
    for (const bad of [
      "otpauth://hotp/x?secret=GEZDGNBVGY3TQOJQ",
      "short",
      "0189 not base32 at all",
      "otpauth://totp/x?secret=GEZDGNBVGY3TQOJQ&digits=4",
    ])
      expect(totp.read(bad).error, bad).toBeTruthy();
  });

  it("keeps two-step keys in the vault and never answers with a key", async () => {
    const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    const added = await run("otp_add", { name: "Git Hub", secret });
    expect(added).toMatchObject({ ok: true, name: "git-hub" });
    expect((await run("otp_add", { name: "git hub", secret }))["exists"]).toBe(true);
    expect(await run("otp_list", {})).toMatchObject({ names: ["git-hub"] });
    const code = await run("otp_code", { name: "GIT HUB" }, { now: () => 59_000 });
    expect(code).toMatchObject({ ok: true, sensitive: true, code: "287082", secondsLeft: 1 });
    expect(JSON.stringify([added, code])).not.toContain(secret);
    expect((await run("otp_code", { name: "bank" })).ok).toBe(false);
  });
});

/* ============================================================= Local Share */

describe("Local Share", () => {
  /** This machine's own address on a real network, never loopback; a machine without one skips, visibly. */
  const lan = Object.values(os.networkInterfaces())
    .flat()
    .find((row) => row && row.family === "IPv4" && !row.internal)?.address;
  const onLan = (more: Params = {}) => ({
    root,
    deps: {
      jobs,
      platform: "linux",
      isHome: (ip: string) => ip === lan,
      routeAddress: async () => lan,
      openPath: null,
      ...more,
    },
  });
  type Answer = { status: number; body: Buffer; headers: http.IncomingHttpHeaders };
  const ask = (url: string, options: http.RequestOptions = {}, body?: Buffer) =>
    new Promise<Answer>((resolve, reject) => {
      const req = http.request(url, { agent: false, ...options }, (res) => {
        const parts: Buffer[] = [];
        res.on("data", (part: Buffer) => parts.push(part));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(parts),
            headers: res.headers,
          }),
        );
        res.on("error", reject);
      });
      req.on("error", reject);
      req.end(body);
    });

  it.skipIf(!lan)(
    "sends the named file once over this machine's network address, then closes the port",
    async () => {
      const data = crypto.randomBytes(300_000);
      fs.writeFileSync(path.join(root, "फ़ोटो 1.jpg"), data);
      fs.writeFileSync(path.join(root, "secret.txt"), "no");
      const opened: string[] = [];
      const ctx = onLan({ openPath: async (file: string) => (opened.push(file), "") });
      const out = await share.run({ action: "share_file", path: "फ़ोटो 1.jpg" }, ctx);
      expect(out).toMatchObject({ ok: true, qrOnScreen: true });
      const link = new URL(String(out["link"]));
      expect(link.hostname).toBe(lan);
      expect(link.pathname).toMatch(/^\/[\w-]{22}$/);
      expect(opened).toEqual([out["qrFile"]]);
      expect(fs.readFileSync(opened[0]!).subarray(1, 4).toString()).toBe("PNG");
      expect(jobs.list()).toHaveLength(1);
      // Listening on that one address only: the same port on loopback is closed.
      await expect(
        new Promise((resolve, reject) =>
          net
            .connect(Number(link.port), "127.0.0.1")
            .once("connect", resolve)
            .once("error", reject),
        ),
      ).rejects.toThrow(/ECONNREFUSED/);
      const page = await ask(link.href);
      expect(page.status).toBe(200);
      expect(page.body.toString()).toContain("फ़ोटो 1.jpg");
      expect(page.headers["content-security-policy"]).toMatch(/default-src 'none'/);
      // The link is the key, so neither the status nor the job list carries it.
      const status = await share.run({ action: "share_status" }, ctx);
      expect(status).toMatchObject({ count: 1, shares: [{ files: [{ downloaded: false }] }] });
      expect(JSON.stringify([status, jobs.list()])).not.toContain(link.pathname.slice(1));
      for (const bad of [
        "/",
        "/x/0",
        `${link.pathname}/1`,
        `${link.pathname}/0/..%2f`,
        `${link.pathname}/../secret.txt`,
      ])
        expect((await ask(`http://${link.host}${bad}`)).status, bad).toBe(404);
      // A page elsewhere that points its own name at this address is not answered.
      await expect(ask(link.href, { headers: { host: "evil.example" } })).rejects.toThrow();
      const file = await ask(`${link.href}/0`);
      expect(file.body.equals(data)).toBe(true);
      expect(file.headers["content-disposition"]).toContain(
        `filename*=UTF-8''${encodeURIComponent("फ़ोटो 1.jpg")}`,
      );
      await until(() => jobs.list().length === 0);
      await expect(ask(link.href)).rejects.toThrow();
      await until(() => !fs.existsSync(opened[0]!));
      expect(await share.run({ action: "share_status" }, ctx)).toMatchObject({ count: 0 });
    },
  );

  it.skipIf(!lan)("takes files from the phone into one folder, under safe new names", async () => {
    const notes: string[] = [];
    const out = await share.run(
      { action: "receive_file", count: 3 },
      {
        ...onLan({ maxBytes: 1000 }),
        services: { notify: (_t: string, body: string) => notes.push(body), jobs },
      },
    );
    const link = String(out["link"]);
    expect((await ask(link)).body.toString()).toContain('type="file"');
    const send = (name: string, body: Buffer, headers: Params = {}) =>
      ask(
        `${link}/upload`,
        {
          method: "POST",
          headers: {
            "x-file-name": encodeURIComponent(name),
            "content-length": body.length,
            ...headers,
          } as http.OutgoingHttpHeaders,
        },
        body,
      );
    expect((await send("../../up.txt", Buffer.from("one"))).status).toBe(200);
    expect((await send("up.txt", Buffer.from("two"))).status).toBe(200);
    expect((await send("big.bin", Buffer.alloc(1001))).status).toBe(413);
    expect((await send(".env", Buffer.from("x"))).status).toBe(200);
    const dir = path.join(root, "downloads");
    await until(() => jobs.list().length === 0);
    expect(
      fs
        .readdirSync(dir)
        .filter((name) => !name.includes("Zone"))
        .sort(),
    ).toEqual(["env", "up (1).txt", "up.txt"]);
    expect(fs.readFileSync(path.join(dir, "up (1).txt"), "utf8")).toBe("two");
    expect(fs.existsSync(path.join(root, "up.txt"))).toBe(false);
    expect(notes).toEqual([`3 files from the phone: ${dir}`]);
  });

  it.skipIf(!lan)(
    "ends with Stop everything, with time, with share_stop and after many wrong addresses",
    async () => {
      fs.writeFileSync(path.join(root, "a.txt"), "a");
      const start = async (more: Params = {}) => {
        const out = await share.run({ action: "share_file", path: "a.txt" }, onLan(more));
        expect(out.ok).toBe(true);
        return out;
      };
      let out = await start();
      expect(jobs.stopAll("halted")).toBe(1);
      await expect(ask(String(out["link"]))).rejects.toThrow();
      out = await start({ expiryMs: 60 });
      await until(() => jobs.list().length === 0);
      await expect(ask(String(out["link"]))).rejects.toThrow();
      out = await start();
      expect((await share.run({ action: "share_stop", id: "job-none" }, onLan())).ok).toBe(false);
      expect(await share.run({ action: "share_stop" }, onLan())).toMatchObject({
        ok: true,
        stopped: 1,
      });
      await expect(ask(String(out["link"]))).rejects.toThrow();
      out = await start();
      const origin = new URL(String(out["link"])).origin;
      for (let i = 0; i < 20; i += 1) await ask(`${origin}/guess${i}`).catch(() => null);
      await until(() => jobs.list().length === 0);
      const halted = createJobs({ isHalted: () => true });
      expect(
        await share.run({ action: "share_file", path: "a.txt" }, onLan({ jobs: halted })),
      ).toMatchObject({ ok: false, halted: true });
    },
  );

  it.skipIf(!lan)("cuts an upload off when it is stopped, and keeps no half file", async () => {
    const out = await share.run({ action: "receive_file" }, onLan());
    const link = new URL(String(out["link"]));
    const socket = net.connect(Number(link.port), lan!);
    socket.on("error", () => {});
    socket.write(
      `POST ${link.pathname}/upload HTTP/1.1\r\nHost: ${link.host}\r\nX-File-Name: half.bin\r\nContent-Length: 5000\r\n\r\nstart`,
    );
    const dir = path.join(root, "downloads");
    await until(() => fs.readdirSync(dir).length === 1);
    jobs.stopAll("halted");
    await until(() => fs.readdirSync(dir).length === 0);
    socket.destroy();
  });

  it("shares on a private network only", async () => {
    fs.writeFileSync(path.join(root, "a.txt"), "a");
    const at = (category: string | null) =>
      share.run(
        { action: "share_file", path: "a.txt" },
        windows(
          () => (category ? { ok: true, category, name: "Cafe" } : { ok: false, error: "no" }),
          {
            routeAddress: async () => "192.168.1.5",
            interfaces: () => ({
              "Wi-Fi": [{ family: "IPv4", internal: false, address: "192.168.1.5" }],
            }),
            openPath: null,
          },
        ).ctx,
      );
    expect(await at("Public")).toMatchObject({ ok: false, publicNetwork: true });
    expect(await at(null)).toMatchObject({ ok: false, publicNetwork: true });
    expect(jobs.list()).toEqual([]);
  });

  it("picks the home address and nothing else", () => {
    const { choose, isHome } = lib<{
      choose: (i: Params, p: string | null) => { address: string } | null;
      isHome: (ip: string) => boolean;
    }>(`${IDS.share}/lib/address.cjs`);
    const row = (address: string, internal = false) => [{ family: "IPv4", internal, address }];
    const all = {
      Loopback: row("127.0.0.1", true),
      "vEthernet (WSL)": row("172.20.0.1"),
      Tailscale: row("100.101.1.1"),
      Ethernet: row("192.168.1.9"),
      "Wi-Fi": row("192.168.1.5"),
    };
    expect(choose(all, "192.168.1.5")?.address).toBe("192.168.1.5");
    expect(choose(all, "100.101.1.1")?.address).toBe("192.168.1.9");
    for (const vpn of ["ProtonVPN", "CloudflareWARP", "Mullvad"])
      expect(choose({ [vpn]: row("10.2.0.2"), ...all }, "10.2.0.2")?.address, vpn).toBe(
        "192.168.1.9",
      );
    expect(choose({ Mobile: row("49.36.10.2"), Loopback: all.Loopback }, null)).toBeNull();
    expect(["10.0.0.1", "172.31.0.1", "192.168.0.1"].every(isHome)).toBe(true);
    expect(["127.0.0.1", "172.32.0.1", "169.254.1.1", "8.8.8.8", "::1", ""].some(isHome)).toBe(
      false,
    );
  });

  it("opens at most three shares, also when they are asked for at the same moment", async () => {
    fs.writeFileSync(path.join(root, "a.txt"), "a");
    const ctx = onLan();
    const out = await Promise.all(
      [1, 2, 3, 4, 5].map(() => share.run({ action: "share_file", path: "a.txt" }, ctx)),
    );
    expect(out.filter((row) => row.ok)).toHaveLength(3);
    expect(jobs.list()).toHaveLength(3);
    expect(await share.run({ action: "share_stop" }, ctx)).toMatchObject({ ok: true, stopped: 3 });
  });

  it("refuses folders, credentials and too much, and cleans the names a phone sends", async () => {
    fs.mkdirSync(path.join(root, "dir"));
    expect((await share.run({ action: "share_file", path: "dir" }, onLan())).error).toMatch(/zip/);
    fs.writeFileSync(path.join(root, ".env"), "K=1");
    expect((await share.run({ action: "share_file", path: ".env" }, onLan())).error).toMatch(
      /credentials/,
    );
    fs.closeSync(fs.openSync(path.join(root, "huge.bin"), "w"));
    fs.truncateSync(path.join(root, "huge.bin"), 2 * 1024 ** 3 + 1);
    expect((await share.run({ action: "share_file", path: "huge.bin" }, onLan())).error).toMatch(
      /one share takes 2/,
    );
    const { safeName, disposition } = lib<{
      safeName: (n: string) => string;
      disposition: (n: string) => string;
    }>(`${IDS.share}/lib/server.cjs`);
    for (const [raw, name] of [
      ["..%2F..%2Fwin.ini", "win.ini"],
      ["C%3A%5Cx%5Ca.txt", "a.txt"],
      ["a%3Ab.txt", "a_b.txt"],
      ["NUL.txt", "_NUL.txt"],
      ["%E2%80%AEgpj.exe", "_gpj.exe"],
      ["x.exe.%20.", "x.exe"],
      ["COM%C2%B9.txt", "_COM\u00b9.txt"],
      [`a.${"x".repeat(18)}%20yy`, `a.${"x".repeat(18)}`],
      ["%", "file"],
    ])
      expect(safeName(raw!), raw).toBe(name);
    expect(safeName(`${"a".repeat(400)}.jpeg`)).toHaveLength(145);
    expect(disposition('a"\r\nSet-Cookie: x.txt')).not.toMatch(/[\r\n]/);
    // NTFS allows half of a character in a name; it must not end the download.
    expect(disposition("a\ud800.txt")).toContain("filename*=UTF-8''a%EF%BF%BD.txt");
  });
});

/* ================================================================ helpers */

describe("the PowerShell helpers", () => {
  const scripts = Object.values(IDS).flatMap((id) => {
    const dir = path.join(ROOT, id, "ps");
    return fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => path.join(dir, name)) : [];
  });
  const text = (name: string) =>
    fs.readFileSync(
      scripts.find((file) => file.endsWith(name))!,
      "utf8",
    );

  it("never build a command from text, touch protection, or write machine settings", () => {
    expect(scripts).toHaveLength(5);
    for (const file of scripts) {
      const body = fs.readFileSync(file, "utf8");
      expect(body, file).not.toMatch(
        /Invoke-Expression|\biex\b|Set-MpPreference|Add-MpPreference|ExclusionPath|setx/i,
      );
    }
    expect(text("env.ps1")).not.toMatch(/LocalMachine\.(?:CreateSubKey|OpenSubKey\([^)]*\$true)/);
    // Only the administrator helper may stop a service, and it starts it again whatever happens.
    expect(
      scripts
        .filter((file) => /Stop-Service/.test(fs.readFileSync(file, "utf8")))
        .map((file) => path.basename(file)),
    ).toEqual(["admin.ps1"]);
    expect(text("admin.ps1")).toMatch(/finally \{ Start-Service -Name Spooler \}/);
    expect(text("admin.ps1")).toMatch(/CreateNew/);
  });

  const shell = ["pwsh", "powershell"].find(
    (exe) => spawnSync(exe, ["-NoProfile", "-Command", "exit 0"], { timeout: 60_000 }).status === 0,
  );
  it.skipIf(!shell)(
    `read a file name from the servicing log in both quotes${shell ? "" : " (skipped: no PowerShell on this machine)"}`,
    () => {
      const line = text("admin.ps1").match(/if \((\$line -match '\['.*?)\) \{ \$name/)![1];
      const read = (said: string) =>
        spawnSync(
          shell!,
          [
            "-NoProfile",
            "-Command",
            `$line = @'\n${said}\n'@\nif (${line}) { [Console]::Out.Write($Matches[1]) }`,
          ],
          { encoding: "utf8", timeout: 60_000 },
        ).stdout;
      expect(read(`[SR] Cannot repair member file [l:36{18}]"Amd64\\A.DPB" of prncacla.inf`)).toBe(
        "Amd64\\A.DPB",
      );
      expect(read("[SR] Cannot repair member file [l:13]'opencl.dll' of Example")).toBe(
        "opencl.dll",
      );
    },
    120_000,
  );
  it.skipIf(!shell)(
    `parse with the PowerShell parser${shell ? "" : " (skipped: no PowerShell on this machine)"}`,
    () => {
      for (const file of scripts) {
        const quoted = file.replace(/'/g, "''");
        const out = spawnSync(
          shell!,
          [
            "-NoProfile",
            "-Command",
            `$e=$null;$t=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${quoted}',[ref]$t,[ref]$e);$e | ForEach-Object { $_.Message }`,
          ],
          { encoding: "utf8", timeout: 60_000 },
        );
        expect(out.stdout.trim(), file).toBe("");
      }
    },
    180_000,
  );
});
