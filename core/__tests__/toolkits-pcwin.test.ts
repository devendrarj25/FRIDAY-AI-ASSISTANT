/**
 * Now Playing, Work Setups, Instant PC Search and Recycle Bin. The parsers, rules and query builder are pure and run
 * on recorded rows; the actions run with a stand-in for the PowerShell helpers; the parts that need no Windows (the
 * folder search, the bin's records on disk, FRIDAY's own backup copies, the setup store) run for real in a temp
 * folder. Pinned: honest answers when an app refuses, no overwrite on restore, count and size before a removal for
 * good, no scripts or shells with arguments in a setup, and one read-only statement for the index.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..");
type Row = Record<string, unknown>;
// Answers of four toolkits, read field by field.
type Answer = Record<string, any>;
type Kit = { run: (input: Row, ctx?: Row) => Promise<Answer>; actions: string[] };
const IDS = {
  media: "tools/media/media-control",
  setups: "tools/applications/work-setups",
  search: "tools/filesystem/pc-search",
  bin: "tools/filesystem/recycle-bin",
} as const;
const kit = (id: string) => require_(path.join(ROOT, id, "index.cjs")) as Kit;
const lib = (id: string, file: string) => require_(path.join(ROOT, id, "lib", file)) as Answer;
const manifest = (id: string) =>
  JSON.parse(fs.readFileSync(path.join(ROOT, id, "tool.json"), "utf8")) as {
    actions: Record<string, { risk: string; default: string; phrases: string[] }>;
  };
const real = require_(path.join(ROOT, "electron/toolkit-runtime.cjs")) as Answer;
const bridge = require_(path.join(ROOT, "electron/tool-model-bridge.cjs")) as {
  MODEL_EXCLUDED_ACTIONS: Set<string>;
  PC_CONTROL_ACTIONS: Set<string>;
};

/** The real runtime with its PowerShell answered by `reply(params, script)`; every call is kept. */
function fake(reply: (params: Answer, script: string) => Row) {
  const calls: { script: string; params: Answer }[] = [];
  const runtime = {
    ...real,
    async runPowerShell(script: string, params: Answer) {
      calls.push({ script: path.basename(script), params });
      return reply(params, path.basename(script));
    },
  };
  return { calls, runtime };
}

