/**
 * FRIDAY · data migrations at boot
 *
 * electron/data-migrations.cjs is the one runner and the one list. Electron main loads it before the kernel starts; the
 * ledger is database/migrations.json and holds the version that applied each step.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const repo = path.resolve(__dirname, "../..");
const runner = require(path.join(repo, "electron/data-migrations.cjs")) as {
  MIGRATIONS: { id: string; describe: string; run: (root: string) => void }[];
  ledgerFile: (root: string) => string;
  run: (
    root: string,
    appVersion?: string | null,
    options?: {
      env?: Record<string, string | undefined>;
      migrations?: { id: string; describe: string; run: (root: string) => void }[];
      now?: () => number;
    },
  ) => { applied: string[]; error?: string; skipped?: string };
};

let root = "";
const readLedger = () => JSON.parse(fs.readFileSync(runner.ledgerFile(root), "utf8"));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-data-migrations-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("boot data migrations", () => {
  it("applies the unapplied migrations once and stamps the app version", () => {
    const result = runner.run(root, "1.2.5.8", { now: () => 42 });
    expect(result).toEqual({ applied: ["0001-config-capabilities", "0002-voiceprint-home"] });
    expect(readLedger()).toEqual([
      { id: "0001-config-capabilities", appliedAt: 42, appVersion: "1.2.5.8" },
      { id: "0002-voiceprint-home", appliedAt: 42, appVersion: "1.2.5.8" },
    ]);
    expect(
      JSON.parse(fs.readFileSync(path.join(root, "config", "capabilities.json"), "utf8")),
    ).toEqual({});
  });

  it("is idempotent: a second run applies nothing and re-stamps nothing", () => {
    runner.run(root, "1.2.5.8");
    const before = fs.readFileSync(runner.ledgerFile(root), "utf8");
    expect(runner.run(root, "1.2.5.9")).toEqual({ applied: [] });
    expect(fs.readFileSync(runner.ledgerFile(root), "utf8")).toBe(before);
  });

  it("keeps an old ledger row with no version and an existing capabilities record", () => {
    fs.mkdirSync(path.join(root, "database"), { recursive: true });
    fs.mkdirSync(path.join(root, "config"), { recursive: true });
    const old = [
      { id: "0001-config-capabilities", appliedAt: 5 },
      { id: "0002-voiceprint-home", appliedAt: 6 },
    ];
    fs.writeFileSync(runner.ledgerFile(root), JSON.stringify(old));
    fs.writeFileSync(path.join(root, "config", "capabilities.json"), '{"keep":true}');
    expect(runner.run(root, "1.2.5.8")).toEqual({ applied: [] });
    expect(readLedger()).toEqual(old);
    expect(fs.readFileSync(path.join(root, "config", "capabilities.json"), "utf8")).toBe(
      '{"keep":true}',
    );
  });

  it("does not overwrite a capabilities record the owner already has when the ledger is new", () => {
    fs.mkdirSync(path.join(root, "config"), { recursive: true });
    fs.writeFileSync(path.join(root, "config", "capabilities.json"), '{"schema":2,"x":true}');
    runner.run(root, "1.2.5.8");
    expect(fs.readFileSync(path.join(root, "config", "capabilities.json"), "utf8")).toBe(
      '{"schema":2,"x":true}',
    );
  });

  it("writes a .bak of the ledger before it applies something new", () => {
    fs.mkdirSync(path.join(root, "database"), { recursive: true });
    fs.writeFileSync(runner.ledgerFile(root), "[]");
    let seenBackup = "";
    const probe = {
      id: "9000-probe",
      describe: "reads the backup while it runs",
      run() {
        seenBackup = fs.readFileSync(`${runner.ledgerFile(root)}.bak`, "utf8");
      },
    };
    expect(runner.run(root, "2.0.0", { migrations: [probe] }).applied).toEqual(["9000-probe"]);
    expect(seenBackup).toBe("[]");
    expect(readLedger().map((row: { id: string }) => row.id)).toEqual(["9000-probe"]);
  });

  it("never throws: a failing migration is reported, earlier ones stay recorded, later ones wait", () => {
    const ok = { id: "9001-ok", describe: "ok", run() {} };
    const bad = {
      id: "9002-bad",
      describe: "fails",
      run() {
        throw new Error("disk is full");
      },
    };
    const later = { id: "9003-later", describe: "never reached", run() {} };
    const result = runner.run(root, "2.0.0", { migrations: [ok, bad, later] });
    expect(result.applied).toEqual(["9001-ok"]);
    expect(result.error).toContain("9002-bad");
    expect(result.error).toContain("disk is full");
    expect(readLedger().map((row: { id: string }) => row.id)).toEqual(["9001-ok"]);
  });

  it("never throws on a missing root and leaves a damaged ledger untouched", () => {
    expect(runner.run("", "1.0.0")).toMatchObject({ applied: [], error: expect.any(String) });
    fs.mkdirSync(path.join(root, "database"), { recursive: true });
    fs.writeFileSync(runner.ledgerFile(root), "{not json");
    const result = runner.run(root, "1.0.0");
    expect(result.applied).toEqual([]);
    expect(result.error).toBeTruthy();
    expect(fs.readFileSync(runner.ledgerFile(root), "utf8")).toBe("{not json");
  });

  it("is switched off by FRIDAY_DATA_MIGRATIONS=0 and writes nothing", () => {
    const result = runner.run(root, "1.0.0", { env: { FRIDAY_DATA_MIGRATIONS: "0" } });
    expect(result).toEqual({ applied: [], skipped: "disabled" });
    expect(fs.existsSync(path.join(root, "database"))).toBe(false);
    expect(fs.existsSync(path.join(root, "config"))).toBe(false);
  });
});

describe("0002: the voiceprint goes to the FRIDAY folder", () => {
  const voiceprint = require(path.join(repo, "electron/voiceprint.cjs"));
  const paths = require(path.join(repo, "electron/friday-paths.cjs"));
  const ID = "0002-voiceprint-home";
  let appData = "";
  const old = () => path.join(appData, "voiceprint.json");
  const home = () => path.join(root, "security", "voiceprint.json");
  beforeEach(() => {
    appData = path.join(root, "AppData of मेरा PC");
    fs.mkdirSync(appData);
    fs.writeFileSync(old(), '{"enc":"old"}');
    voiceprint.useForTests({ userData: appData });
    paths.setRoot(root);
  });
  afterEach(() => {
    voiceprint.useForTests();
    paths.setRoot(null);
  });

  it("copies it once, whole, and leaves the old one for the older version", () => {
    fs.mkdirSync(path.dirname(home()), { recursive: true });
    fs.writeFileSync(`${home()}.partial`, "half, from a power cut");
    expect(runner.run(root).applied).toContain(ID);
    expect(fs.readFileSync(home(), "utf8")).toBe('{"enc":"old"}');
    expect(fs.readFileSync(old(), "utf8")).toBe('{"enc":"old"}');
    expect(fs.existsSync(`${home()}.partial`)).toBe(false);
    expect(runner.run(root)).toEqual({ applied: [] });
  });

  it("never writes over one that is already there", () => {
    fs.mkdirSync(path.dirname(home()), { recursive: true });
    fs.writeFileSync(home(), '{"enc":"newer"}');
    expect(runner.run(root).applied).toContain(ID);
    expect(fs.readFileSync(home(), "utf8")).toBe('{"enc":"newer"}');
  });

  it("waits when it cannot be written, is read from the old place meanwhile, and is no failed update", () => {
    fs.writeFileSync(path.join(root, "security"), "a file where the folder should be");
    const first = runner.run(root) as { applied: string[]; waiting?: string[]; error?: string };
    expect(first).toEqual({ applied: ["0001-config-capabilities"], waiting: [ID] });
    expect(voiceprint.status().enrolled).toBe(true);
    fs.rmSync(path.join(root, "security"));
    expect(runner.run(root)).toEqual({ applied: [ID] });
  });

  it("is gone from every place when the owner deletes it", () => {
    runner.run(root);
    fs.writeFileSync(path.join(root, "voiceprint.json"), "{}");
    expect(voiceprint.clear().enrolled).toBe(false);
    for (const file of [old(), home(), path.join(root, "voiceprint.json")])
      expect(fs.existsSync(file)).toBe(false);
    expect(voiceprint.status().enrolled).toBe(false);
  });

  it("FRIDAY Test keeps its own copy and its own ledger", () => {
    paths.setProfile("test");
    try {
      expect(runner.run(root).applied).toContain(ID);
      expect(
        fs.existsSync(path.join(root, "profiles", "test", "security", "voiceprint.json")),
      ).toBe(true);
      expect(fs.existsSync(home())).toBe(false);
    } finally {
      paths.setProfile("production");
    }
    expect(runner.run(root).applied).toContain(ID);
    expect(fs.existsSync(home())).toBe(true);
  });
});

describe("a step of one item", () => {
  it("is recorded beside the others and only once", () => {
    const api = require(path.join(repo, "electron/data-migrations.cjs"));
    runner.run(root, "1.3.5.8");
    const id = "0003-plugin-data/plugins/marketplace/x";
    expect(api.isApplied(root, id)).toBe(false);
    expect(api.record(root, id)).toBe(true);
    expect(api.record(root, id)).toBe(true);
    expect(api.isApplied(root, id)).toBe(true);
    expect(readLedger()).toHaveLength(3);
    fs.writeFileSync(runner.ledgerFile(root), "{");
    fs.rmSync(`${runner.ledgerFile(root)}.bak`);
    expect(api.record(root, id)).toBe(false);
  });
});

describe("the one list", () => {
  it("numbers its steps in order and names none twice", () => {
    const ids = runner.MIGRATIONS.map((m) => m.id);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(id).toMatch(/^\d{4}-[a-z0-9-]+$/);
    expect([...new Set(ids)].sort()).toEqual(ids);
  });

  it("stamps every newly applied step with the version, and nothing when the version is unknown", () => {
    const applied = runner.run(root, "1.2.5.8").applied;
    expect(applied.length).toBeGreaterThan(0);
    for (const row of readLedger()) expect(row.appVersion).toBe("1.2.5.8");
    fs.rmSync(path.join(root, "database"), { recursive: true });
    runner.run(root, null);
    expect(readLedger()).toHaveLength(applied.length);
    for (const row of readLedger()) expect(row).not.toHaveProperty("appVersion");
  });
});

describe("the ledger backup is never overwritten by a damaged file", () => {
  const throwing = {
    id: "9002-bad",
    describe: "fails",
    run() {
      throw new Error("disk is full");
    },
  };
  const old = [{ id: "0000-old", appliedAt: 1 }];
  const writeLedgerFiles = (main: string | null, bak: string | null) => {
    fs.mkdirSync(path.join(root, "database"), { recursive: true });
    if (main !== null) fs.writeFileSync(runner.ledgerFile(root), main);
    if (bak !== null) fs.writeFileSync(`${runner.ledgerFile(root)}.bak`, bak);
  };
  const bakFile = () => `${runner.ledgerFile(root)}.bak`;

  it("keeps a good .bak when the main file is damaged and the only pending step throws", () => {
    writeLedgerFiles("{not json", JSON.stringify(old));
    const result = runner.run(root, "2.0.0", { migrations: [throwing] });
    expect(result.applied).toEqual([]);
    expect(result.error).toContain("9002-bad");
    expect(JSON.parse(fs.readFileSync(bakFile(), "utf8"))).toEqual(old);
    expect(fs.readFileSync(runner.ledgerFile(root), "utf8")).toBe("{not json");
  });

  it("writes no .bak at all when nothing was applied and none existed", () => {
    writeLedgerFiles(JSON.stringify(old), null);
    runner.run(root, "2.0.0", { migrations: [throwing] });
    expect(fs.existsSync(bakFile())).toBe(false);
    expect(readLedger()).toEqual(old);
  });

  it("copies the readable main file to .bak once a step was applied", () => {
    writeLedgerFiles(JSON.stringify(old), null);
    const ok = { id: "9001-ok", describe: "ok", run() {} };
    expect(runner.run(root, "2.0.0", { migrations: [ok] }).applied).toEqual(["9001-ok"]);
    expect(JSON.parse(fs.readFileSync(bakFile(), "utf8"))).toEqual(old);
    expect(readLedger().map((row: { id: string }) => row.id)).toEqual(["0000-old", "9001-ok"]);
  });

  it("recovers from a good .bak when the main file is damaged and does not poison the .bak", () => {
    writeLedgerFiles("{not json", JSON.stringify(old));
    const ok = { id: "9001-ok", describe: "ok", run() {} };
    expect(runner.run(root, "2.0.0", { migrations: [ok] }).applied).toEqual(["9001-ok"]);
    expect(readLedger().map((row: { id: string }) => row.id)).toEqual(["0000-old", "9001-ok"]);
    expect(JSON.parse(fs.readFileSync(bakFile(), "utf8"))).toEqual(old);
  });
});

describe("a damaged ledger", () => {
  const damagedFixtures: [string, string, string | null][] = [
    ["main is not JSON and there is no backup", "{not json", null],
    ["main is JSON but not a list and there is no backup", '{"id":"x"}', null],
    ["main and backup are both damaged", "{not json", "[oops"],
  ];
  const put = (main: string, bak: string | null) => {
    fs.mkdirSync(path.join(root, "database"), { recursive: true });
    fs.writeFileSync(runner.ledgerFile(root), main);
    if (bak !== null) fs.writeFileSync(`${runner.ledgerFile(root)}.bak`, bak);
  };
  for (const [name, main, bak] of damagedFixtures) {
    it(`runs nothing and changes nothing when ${name}`, () => {
      put(main, bak);
      expect(runner.run(root, "3.0.0").applied).toEqual([]);
      expect(fs.readFileSync(runner.ledgerFile(root), "utf8")).toBe(main);
      expect(fs.existsSync(path.join(root, "config", "capabilities.json"))).toBe(false);
    });
  }

  it("recovers the rows from a good backup when the main file is damaged", () => {
    put("{not json", JSON.stringify([{ id: "0000-old", appliedAt: 1 }]));
    runner.run(root, "3.0.0");
    expect(readLedger().map((row: { id: string }) => row.id)).toEqual([
      "0000-old",
      ...runner.MIGRATIONS.map((m) => m.id),
    ]);
  });
});