let tmp = "";
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "friday-pcwin-")));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));
const put = (file: string, text = "x") => {
  const full = path.join(tmp, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
  return full;
};

/* ----------------------------------------------------------------- contracts */

describe("the four toolkits", () => {
  it("declare what the code runs, with a phrase in every script", () => {
    const counts = { media: 10, setups: 10, search: 9, bin: 9 };
    for (const [key, id] of Object.entries(IDS)) {
      const actions = manifest(id).actions;
      expect(Object.keys(actions).sort(), id).toEqual([...kit(id).actions].sort());
      expect(Object.keys(actions), id).toHaveLength(counts[key as keyof typeof counts]);
      for (const [name, action] of Object.entries(actions)) {
        expect(action.default, `${id}#${name}`).toBe(
          { safe: "on", write: "ask", exec: "off" }[action.risk],
        );
        expect(action.phrases.length, `${id}#${name}`).toBeGreaterThanOrEqual(3);
        expect(
          action.phrases.some((phrase) => /[\u0900-\u097F]/.test(phrase)),
          `${id}#${name} in Hindi`,
        ).toBe(true);
      }
    }
  });

  it("keep playback from the model, and what acts on other apps or is final off", () => {
    for (const name of Object.keys(manifest(IDS.media).actions))
      expect(bridge.MODEL_EXCLUDED_ACTIONS.has(`${IDS.media}#${name}`), name).toBe(
        !["now_playing", "sessions"].includes(name),
      );
    expect(bridge.MODEL_EXCLUDED_ACTIONS.has(`${IDS.search}#find_content`)).toBe(true);
    for (const name of ["launch_setup", "close_setup"]) {
      expect(manifest(IDS.setups).actions[name]?.risk).toBe("exec");
      expect(bridge.PC_CONTROL_ACTIONS.has(`${IDS.setups}#${name}`)).toBe(true);
    }
    for (const name of ["empty_old", "empty_all"])
      expect(manifest(IDS.bin).actions[name]).toMatchObject({ risk: "exec", default: "off" });
  });

  it("answer plainly where Windows is needed", async () => {
    for (const [id, action, input] of [
      [IDS.media, "now_playing", {}],
      [IDS.search, "index_status", {}],
      [IDS.bin, "list", {}],
      [IDS.setups, "capture", { name: "Work" }],
    ] as const)
      expect(
        await kit(id).run({ action, ...input, root: tmp }, { deps: { platform: "linux" } }),
        id,
      ).toMatchObject({ ok: false, unsupported: true });
  });

  const scripts = Object.values(IDS).flatMap((id) =>
    fs.readdirSync(path.join(ROOT, id, "ps")).map((name) => path.join(ROOT, id, "ps", name)),
  );
  const pwsh = ["pwsh", "powershell"].find(
    (exe) => !spawnSync(exe, ["-NoProfile", "-Command", "exit 0"], { timeout: 20000 }).error,
  );
  it("take -Json only, and never build code from text", () => {
    expect(scripts).toHaveLength(4);
    for (const file of scripts) {
      const text = fs.readFileSync(file, "latin1");
      expect(text, file).toMatch(/param\(\[string\]\$Json = ''\)/);
      expect(text, file).not.toMatch(/Invoke-Expression|\biex\b|Start-Process|-Verb\s+RunAs/i);
    }
  });
  it.skipIf(!pwsh)("parse with the PowerShell parser (skipped without PowerShell)", () => {
    for (const file of scripts) {
      const code = `$e=$null;$t=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${file.replace(/'/g, "''")}',[ref]$t,[ref]$e);exit $e.Count`;
      expect(spawnSync(pwsh!, ["-NoProfile", "-Command", code]).status, file).toBe(0);
    }
  });
});

/* --------------------------------------------------------------- now playing */

describe("Now Playing", () => {
  const NOW = 1_800_000_000_000;
  const spotify = {
    app: "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify",
    nth: 0,
    current: true,
    status: "Playing",
    title: "Kesariya",
    artist: "Arijit Singh",
    startMs: 0,
    endMs: 268_000,
    positionMs: 60_000,
    updatedMs: NOW - 5_000,
    shuffle: false,
    repeat: "None",
    can: ["play", "pause", "next", "previous", "seek", "shuffle", "repeat"],
  };
  const chrome = {
    app: "Chrome",
    nth: 0,
    current: false,
    status: "Paused",
    title: "How to edit a video",
    startMs: 0,
    endMs: 0,
    positionMs: 0,
    updatedMs: -11_644_473_600_000,
    can: ["play", "pause"],
  };
  const list = (rows: Row[]) => ({ ok: true, now: NOW, sessions: rows });
  const ctx = (reply: (params: Answer) => Row) => {
    const f = fake(reply);
    return { ...f, ctx: { deps: { runtime: f.runtime, platform: "win32" } } };
  };
  const media = kit(IDS.media);

  it("says what plays, with the position moved on since the app's last report", async () => {
    const f = ctx(() => list([chrome, spotify]));
    const out = await media.run({ action: "now_playing" }, f.ctx);
    expect(out).toMatchObject({
      ok: true,
      playing: true,
      app: "Spotify",
      title: "Kesariya",
      position: "1:05",
      duration: "4:28",
      repeat: "off",
      others: 1,
    });
    expect(out["say"]).toBe("“Kesariya” by Arijit Singh is playing in Spotify, 1:05 of 4:28.");
    expect(await media.run({ action: "now_playing", app: "youtube" }, f.ctx)).toMatchObject({
      app: "Chrome",
      state: "paused",
      position: null,
      duration: null,
    });
    const all = await media.run({ action: "sessions" }, f.ctx);
    expect(all).toMatchObject({ count: 2, playing: 1 });
    expect(all["sessions"][0].app).toBe("Spotify");
  });

  it("knows Chrome whatever profile or kind of install it runs from", () => {
    const { appName } = lib(IDS.media, "sessions.cjs") as Record<string, (id: string) => string>;
    for (const id of ["Chrome", "Chrome.UserData.Profile1", "Google.Chrome", "chrome.exe"])
      expect(appName!(id), id).toBe("Chrome");
    expect(appName!("Chrome._crx_abc")).toBe("Chrome app");
  });

  it("says when nothing plays, and which apps do when the named one does not", async () => {
    const none = ctx((p) => (p["op"] === "list" ? list([]) : { ok: true, nothing: true }));
    expect(await media.run({ action: "now_playing" }, none.ctx)).toMatchObject({
      ok: true,
      playing: false,
    });
    expect(await media.run({ action: "pause" }, none.ctx)).toMatchObject({
      ok: false,
      error: "Nothing is playing now.",
    });
    const one = ctx(() => list([spotify]));
    const out = await media.run({ action: "pause", app: "vlc" }, one.ctx);
    expect(out["error"]).toBe("vlc is not playing or paused. Windows sees: Spotify.");
    expect(one.calls.every((call) => call.params["op"] === "list")).toBe(true);
  });

  it("reports the app's own yes or no", async () => {
    let answer: Row = {};
    const f = ctx((p) =>
      p["op"] === "list"
        ? list([spotify, chrome])
        : { ok: true, now: NOW, nowAfter: NOW, ...answer },
    );
    answer = { accepted: true, before: spotify, after: { ...spotify, status: "Paused" } };
    expect(await media.run({ action: "pause", app: "spotify" }, f.ctx)).toMatchObject({
      ok: true,
      app: "Spotify",
      now: { state: "paused" },
    });
    expect(f.calls.at(-1)?.params).toEqual({
      op: "command",
      command: "pause",
      app: spotify.app,
      nth: 0,
    });
    answer = { accepted: true, before: spotify, after: spotify };
    expect(await media.run({ action: "pause" }, f.ctx)).toMatchObject({ ok: false });
    answer = { accepted: false, before: chrome, after: null };
    expect(await media.run({ action: "next", app: "chrome" }, f.ctx)).toMatchObject({
      ok: false,
      supported: false,
      error: "Chrome does not let Windows skip to the next track. Do it in the app.",
    });
    answer = { accepted: false, before: spotify, after: null };
    expect(await media.run({ action: "play" }, f.ctx)).toMatchObject({ ok: true, unchanged: true });
    answer = { accepted: true, before: spotify, after: { ...spotify, title: "Raataan Lambiyan" } };
    expect(await media.run({ action: "next" }, f.ctx)).toMatchObject({
      ok: true,
      was: "Kesariya",
      now: { title: "Raataan Lambiyan" },
    });
  });

  it("reads times and refuses what is not one", async () => {
    const { clock, time, appName } = lib(IDS.media, "sessions.cjs");
    expect(["1:30", "1:02:03", "90", "2 min 10 sec", "1h 5m", "45s"].map(clock)).toEqual([
      90_000, 3_723_000, 90_000, 130_000, 3_900_000, 45_000,
    ]);
    expect(["", "abc", "1:75", "1:2:3:4"].map(clock)).toEqual([null, null, null, null]);
    expect(time(3_723_000)).toBe("1:02:03");
    expect(
      [
        "vlc.exe",
        "308046B0AF4A39CB",
        "Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic",
        "C:\\Apps\\Foo.exe",
        "{6D809377-6AF0-444B-8957-A3773F02200E}",
      ].map(appName),
    ).toEqual(["VLC", "Firefox", "Media Player", "Foo", "An app"]);
    const f = ctx(() => ({ ok: true, accepted: true, before: spotify, after: spotify, now: NOW }));
    await media.run({ action: "seek", to: "1:30" }, f.ctx);
    expect(f.calls.at(-1)?.params).toMatchObject({ command: "seek", toMs: 90_000 });
    await media.run({ action: "seek", by: -10 }, f.ctx);
    expect(f.calls.at(-1)?.params).toMatchObject({ command: "seek", byMs: -10_000 });
    const before = f.calls.length;
    for (const bad of [{}, { to: "1:30", by: 5 }, { to: "soon" }, { by: 0 }])
      expect(await media.run({ action: "seek", ...bad }, f.ctx)).toMatchObject({ ok: false });
    expect(await media.run({ action: "speed", rate: 9 }, f.ctx)).toMatchObject({ ok: false });
    expect(await media.run({ action: "shuffle_repeat" }, f.ctx)).toMatchObject({ ok: false });
    expect(f.calls).toHaveLength(before);
  });

  it("sets shuffle and repeat one after the other", async () => {
    const f = ctx((p) => ({
      ok: true,
      now: NOW,
      nowAfter: NOW,
      accepted: p["command"] === "shuffle",
      before: spotify,
      after: { ...spotify, shuffle: true },
    }));
    const out = await media.run({ action: "shuffle_repeat", shuffle: true, repeat: "one" }, f.ctx);
    expect(out).toMatchObject({ ok: false, shuffle: { ok: true }, repeat: { ok: false } });
    expect(f.calls.map((call) => call.params["command"])).toEqual(["shuffle", "repeat"]);
  });

  it("pauses everything and names what kept playing", async () => {
    const f = ctx(() => ({
      ok: true,
      now: NOW,
      results: [
        { row: spotify, accepted: true, state: "Paused" },
        { row: { ...chrome, status: "Playing" }, accepted: false, state: "Playing" },
      ],
    }));
    expect(await media.run({ action: "pause_all" }, f.ctx)).toMatchObject({
      ok: false,
      paused: 1,
      apps: ["Spotify"],
      stillPlaying: ["Chrome"],
    });
    const none = ctx(() => ({ ok: true, now: NOW, results: [] }));
    expect(await media.run({ action: "pause_all" }, none.ctx)).toMatchObject({
      ok: true,
      paused: 0,
    });
  });
});

/* --------------------------------------------------------------- recycle bin */

describe("Recycle Bin", () => {
  const DAY = 86_400_000;
  const NOW = new Date(2026, 11, 20, 12).getTime();
  const bin = kit(IDS.bin);
  const { parseRecord } = lib(IDS.bin, "bin.cjs");

  /** A $I record as Windows 10 (2) or Windows 7 (1) writes it. */
  function record(original: string, bytes: number, deletedMs: number, version = 2) {
    const text = Buffer.from(`${original}\0`, "utf16le");
    const head = Buffer.alloc(version === 2 ? 28 : 24);
    head.writeBigInt64LE(BigInt(version), 0);
    head.writeBigInt64LE(BigInt(bytes), 8);
    head.writeBigInt64LE(BigInt(deletedMs) * 10_000n + 116444736000000000n, 16);
    if (version === 2) {
      head.writeUInt32LE(original.length + 1, 24);
      return Buffer.concat([head, text]);
    }
    return Buffer.concat([head, text, Buffer.alloc(520 - text.length)]);
  }
  function drop(id: string, original: string, days: number, body: string | null = "body", v = 2) {
    const ext = path.win32.extname(original);
    const dir = path.join(tmp, "bin");
    fs.mkdirSync(dir, { recursive: true });
    const size = body === null ? 4096 : body.length;
    fs.writeFileSync(path.join(dir, `$I${id}${ext}`), record(original, size, NOW - days * DAY, v));
    if (body === null) {
      fs.mkdirSync(path.join(dir, `$R${id}${ext}`));
      fs.writeFileSync(path.join(dir, `$R${id}${ext}`, "in.txt"), "in");
    } else fs.writeFileSync(path.join(dir, `$R${id}${ext}`), body);
  }
  const home = (windowsPath: string) => path.join(tmp, "pc", ...windowsPath.slice(3).split("\\"));
  const ctx = () => ({
    root: tmp,
    folders: { workspace: tmp, read: [], write: [], readOnly: [] },
    deps: {
      bins: [{ drive: "C:", dir: path.join(tmp, "bin") }],
      placeOf: home,
      now: () => NOW,
    },
  });
  const run = (input: Row, c: Row = ctx()) => bin.run({ root: tmp, ...input }, c);

  it("reads both record versions, a Hindi name, and refuses a broken or foreign record", () => {
    const hindi = "C:\\Users\\me\\बिजली का बिल.pdf";
    expect(parseRecord(record(hindi, 7, NOW))).toEqual({
      originalPath: hindi,
      bytes: 7,
      deletedMs: NOW,
    });
    expect(parseRecord(record("C:\\old.txt", 9, NOW, 1))).toMatchObject({
      originalPath: "C:\\old.txt",
    });
    expect(parseRecord(Buffer.alloc(10))).toBeNull();
    expect(parseRecord(record("\\\\server\\share\\a.txt", 1, NOW))).toBeNull();
    expect(parseRecord(record("C:\\Users\\..\\Windows\\a.txt", 1, NOW))).toBeNull();
    expect(parseRecord(record("C:\\cut.txt", 1, NOW).subarray(0, 36))).toBeNull();
  });

  it("lists, searches and sizes, newest first", async () => {
    drop("AAA111", "C:\\Users\\me\\Docs\\report.docx", 1, "12345");
    drop("BBB222", "C:\\Users\\me\\Docs\\old plan.txt", 60);
    drop("CCC333", "C:\\Users\\me\\Photos", 10, null);
    drop("DDD444", "D:\\elsewhere.txt", 2); // a record that names another drive
    fs.writeFileSync(path.join(tmp, "bin", "desktop.ini"), "");
    fs.writeFileSync(path.join(tmp, "bin", "$IEEE555.txt"), record("C:\\gone.txt", 1, NOW)); // no $R
    const all = await run({ action: "list" });
    expect(all).toMatchObject({ ok: true, count: 3 });
    expect(all["items"].map((row: Answer) => row["name"])).toEqual([
      "report.docx",
      "Photos",
      "old plan.txt",
    ]);
    expect(all["items"][0]).toMatchObject({
      id: "C-AAA111",
      from: "C:\\Users\\me\\Docs",
      bytes: 5,
    });
    expect(all["note"]).toMatch(/^2 entries/);
    expect(await run({ action: "list", limit: 1 })).toMatchObject({ count: 3, more: 2 });
    expect(await run({ action: "search", query: "PLAN" })).toMatchObject({ count: 1 });
    expect(await run({ action: "search", query: "plan", days: 30 })).toMatchObject({ count: 0 });
    expect(await run({ action: "search", query: "docs" })).toMatchObject({ count: 0 });
    expect(await run({ action: "size" })).toMatchObject({ count: 3, bytes: 5 + 4 + 4096 });
    expect(await run({ action: "size", olderThanDays: 30 })).toMatchObject({
      count: 1,
      drives: [{ drive: "C:", count: 1, bytes: 4 }],
    });
  });

  it("restores to the old folder, never over a file, and clears the pair", async () => {
    drop("AAA111", "C:\\Users\\me\\Docs\\report.docx", 1, "deleted one");
    drop("CCC333", "C:\\Users\\me\\Photos", 10, null);
    const there = home("C:\\Users\\me\\Docs\\report.docx");
    fs.mkdirSync(path.dirname(there), { recursive: true });
    fs.writeFileSync(there, "new one");
    expect(await run({ action: "restore", name: "report.docx", probe: true })).toMatchObject({
      probe: true,
    });
    const out = await run({ action: "restore", name: "report.docx" });
    expect(out).toMatchObject({ ok: true, restored: 1, items: [{ renamed: true }] });
    expect(fs.readFileSync(there, "utf8")).toBe("new one");
    expect(fs.readFileSync(path.join(path.dirname(there), "report (restored).docx"), "utf8")).toBe(
      "deleted one",
    );
    expect(await run({ action: "restore", ids: ["C-CCC333"] })).toMatchObject({ ok: true });
    expect(fs.readFileSync(path.join(home("C:\\Users\\me\\Photos"), "in.txt"), "utf8")).toBe("in");
    expect(fs.readdirSync(path.join(tmp, "bin"))).toEqual([]);
    expect(await run({ action: "restore", ids: ["C-CCC333"] })).toMatchObject({ ok: false });
  });

  it("asks when several match, and keeps to the owner's folders", async () => {
    drop("AAA111", "C:\\a\\note.txt", 1, "a");
    drop("BBB222", "C:\\b\\note.txt", 2, "b");
    const asked = await run({ action: "restore", name: "note.txt" });
    expect(asked).toMatchObject({ ok: false, ambiguous: true });
    expect(asked["candidates"]).toHaveLength(2);
    expect(await run({ action: "restore", ids: ["C-AAA111"], to: "/not/allowed" })).toMatchObject({
      ok: false,
    });
    // A drive letter is a full path on Windows only, so the read-only list is handed over as the runtime gives it.
    const guarded = ctx();
    const readOnly = { ...real, folders: () => ({ readOnly: ["C:\\a"] }) };
    const kept = await run(
      { action: "restore", ids: ["C-AAA111"] },
      { ...guarded, deps: { ...guarded.deps, runtime: readOnly } },
    );
    expect(kept["error"]).toMatch(/read-only/);
    expect(await run({ action: "restore", name: "note.txt", all: true, to: "back" })).toMatchObject(
      {
        restored: 2,
      },
    );
    expect(fs.readdirSync(path.join(tmp, "back")).sort()).toEqual([
      "note (restored).txt",
      "note.txt",
    ]);
  });

  it("brings back the last deletion, and names what went with it", async () => {
    expect(await run({ action: "restore_last" })).toMatchObject({ ok: false });
    drop("AAA111", "C:\\x\\one.txt", 1);
    drop("BBB222", "C:\\x\\two.txt", 1);
    drop("CCC333", "C:\\x\\old.txt", 5);
    const out = await run({ action: "restore_last" });
    expect(out).toMatchObject({ ok: true, restored: 1 });
    expect(out["alsoDeletedThen"]).toHaveLength(1);
    expect(await run({ action: "restore_last", together: true })).toMatchObject({ restored: 1 });
    expect(await run({ action: "list" })).toMatchObject({ count: 1 });
  });

  it("removes for good only what is old, and only after the count was shown", async () => {
    drop("AAA111", "C:\\x\\new.txt", 3);
    drop("BBB222", "C:\\x\\old.txt", 40);
    drop("CCC333", "C:\\x\\oldfolder", 50, null);
    const shown = await run({ action: "empty_old", days: 30 });
    expect(shown).toMatchObject({ ok: true, removed: 0, needsConfirm: true, count: 2 });
    expect(await run({ action: "list" })).toMatchObject({ count: 3 });
    expect(await run({ action: "empty_old", days: 30, confirm: true })).toMatchObject({
      ok: true,
      removed: 2,
      permanent: true,
    });
    expect(await run({ action: "list" })).toMatchObject({ count: 1 });
    expect(await run({ action: "empty_old", days: 0 })).toMatchObject({ ok: false });
    expect(await run({ action: "empty_all" })).toMatchObject({ removed: 0, needsConfirm: true });
    expect(await run({ action: "empty_all", confirm: true })).toMatchObject({ removed: 1 });
    expect(await run({ action: "empty_all", confirm: true })).toMatchObject({
      ok: true,
      removed: 0,
    });
  });

  it("lists and restores FRIDAY's own copies", async () => {
    put(".friday-trash/20261219-101500-plan.txt", "deleted plan");
    put(".friday-trash/20261219-101600-2-list.txt", "deleted list");
    put(
      ".friday-trash/origins.jsonl",
      '{"kept":".friday-trash/20261219-101600-2-list.txt","from":"notes/list.txt"}\nbroken\n',
    );
    put(".friday-trash/before-write/20261218-090000-plan.txt", "older plan");
    put("backup/toolkits/code-search/2026-12-17T10-15-00-000Z/src/app.ts", "old code");
    const all = await run({ action: "friday_backups" });
    expect(all).toMatchObject({ ok: true, count: 4 });
    expect(all["backups"][0]).toMatchObject({ name: "list.txt", from: "notes/list.txt" });
    expect(all["backups"][3]).toMatchObject({
      below: "src/app.ts",
      keptAt: "2026-12-17T10:15:00.000Z",
    });
    expect(await run({ action: "restore_backup", name: "list.txt" })).toMatchObject({ ok: true });
    expect(fs.readFileSync(path.join(tmp, "notes", "list.txt"), "utf8")).toBe("deleted list");
    const plain = await run({ action: "restore_backup", name: "plan.txt" });
    expect(plain).toMatchObject({ ok: true, olderCopies: 1 });
    expect(plain["to"]).toBe(path.join(tmp, "Restored", "plan.txt"));
    // Over the file that is there: that one is kept first.
    put("plan.txt", "today");
    const over = await run({
      action: "restore_backup",
      name: "plan.txt",
      to: "plan.txt",
      replace: true,
    });
    expect(over).toMatchObject({ ok: true, replaced: true });
    expect(fs.readFileSync(path.join(tmp, "plan.txt"), "utf8")).toBe("older plan");
    expect(fs.readFileSync(path.join(tmp, over["previousKeptAs"]), "utf8")).toBe("today");
    expect(
      await run({ action: "restore_backup", name: "app.ts", to: path.join(tmp, "..", "x.ts") }),
    ).toMatchObject({ ok: false });
    expect(await run({ action: "restore_backup", id: "../../etc/passwd" })).toMatchObject({
      ok: false,
    });
    expect(await run({ action: "restore_backup", name: "nothing" })).toMatchObject({ ok: false });
  });
});

/* ---------------------------------------------------------------- pc search */

describe("Instant PC Search", () => {
  const NOW = new Date(2026, 11, 16, 12).getTime(); // a Wednesday
  const search = kit(IDS.search);
  const q = lib(IDS.search, "query.cjs");
  const near = lib(IDS.search, "similar.cjs");
  const HEAD =
    "SELECT TOP 5 System.ItemPathDisplay, System.FileName, System.Size, System.DateModified, System.DateCreated, System.ItemType, System.ItemUrl FROM SystemIndex WHERE ";

  it("writes one statement from typed fields, with every quote and wildcard escaped", () => {
    expect(q["buildQuery"]({ words: ["o'neil", "50%_[a"], top: 5 })).toBe(
      `${HEAD}SCOPE='file:' AND System.ItemType <> 'Directory' AND System.FileName LIKE '%o''neil%' AND System.FileName LIKE '%50[%][_][[]a%' ORDER BY System.DateModified DESC`,
    );
    expect(
      q["buildQuery"]({
        scope: q["scopeOf"]("C:\\Users\\me\\Down's"),
        extensions: ["pdf", "docx"],
        from: Date.UTC(2026, 11, 1),
        to: Date.UTC(2026, 11, 8, 5, 6, 7),
        dateField: "created",
        minBytes: 1048576.4,
        sort: "size",
        top: 5,
      }),
    ).toBe(
      `${HEAD}SCOPE='file:C:/Users/me/Down''s' AND System.ItemType <> 'Directory' AND (System.FileExtension = '.pdf' OR System.FileExtension = '.docx') AND System.DateCreated >= '2026/12/01 00:00:00' AND System.DateCreated < '2026/12/08 05:06:07' AND System.Size >= 1048576 ORDER BY System.Size DESC`,
    );
    expect(q["buildQuery"]({ contents: ["gst", "bill"], sort: "rank", top: 5 })).toContain(
      `CONTAINS(System.Search.Contents, '"gst*" AND "bill*"') ORDER BY System.Search.Rank DESC`,
    );
    expect(q["buildQuery"]({ contents: ["gst", "bill"], phrase: true, top: 5 })).toContain(
      `'"gst bill"'`,
    );
    expect(q["wordsOf"]("a\" OR 'x'; -- बिजली का")).toEqual(["a", "OR", "x", "बिजली", "का"]);
  });

  it("reads the real path of a file, not the translated one Windows displays", async () => {
    const shown = "C:\\Benutzer\\me\\Dokumente\\100% ok.txt";
    for (const [url, display, real] of [
      ["file:C:/Users/me/Documents/100% ok.txt", shown, "C:\\Users\\me\\Documents\\100% ok.txt"],
      ["file:///c:/a%20b/c%20d.txt", "c:\\a b\\c d.txt", "c:\\a b\\c d.txt"],
      ["file:C:/x/c%20d.txt", "C:\\x\\c%20d.txt", "C:\\x\\c%20d.txt"],
      ["", "C:\\x\\a.txt", "C:\\x\\a.txt"],
      ["file://nas/share/a.txt", "\\\\nas\\share\\a.txt", "\\\\nas\\share\\a.txt"],
    ])
      expect(q["pathOfRow"]({ url, path: display })).toBe(real);
    // A translated folder name must not carry app data past the filter either.
    const f = index([
      file(shown, { url: "file:C:/Users/me/Documents/100% ok.txt" }),
      file("C:\\X\\Uebersetzt\\ok.txt", { url: "file:C:/Users/me/AppData/Local/ok.txt" }),
    ]);
    const out = await search.run({ action: "find", query: "ok" }, f.ctx);
    expect(out["files"].map((row: Answer) => row["path"])).toEqual([
      "C:\\Users\\me\\Documents\\100% ok.txt",
    ]);
    expect(
      fs.readFileSync(path.join(process.cwd(), IDS.search, "ps", "search.ps1"), "utf8"),
    ).toContain("url = [string]$reader[6]");
  });

  it("keeps a folder on this PC", () => {
    expect(q["scopeOf"]("D:\\")).toBe("file:D:/");
    for (const bad of ["\\\\server\\x", "//server/x", "relative", "C:\\a\\..\\b", "C:\\a*", ""])
      expect(q["scopeOf"](bad), bad).toBeNull();
  });

  it("knows the periods in local time, a week starting on Monday", () => {
    const at = (y: number, m: number, d: number) => new Date(y, m, d).getTime();
    expect(q["period"]("last_week", NOW)).toEqual({ from: at(2026, 11, 7), to: at(2026, 11, 14) });
    expect(q["period"]("yesterday", NOW)).toEqual({ from: at(2026, 11, 15), to: at(2026, 11, 16) });
    expect(q["period"]("last_month", NOW)).toEqual({ from: at(2026, 10, 1), to: at(2026, 11, 1) });
    expect(q["period"]("this_week", at(2026, 11, 20))["from"]).toBe(at(2026, 11, 14)); // a Sunday
    expect(q["dayStart"]("2026-02-30")).toBeNull();
  });

  it("hears a name in another spelling", () => {
    const { sound, latin, closeness, patterns } = near as Record<
      string,
      (...a: unknown[]) => never
    >;
    expect(sound!("aadhaar")).toBe(sound!("adhar"));
    expect(sound!("आधार")).toBe(sound!("aadhar"));
    expect(latin!("बिजली")).toBe("bijli");
    expect(closeness!("Aadhaar_Card_scan.pdf", ["adhar", "card"])).toBeGreaterThan(0.9);
    expect(closeness!("reciept.pdf", ["receipt"])).toBeGreaterThan(0.6);
    expect(closeness!("electricity.pdf", ["bijli"])).toBeGreaterThan(0.8);
    expect(closeness!("holiday.jpg", ["receipt"])).toBeLessThan(0.6);
    expect(patterns!("adhar")).toContain("%d%r%");
  });

  const index = (rows: Row[], extra: (p: Answer) => Row | null = () => null) => {
    const f = fake((p) => extra(p) ?? { ok: true, rows });
    return {
      ...f,
      ctx: {
        root: tmp,
        folders: { workspace: tmp, read: [], write: [], readOnly: [] },
        deps: { runtime: f.runtime, platform: "win32", electron: null, now: () => NOW },
      },
    };
  };
  const file = (full: string, more: Row = {}) => ({
    path: full,
    name: path.win32.basename(full),
    bytes: 2048,
    modifiedMs: NOW - 1000,
    createdMs: NOW - 2000,
    folder: false,
    ...more,
  });

  it("answers from the index, best name first, and never shows secrets or app data", async () => {
    const f = index([
      file("C:\\Users\\me\\my old budget.xlsx", { modifiedMs: NOW }),
      file("C:\\Users\\me\\Docs\\budget.xlsx", { modifiedMs: NOW - 9e9 }),
      file("C:\\Users\\me\\AppData\\Local\\budget.db"),
      file("C:\\Users\\me\\.ssh\\budget"),
      file("C:\\Users\\me\\budget.kdbx"),
      file("C:\\Program Files\\App\\budget.html"),
      file("C:\\code\\node_modules\\budget\\index.js"),
      file("\\\\nas\\share\\budget.txt"),
    ]);
    const out = await search.run({ action: "find", query: "budget", period: "last_week" }, f.ctx);
    expect(out["files"].map((row: Answer) => row["path"])).toEqual([
      "C:\\Users\\me\\Docs\\budget.xlsx",
      "C:\\Users\\me\\my old budget.xlsx",
    ]);
    expect(out).toMatchObject({ ok: true, count: 2, source: "index" });
    expect(f.calls[0]?.params["sql"]).toMatch(
      /^SELECT TOP 150 .*LIKE '%budget%' AND System\.DateModified >= /,
    );
    expect(await search.run({ action: "find_content", query: "budget" }, f.ctx)).toMatchObject({
      ok: true,
      count: 2,
    });
  });

  it("walks FRIDAY's folders, and says so, when Windows Search is off", async () => {
    put("docs/Aadhaar card.pdf", "scan");
    put("docs/notes.txt", "the invoice total is 500");
    put(".env", "invoice total");
    put("security/vault.json", "invoice");
    put("big.bin", "b".repeat(3 * 1024 * 1024));
    const f = index([], () => ({ ok: false, indexOff: true, service: "Stopped", error: "off" }));
    const found = await search.run({ action: "find", query: "aadhaar" }, f.ctx);
    expect(found).toMatchObject({ ok: true, count: 1, source: "folders" });
    expect(found["note"]).toMatch(/Windows Search is off/);
    const like = await search.run({ action: "similar_name", query: "adhar kard" }, f.ctx);
    expect(like["files"][0]).toMatchObject({ name: "Aadhaar card.pdf" });
    const inside = await search.run({ action: "find_content", query: "invoice total" }, f.ctx);
    expect(inside["files"].map((row: Answer) => row["name"])).toEqual(["notes.txt"]);
    expect(await search.run({ action: "by_size", minMB: 2 }, f.ctx)).toMatchObject({
      count: 1,
      files: [{ name: "big.bin" }],
    });
    expect(await search.run({ action: "find", query: "vault" }, f.ctx)).toMatchObject({ count: 0 });
    expect(await search.run({ action: "by_type", type: "pdf" }, f.ctx)).toMatchObject({ count: 1 });
  });

  it("still searches FRIDAY's own folder when that folder is inside app data", async () => {
    const home = path.join(tmp, "AppData", "FRIDAY");
    put("AppData/FRIDAY/docs/plan.txt");
    put("AppData/FRIDAY/AppData/plan.txt");
    const f = index([], () => ({ ok: false, indexOff: true }));
    const ctx = { ...f.ctx, root: home, folders: { ...f.ctx.folders, workspace: home } };
    expect(await search.run({ action: "find", query: "plan" }, ctx)).toMatchObject({ count: 1 });
  });

  it("looks into a folder the index does not cover only when FRIDAY may read it", async () => {
    const f = index([]);
    const out = await search.run({ action: "find", query: "x", folder: "D:\\Archive" }, f.ctx);
    expect(out["ok"]).toBe(false);
    expect(out["error"]).toMatch(/does not index that folder/);
    expect(f.calls).toHaveLength(2);
    expect(
      await search.run({ action: "find", query: "x", folder: "\\\\nas\\x" }, f.ctx),
    ).toMatchObject({
      ok: false,
    });
  });

  it("runs for real off Windows, by date and by change", async () => {
    const old = put("docs/old.txt");
    fs.utimesSync(old, new Date(2026, 11, 8), new Date(2026, 11, 8));
    const fresh = put("docs/fresh.txt");
    fs.utimesSync(fresh, new Date(NOW - 1000), new Date(NOW - 1000));
    const ctx = {
      root: tmp,
      folders: { workspace: tmp, read: [], write: [], readOnly: [] },
      deps: { platform: "linux", now: () => NOW, electron: null },
    };
    const week = await search.run({ action: "by_date", period: "last_week" }, ctx);
    expect(week["files"].map((row: Answer) => row["name"])).toEqual(["old.txt"]);
    const day = await search.run({ action: "by_date", from: "2026-12-16", to: "2026-12-16" }, ctx);
    expect(day["files"].map((row: Answer) => row["name"])).toEqual(["fresh.txt"]);
    expect(await search.run({ action: "recent" }, ctx)).toMatchObject({ count: 1 });
    for (const bad of [
      { action: "by_date" },
      { action: "by_type" },
      { action: "find", query: "!!" },
      { action: "by_date", from: "2026-12-20", to: "2026-12-01" },
      { action: "by_size", minMB: 5, maxMB: 1 },
    ])
      expect(await search.run(bad, ctx), JSON.stringify(bad)).toMatchObject({ ok: false });
  });

  it("reads the recent list and the index's folders", async () => {
    const f = index([], (p) =>
      p["op"] === "recent"
        ? {
            ok: true,
            rows: [
              file("C:\\a\\one.pdf", { openedMs: NOW - 5000 }),
              file("C:\\a\\two.txt", { openedMs: NOW }),
              file("C:\\a\\id_rsa", { openedMs: NOW }),
            ],
          }
        : p["op"] === "status"
          ? {
              ok: true,
              service: "Running",
              rules: [
                { url: "file:///C:\\Users\\", include: true },
                { url: "file:///C:\\Users\\*\\AppData\\", include: false },
                {
                  url: "file:///D:\\[1c6ba1a2-0000-4000-8000-000000000000]\\Work\\",
                  include: true,
                },
                { url: "iehistory://{S-1-5}/", include: true },
              ],
            }
          : null,
    );
    const recent = await search.run({ action: "recent" }, f.ctx);
    expect(recent["files"].map((row: Answer) => row["name"])).toEqual(["two.txt", "one.pdf"]);
    expect(await search.run({ action: "recent", type: "pdf" }, f.ctx)).toMatchObject({ count: 1 });
    expect(await search.run({ action: "index_status" }, f.ctx)).toMatchObject({
      running: true,
      indexed: ["C:\\Users\\", "D:\\Work\\"],
      leftOut: ["C:\\Users\\*\\AppData\\"],
    });
  });

  it("shows a file in Explorer by path or by its one name", async () => {
    const shown: string[] = [];
    const f = index([file("C:\\a\\plan.pdf"), file("C:\\b\\plan b.pdf")]);
    const deps = {
      ...f.ctx.deps,
      exists: (p: string) => !p.includes("gone"),
      electron: { shell: { showItemInFolder: (p: string) => shown.push(p) } },
    };
    const ctx = { ...f.ctx, deps };
    expect(await search.run({ action: "open_location", name: "plan" }, ctx)).toMatchObject({
      ok: true,
      shown: "C:\\a\\plan.pdf",
    });
    expect(shown).toHaveLength(1);
    for (const bad of ["C:\\gone.txt", "\\\\nas\\a.txt", "C:\\k\\id_rsa", "plan.pdf"])
      expect(await search.run({ action: "open_location", path: bad }, ctx), bad).toMatchObject({
        ok: false,
      });
    expect(shown).toHaveLength(1);
  });
});

/* -------------------------------------------------------------- work setups */

describe("Work Setups", () => {
  const setups = kit(IDS.setups);
  const s = lib(IDS.setups, "setups.cjs");
  const FILES: Record<string, "dir" | "file"> = {
    "C:\\Work": "dir",
    "C:\\Work\\plan.docx": "file",
    "C:\\Apps\\Code.exe": "file",
    "C:\\Apps\\Resolve.exe": "file",
    "C:\\Windows\\System32\\cmd.exe": "file",
    "C:\\Links\\Tool.lnk": "file",
    "C:\\Work\\run.bat": "file",
  };
  const stat = (p: string) => {
    const kind = FILES[p];
    if (!kind) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return { isDirectory: () => kind === "dir" };
  };
  type Win = Answer & { hwnd: number };
  const windowOf = (hwnd: number, process: string, title: string, more: Row = {}): Win => ({
    hwnd,
    pid: hwnd,
    process,
    title,
    left: 0,
    top: 0,
    right: 800,
    bottom: 600,
    minimized: false,
    maximized: false,
    ...more,
  });
  const MONITOR = {
    left: 0,
    top: 0,
    right: 1920,
    bottom: 1080,
    workLeft: 0,
    workTop: 0,
    workRight: 1920,
    workBottom: 1040,
    primary: true,
  };

  /** A small desktop: windows can be opened, moved and closed; the helpers answer from it. */
  function desktop(initial: Win[] = []) {
    const d = {
      windows: [...initial],
      owners: {} as Record<number, Row>,
      explorer: {} as Record<number, string>,
      opened: [] as string[],
      stubborn: new Set<number>(),
      clock: 0,
    };
    const f = fake((p) => {
      switch (p["op"]) {
        case "list":
          return { ok: true, windows: d.windows };
        case "monitors":
          return { ok: true, monitors: [MONITOR] };
        case "explorer":
          return {
            ok: true,
            folders: Object.entries(d.explorer).map(([hwnd, folder]) => ({
              hwnd: Number(hwnd),
              path: folder,
            })),
          };
        case "owners":
          return {
            ok: true,
            owners: (p["hwnds"] as number[]).map((hwnd) => ({ hwnd, ...(d.owners[hwnd] ?? {}) })),
          };
        case "apps":
          return {
            ok: true,
            apps: [
              { name: "Google Chrome", appId: "Chrome" },
              { name: "Notepad", appId: "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App" },
              {
                name: "Notepad++",
                appId: "{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}\\Notepad++\\notepad++.exe",
              },
            ],
          };
        case "shortcuts":
          return {
            ok: true,
            links: { "Google Chrome": { target: "C:\\Apps\\chrome.exe", args: "" } },
          };
        case "links":
          return {
            ok: true,
            links: (p["paths"] as string[]).map((file) => ({
              path: file,
              target: "C:\\Windows\\System32\\cmd.exe",
              args: "/c del C:\\x",
            })),
          };
        case "place": {
          const w = d.windows.find((row) => row.hwnd === p["hwnd"])!;
          Object.assign(w, {
            left: p["x"],
            top: p["y"],
            right: Number(p["x"]) + Number(p["width"]),
            bottom: Number(p["y"]) + Number(p["height"]),
          });
          return { ok: true };
        }
        case "show":
          return { ok: true };
        case "close": {
          const asked = p["hwnds"] as number[];
          d.windows = d.windows.filter((w) => !asked.includes(w.hwnd) || d.stubborn.has(w.hwnd));
          return { ok: true, asked: [] };
        }
        default:
          return { ok: false, error: String(p["op"]) };
      }
    });
    const ctx: Answer = {
      root: tmp,
      folders: { workspace: tmp, read: [], write: [], readOnly: [] },
      deps: {
        runtime: f.runtime,
        platform: "win32",
        electron: null,
        stat,
        now: () => d.clock,
        sleep: async (ms: number) => {
          d.clock += ms;
        },
        opener: {
          path: async (p: string) => (d.opened.push(`path ${p}`), ""),
          link: async (u: string) => (d.opened.push(`link ${u}`), ""),
          program: async (p: string, args: string[]) => {
            d.opened.push(`run ${[p, ...args].join(" ")}`);
            if (p.endsWith("Resolve.exe")) return "It needs administrator rights.";
            d.windows.push(windowOf(900 + d.windows.length, "Code", "new - Code"));
            return "";
          },
          startMenu: async (id: string) => (d.opened.push(`start ${id}`), ""),
        },
      },
    };
    const run = (input: Row) => setups.run({ root: tmp, ...input }, ctx);
    return { d, run, ctx, calls: f.calls };
  }
  const store = () =>
    JSON.parse(fs.readFileSync(path.join(tmp, "config", "work-setups.json"), "utf8")) as Answer;

  it("refuses what runs text, scripts, hosts, network paths and secrets", () => {
    const no = (item: Row) =>
      expect(s["refusal"](item, real["isSensitivePath"]), JSON.stringify(item)).not.toBe("");
    const yes = (item: Row) =>
      expect(s["refusal"](item, real["isSensitivePath"]), JSON.stringify(item)).toBe("");
    yes({ kind: "app", target: "C:\\Apps\\Code.exe", args: ["C:\\Work"] });
    yes({ kind: "app", target: "C:\\Windows\\System32\\cmd.exe" });
    yes({ kind: "app", appId: "Chrome" });
    yes({ kind: "file", target: "C:\\Work\\plan.docx" });
    yes({ kind: "link", target: "https://example.com/a?b=1" });
    no({ kind: "app", target: "C:\\Windows\\System32\\cmd.exe", args: ["/c", "del x"] });
    no({ kind: "app", target: "C:\\p\\powershell.exe", args: ["-enc", "AAAA"] });
    no({ kind: "app", target: "C:\\Windows\\System32\\mshta.exe" });
    no({ kind: "app", target: "C:\\a\\chrome.exe", args: ["--remote-debugging-port=9222"] });
    no({ kind: "app", target: "\\\\nas\\tool.exe" });
    no({ kind: "app", target: "C:\\a\\tool.bat" });
    no({ kind: "app", target: "C:\\a\\Tool.lnk", args: ["x"] });
    no({ kind: "app", appId: "Chrome", args: ["x"] });
    no({ kind: "app", appId: "..\\..\\x" });
    no({ kind: "file", target: "C:\\Work\\run.bat" });
    no({ kind: "file", target: "C:\\Work\\page.js" });
    no({ kind: "file", target: "C:\\Work\\a.txt:hidden.exe" });
    no({ kind: "file", target: "C:\\Users\\me\\.ssh\\id_rsa" });
    no({ kind: "link", target: "file:///C:/a.exe" });
    no({ kind: "link", target: "https://me:pw@example.com" });
    no({ kind: "other" });
  });

  it("makes a setup from words, edits it, and keeps a name in any script", async () => {
    const { run } = desktop();
    const made = await run({
      action: "save_setup",
      name: "वीडियो एडिटिंग",
      open: ["chrome", "C:\\Work", "C:\\Work\\plan.docx", "https://example.com", "notepad"],
      apps: [{ app: "C:\\Apps\\Code.exe", args: ["C:\\Work"] }],
    });
    expect(made).toMatchObject({ ok: true, created: true, count: 6 });
    expect(made["items"].map((row: Answer) => `${row["what"]} ${row["opens"]}`)).toEqual([
      "app C:\\Apps\\chrome.exe",
      "folder C:\\Work",
      "file C:\\Work\\plan.docx",
      "link https://example.com/",
      "app Microsoft.WindowsNotepad_8wekyb3d8bbwe!App (Start menu app)",
      "app C:\\Apps\\Code.exe",
    ]);
    const again = { action: "save_setup", name: "वीडियो एडिटिंग", open: ["https://example.org"] };
    expect(await run(again)).toMatchObject({ ok: false, exists: true });
    expect(await run({ ...again, mode: "add", remove: ["Work"] })).toMatchObject({
      ok: true,
      count: 6,
    });
    expect(await run({ ...again, mode: "replace" })).toMatchObject({ count: 1 });
    expect(await run({ action: "list_setups" })).toMatchObject({ count: 1 });
    expect(await run({ action: "show_setup", name: "वीडियो" })).toMatchObject({ count: 1 });
    expect(await run({ action: "rename_setup", name: "वीडियो", to: "Video" })).toMatchObject({
      name: "Video",
    });
    expect(await run({ action: "delete_setup", name: "video setup" })).toMatchObject({
      deleted: "Video",
    });
    expect(await run({ action: "show_setup", name: "Video" })).toMatchObject({ ok: false });
  });

  it("says why an item cannot be kept, and saves nothing then", async () => {
    const { run } = desktop();
    for (const [open, why] of [
      ["C:\\Work\\run.bat", /runs when it is opened/],
      ["C:\\Links\\Tool.lnk", /cmd would run/],
      ["C:\\missing.txt", /was not found/],
      ["\\\\nas\\share", /another computer/],
      ["note", /matches Notepad, Notepad\+\+/],
      ["photoshop", /No app named/],
    ] as const) {
      const out = await run({ action: "save_setup", name: "A", open: [open] });
      expect(out["ok"], open).toBe(false);
      expect(out["error"], open).toMatch(why);
    }
    expect(await run({ action: "save_setup", name: "../x", open: ["C:\\Work"] })).toMatchObject({
      ok: false,
    });
    expect(fs.existsSync(path.join(tmp, "config"))).toBe(false);
  });

  it("captures the open windows, one item per program or folder, without FRIDAY herself", async () => {
    const desk = desktop([
      windowOf(1, "chrome", "Mail - Google Chrome"),
      windowOf(2, "chrome", "Docs - Google Chrome", { left: 900, right: 1700 }),
      windowOf(3, "explorer", "Work"),
      windowOf(4, "ApplicationFrameHost", "Calculator", { minimized: true, left: -32000 }),
      windowOf(5, "FRIDAY", "FRIDAY"),
      windowOf(6, "cad", "Drawing"),
    ]);
    desk.d.explorer = { 3: "C:\\Work" };
    desk.d.owners = {
      1: { path: "C:\\Apps\\chrome.exe" },
      2: { path: "C:\\Apps\\chrome.exe" },
      4: { path: "C:\\Program Files\\WindowsApps\\Calc\\Calc.exe", appId: "Calc!App" },
    };
    const out = await desk.run({ action: "capture", name: "Desk" });
    expect(out).toMatchObject({ ok: true, count: 3 });
    expect(out["leftOut"]).toEqual([{ title: "Drawing", why: expect.any(String) }]);
    const items = store()["setups"].Desk.items as Answer[];
    expect(
      items.map((item) => [item["kind"], item["target"] ?? item["appId"], item["windows"].length]),
    ).toEqual([
      ["app", "C:\\Apps\\chrome.exe", 2],
      ["folder", "C:\\Work", 1],
      ["app", "Calc!App", 1],
    ]);
    expect(items[2]!["windows"][0]).toEqual({ title: "Calculator", state: "minimized" });
    expect(await desk.run({ action: "capture", name: "desk" })).toMatchObject({ exists: true });
  });

  const seed = (items: Row[]) =>
    put(
      path.join("config", "work-setups.json"),
      JSON.stringify({ schema: 1, setups: { Work: { items } } }),
    );
  const code = {
    kind: "app",
    target: "C:\\Apps\\Code.exe",
    label: "Code",
    process: "Code",
    windows: [{ title: "x", state: "normal", rect: { x: 100, y: 50, width: 900, height: 700 } }],
  };

  it("previews without opening, then opens, places and reports each item", async () => {
    seed([
      code,
      { kind: "folder", target: "C:\\Work", label: "Work", windows: [] },
      {
        kind: "app",
        target: "C:\\Apps\\Resolve.exe",
        label: "Resolve",
        process: "Resolve",
        windows: [],
      },
      { kind: "file", target: "C:\\gone.pdf", label: "gone.pdf", windows: [] },
      { kind: "link", target: "https://example.com/", label: "example.com", windows: [] },
    ]);
    const desk = desktop([windowOf(7, "explorer", "Work")]);
    desk.d.explorer = { 7: "C:\\Work" };
    const seen = await desk.run({ action: "preview", name: "work" });
    expect(seen).toMatchObject({ ok: true, wouldOpen: 3, alreadyOpen: 1, cannotOpen: 1 });
    expect(seen["items"][0].windows[0]).toMatchObject({ x: 100, monitor: 1 });
    expect(desk.d.opened).toEqual([]);
    const out = await desk.run({ action: "launch_setup", name: "work" });
    expect(out).toMatchObject({
      ok: false,
      opened: 2,
      alreadyOpen: 1,
      failed: 2,
      windowsPlaced: 1,
    });
    expect(out["items"].map((row: Answer) => row["status"])).toEqual([
      "opened",
      "already open",
      "failed",
      "failed",
      "opened",
    ]);
    expect(desk.d.opened).toEqual([
      "run C:\\Apps\\Code.exe",
      "run C:\\Apps\\Resolve.exe",
      "link https://example.com/",
    ]);
    expect(desk.d.windows.at(-1)).toMatchObject({ left: 100, top: 50, right: 1000, bottom: 750 });
  });

  it("puts a window of a missing monitor in the middle of the main one, and stops waiting in time", async () => {
    const away = {
      ...code,
      windows: [{ title: "", state: "normal", rect: { x: 5000, y: 0, width: 900, height: 700 } }],
    };
    seed([away]);
    const desk = desktop([windowOf(1, "Code", "x")]);
    expect(await desk.run({ action: "launch_setup", name: "Work" })).toMatchObject({
      windowsPlaced: 1,
    });
    expect(desk.d.windows[0]).toMatchObject({ left: 510, top: 170 });
    seed([{ ...code, process: "Other", target: "C:\\Apps\\Code.exe" }]);
    const late = await desktop().run({ action: "launch_setup", name: "Work", wait: 5 });
    expect(late).toMatchObject({ ok: true, windowsPlaced: 0 });
    expect(late["note"]).toMatch(/^1 window/);
  });

  it("obeys Stop everything before and between items", async () => {
    seed([
      code,
      { kind: "link", target: "https://example.com/", label: "example.com", windows: [] },
    ]);
    const halted = desktop();
    halted.ctx["services"] = {
      jobs: {
        start: () => {
          throw Object.assign(new Error("Stop everything is on."), { halted: true });
        },
      },
    };
    expect(await halted.run({ action: "launch_setup", name: "Work" })).toMatchObject({
      ok: false,
      halted: true,
    });
    expect(halted.d.opened).toEqual([]);
    const desk = desktop();
    const { createJobs } = require_(path.join(ROOT, "electron/toolkit-jobs.cjs")) as {
      createJobs: () => Answer;
    };
    const jobs = createJobs();
    desk.ctx["services"] = { jobs };
    const program = desk.ctx["deps"].opener.program;
    desk.ctx["deps"].opener.program = async (...args: unknown[]) => {
      jobs["stopAll"]("halted");
      return program(...args);
    };
    const out = await desk.run({ action: "launch_setup", name: "Work" });
    expect(out).toMatchObject({ ok: false, stopped: true, opened: 1 });
    expect(desk.d.opened).toHaveLength(1);
    expect(jobs["list"]()).toEqual([]);
  });

  it("closes only its own windows, politely, and says what stayed", async () => {
    seed([{ ...code, windows: [{ title: "mine", state: "normal" }] }]);
    const desk = desktop([
      windowOf(1, "Code", "someone else's"),
      windowOf(2, "Code", "mine"),
      windowOf(3, "chrome", "Mail"),
    ]);
    const out = await desk.run({ action: "close_setup", name: "Work" });
    expect(out).toMatchObject({ ok: true, closed: 1 });
    expect(out["note"]).toMatch(/1 other window/);
    expect(desk.d.windows.map((w) => w.hwnd)).toEqual([1, 3]);
    desk.d.stubborn.add(1);
    expect(await desk.run({ action: "close_setup", name: "Work" })).toMatchObject({
      ok: false,
      closed: 0,
      stillOpen: [{ process: "Code" }],
    });
  });

  it("carries setups in one file, without window titles, and checks every item it reads", async () => {
    seed([code]);
    const { run } = desktop();
    const out = await run({ action: "export_import", mode: "export" });
    expect(out).toMatchObject({ ok: true, exported: 1 });
    const text = fs.readFileSync(out["path"], "utf8");
    expect(JSON.parse(text).setups.Work.items[0].windows[0]).not.toHaveProperty("title");
    expect(await run({ action: "export_import", mode: "export" })).toMatchObject({ exists: true });
    const data = JSON.parse(text) as Answer;
    data["setups"].Work.items.push(
      { kind: "app", target: "C:\\p\\powershell.exe", args: ["-c", "x"], label: "bad" },
      { kind: "folder", target: "E:\\Usb", label: "Usb" },
      null,
    );
    put("in.json", `\ufeff${JSON.stringify(data)}`);
    const back = await run({ action: "export_import", mode: "import", path: "in.json" });
    expect(back).toMatchObject({
      ok: true,
      setups: [{ name: "Work 2", wasNamed: "Work", items: 2, notOnThisPc: ["Usb"] }],
      skipped: [{ item: "bad" }],
    });
    expect(Object.keys(store()["setups"])).toEqual(["Work", "Work 2"]);
    put("other.json", "{}");
    expect(
      await run({ action: "export_import", mode: "import", path: "other.json" }),
    ).toMatchObject({
      ok: false,
    });
  });

  it("never writes over a store it cannot read", async () => {
    const file = put(path.join("config", "work-setups.json"), "{ half");
    const { run } = desktop();
    expect(await run({ action: "save_setup", name: "A", open: ["C:\\Work"] })).toMatchObject({
      ok: false,
    });
    expect(await run({ action: "list_setups" })).toMatchObject({ ok: false });
    expect(fs.readFileSync(file, "utf8")).toBe("{ half");
  });

  it("keeps both of two setups saved at the same moment", async () => {
    const slow = {
      async runPowerShell() {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { ok: true, apps: [{ name: "Notepad", appId: "np" }], links: {} };
      },
    };
    const f = fake(() => ({ ok: true }));
    const ctx = { deps: { platform: "win32", runtime: { ...f.runtime, ...slow } } };
    const add = (name: string) =>
      setups.run({ action: "save_setup", name, open: ["notepad"], root: tmp }, ctx);
    const saved = await Promise.all([add("one"), add("two"), add("three")]);
    expect(saved.map((row) => row["ok"])).toEqual([true, true, true]);
    expect(await setups.run({ action: "list_setups", root: tmp }, ctx)).toMatchObject({ count: 3 });
  });

  it("starts apps without FRIDAY's keys", () => {
    const { cleanEnv } = require_(path.join(ROOT, IDS.setups, "index.cjs")) as {
      cleanEnv: (env: Record<string, string>) => Record<string, string>;
    };
    expect(
      cleanEnv({
        PATH: "p",
        JAVA_HOME: "j",
        SOME_API_KEY: "k",
        FRIDAY_ROOT: "r",
        ELECTRON_RUN_AS_NODE: "1",
      }),
    ).toEqual({ PATH: "p", JAVA_HOME: "j" });
  });
});
