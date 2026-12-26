/**
 * The plugins that look after this PC and the owner's sites, in the real host: Backup Watcher (with the real Backup &
 * Sync toolkit), PC Health Guardian, Network Watch, Site Watch, Light & Night Shift and Notification Curator. Weeks of
 * events, tools that fail or are missing, and how few notices come out of it.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { DAY, HOUR, pluginDesk, type PluginDesk } from "./helpers/shipped-plugins";

const require_ = createRequire(import.meta.url);
const tools = require_(path.resolve("electron/tools.cjs"));
let desk: PluginDesk;
beforeEach(() => {
  desk = pluginDesk();
});
afterEach(() => desk.close());

/** The moment `days` after today at that hour, on this machine's clock. */
const at = (days: number, hour = 12, minute = 0) => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, hour, minute).getTime();
};

describe("Backup Watcher", () => {
  const KIT = "tools/filesystem/backup-sync";
  const real = () => {
    for (const action of ["history", "verify", "backup"])
      desk.answers[`${KIT}#${action}`] = async (args: object) =>
        (await tools.invoke(desk.roots, `${KIT}#${action}`, args, { allowDisabled: true })).value;
    desk.answers["tools/filesystem/disk-analyzer#drives"] = {
      ok: true,
      drives: [{ drive: "C:\\", usedPercent: 50 }],
    };
  };
  const day = (days: number) =>
    desk.event("backup-watcher", "on-schedule", { id: "daily", at: at(days, 10, 43) });

  it("reminds, backs up on a click, reads the copy back, and is quiet while it is fresh", async () => {
    real();
    fs.mkdirSync(path.join(desk.root, "papers"));
    for (let i = 0; i < 5; i += 1)
      fs.writeFileSync(path.join(desk.root, "papers", `${i}.txt`), `page ${i}`);
    desk.turnOn("backup-watcher");
    await day(0);
    expect(desk.notices).toEqual([]);
    expect(desk.card("backup-watcher").title).toBe("No backup is set up");
    desk.clock.at = 0;
    expect((await desk.say("backup-watcher", "back_up_now")).ok).toBe(false);
    const watched = await desk.say("backup-watcher", "watch_folder", {
      source: "papers",
      dest: "copies/papers",
    });
    expect(watched.answer).toContain("Nothing was copied yet");
    expect(fs.existsSync(path.join(desk.root, "copies"))).toBe(false);
    await day(1);
    expect(desk.notices).toHaveLength(1);
    expect(desk.card("backup-watcher").actions[0]).toMatchObject({
      command: "back_up_now",
      args: { name: "papers" },
    });
    desk.clock.at = 0;
    expect(await desk.say("backup-watcher", "back_up_now", { name: "papers" })).toMatchObject({
      ok: true,
      copied: 5,
    });
    expect(
      desk.toolCalls
        .filter((call) => call.id.endsWith("#backup"))
        .every((call) => !call.background),
    ).toBe(true);
    expect(await desk.say("backup-watcher", "check_copies")).toMatchObject({
      ok: true,
      results: [{ name: "papers", read: 5, wrong: 0, ok: true }],
    });
    desk.notices.length = 0;
    for (let i = 1; i <= 6; i += 1) await day(i);
    expect(desk.notices).toEqual([]);
    expect(desk.card("backup-watcher").level).toBe("good");
    await day(8);
    expect(desk.notices).toHaveLength(1);
    fs.rmSync(path.join(desk.root, "copies", "papers", "1.txt"));
    fs.writeFileSync(path.join(desk.root, "copies", "papers", "2.txt"), "broken!");
    desk.clock.at = 0;
    expect((await desk.say("backup-watcher", "check_copies")).results[0]).toMatchObject({
      ok: false,
      wrong: 2,
    });
    expect(desk.card("backup-watcher").title).toContain("not complete");
  }, 90000);

  it("knows an away drive, adopts a folder of the history, and says when a tool is missing", async () => {
    real();
    desk.answers[`${KIT}#history`] = {
      ok: true,
      runs: [
        {
          kind: "backup",
          ok: true,
          at: new Date(at(-20)).toISOString(),
          source: "D:\\Work",
          dest: "E:\\Copy\\Work",
        },
      ],
    };
    desk.turnOn("backup-watcher");
    const seen = await desk.say("backup-watcher", "backup_status");
    expect(seen.folders).toMatchObject([{ name: "Work", overdue: true, driveHere: false }]);
    expect(seen.answer).toContain("E: is not plugged in");
    expect(await desk.say("backup-watcher", "back_up_now")).toMatchObject({
      ok: false,
      needsOwner: true,
    });
    await desk.say("backup-watcher", "stop_watching", { name: "Work" });
    expect((await desk.say("backup-watcher", "backup_status")).folders).toEqual([]);
    delete desk.answers[`${KIT}#history`];
    expect(await desk.say("backup-watcher", "backup_status")).toMatchObject({
      ok: false,
      offline: true,
    });
    expect((await desk.say("backup-watcher", "watch_folder", { source: "a", dest: "A/" })).ok).toBe(
      false,
    );
  }, 60000);
});

describe("PC Health Guardian", () => {
  const healthy = () => {
    desk.answers["tools/filesystem/disk-analyzer#drives"] = {
      ok: true,
      drives: [
        { drive: "C:", totalBytes: 5e11, freeBytes: 2.5e11, usedPercent: 50, free: "233 GB" },
      ],
    };
    desk.answers["tools/system/windows-repair#diagnose"] = { ok: true, findings: [] };
    desk.answers["tools/system/file-safety#protection_status"] = {
      ok: true,
      protected: true,
      warnings: [],
    };
    desk.answers["tools/system/event-logs#boot_history"] = { ok: true, unexpected: 0 };
  };

  it("scores a week, compares it with the last one, and names what it could not check", async () => {
    healthy();
    desk.turnOn("pc-health-guardian");
    const week = (days: number) =>
      desk.event("pc-health-guardian", "on-schedule", { id: "weekly", at: at(days, 11, 17) });
    expect(await week(0)).toMatchObject({ ok: true, score: 100 });
    desk.answers["tools/system/windows-repair#diagnose"] = {
      ok: true,
      findings: [
        {
          level: "problem",
          what: "Windows crashed with a blue screen 2 times in 7 days.",
          fix: "system_files_check",
        },
        { level: "problem", what: "2 Windows updates failed in 7 days.", fix: "image_scan" },
        {
          level: "problem",
          what: "This PC has no internet connection.",
          fix: "By hand: check the Wi-Fi",
        },
        { level: "notice", what: "A restart is waiting.", fix: "By hand: restart the PC." },
      ],
    };
    desk.answers["tools/system/event-logs#boot_history"] = { ok: true, unexpected: 3 };
    delete desk.answers["tools/system/file-safety#protection_status"];
    expect(await week(7)).toMatchObject({ score: 54, notChecked: ["antivirus"] });
    expect(desk.card("pc-health-guardian").title).toContain("54 of 100 (100 last time)");
    expect(desk.notices).toHaveLength(1);
    desk.clock.at = 0;
    expect((await desk.say("pc-health-guardian", "health_history")).weeks).toHaveLength(2);
    const half = await desk.say("pc-health-guardian", "check_now");
    expect(half.answer).toContain("Not checked: antivirus");
    for (const id of Object.keys(desk.answers))
      desk.answers[id] = { ok: false, unsupported: true, error: "Windows only." };
    expect(await desk.say("pc-health-guardian", "check_now")).toMatchObject({
      ok: false,
      unsupported: true,
    });
  }, 60000);

  it("fourteen ordinary days are silent; a full drive is told once in three days", async () => {
    healthy();
    desk.turnOn("pc-health-guardian", false);
    desk.turnOn("pc-health-guardian");
    const daily = (days: number) =>
      desk.event("pc-health-guardian", "on-schedule", { id: "daily", at: at(days, 12, 23) });
    for (let i = 0; i < 14; i += 1) await daily(i);
    expect(desk.notices).toEqual([]);
    desk.answers["tools/filesystem/disk-analyzer#drives"] = {
      ok: true,
      drives: [{ drive: "C:", totalBytes: 5e11, freeBytes: 1e10, usedPercent: 98, free: "9 GB" }],
    };
    for (let i = 14; i < 20; i += 1) await daily(i);
    expect(desk.notices.length).toBeGreaterThanOrEqual(2);
    expect(desk.notices.length).toBeLessThanOrEqual(3);
    expect(desk.card("pc-health-guardian").actions[0].command).toBe("clean_temp");
    // It cleans nothing itself.
    expect(desk.toolCalls.some((call) => call.id.endsWith("#clean_temp"))).toBe(false);
  }, 60000);

  it("remembers what changed in this PC", async () => {
    desk.turnOn("pc-health-guardian");
    await desk.event("pc-health-guardian", "on-app-start", { at: at(0) });
    const file = path.join(desk.root, "plugins", "data", "pc-health-guardian", "storage.json");
    const kept = JSON.parse(fs.readFileSync(file, "utf8"));
    kept.state.pc.memory = "4 GB";
    fs.writeFileSync(file, JSON.stringify(kept));
    await desk.event("pc-health-guardian", "on-app-start", { at: at(1) });
    desk.clock.at = 0;
    const about = await desk.say("pc-health-guardian", "this_pc");
    expect(about.changes).toHaveLength(1);
    expect(about.answer).toContain("The memory changed from 4 GB");
  }, 60000);
});

describe("Network Watch", () => {
  const KIT = "tools/network/network-doctor";
  const lan = (rows: object[]) => (desk.answers[`${KIT}#local_ip`] = { ok: true, lan: rows });
  const reach = (online: boolean, dns: boolean) =>
    (desk.answers[`${KIT}#diagnostics`] = {
      ok: true,
      online,
      avgLatencyMs: online ? 40 : null,
      results: [{ host: "x", dns: { ok: dns } }],
    });

  it("finds the place of the fault, from this PC outwards", async () => {
    desk.turnOn("network-watch");
    const where = async () => (await desk.say("network-watch", "why_offline")).where;
    lan([]);
    reach(false, false);
    expect(await where()).toBe("this PC");
    lan([{ name: "Wi-Fi", address: "169.254.3.4" }]);
    expect(await where()).toBe("the router");
    lan([{ name: "Wi-Fi", address: "192.0.2.7" }]);
    expect(await where()).toBe("the line");
    desk.answers[`${KIT}#tcp_check`] = { ok: true, ms: 5 };
    expect(await where()).toBe("the name service (DNS)");
    expect(desk.card("network-watch").actions[0].command).toBe("clear_dns");
    reach(false, true);
    expect(await where()).toBe("the sites or a filter");
    reach(true, true);
    desk.answers["tools/system/windows-settings#wifi_status"] = { ok: true, signal: 22 };
    expect(await where()).toBe("the Wi-Fi");
    for (const id of Object.keys(desk.answers)) delete desk.answers[id];
    expect(await desk.say("network-watch", "why_offline")).toMatchObject({
      ok: false,
      offline: true,
    });
  }, 60000);

  it("a week of short drops is one list and no noise; a long one and a lost VPN are told", async () => {
    desk.turnOn("network-watch");
    lan([
      { name: "Wi-Fi", address: "192.0.2.7" },
      { name: "wg0", address: "192.0.2.90" },
    ]);
    reach(false, false);
    const net = (online: boolean, when: number) =>
      desk.event("network-watch", "on-network", { online, at: when });
    for (let day = -7; day < 0; day += 1) {
      await net(false, at(day, 9));
      await net(true, at(day, 9, 2));
    }
    expect(desk.notices).toEqual([]);
    await net(false, at(0, 0));
    await net(false, at(0, 0, 10));
    lan([{ name: "Wi-Fi", address: "192.0.2.7" }]);
    await net(true, at(0, 0, 45));
    expect(desk.notices.map((note) => note.title)).toEqual([
      "The internet is back",
      "The VPN is off",
    ]);
    expect(desk.notices[0].body).toContain("45 min");
    desk.clock.at = at(0, 1);
    const list = await desk.say("network-watch", "outages", { days: 30 });
    expect(list).toMatchObject({ count: 8, totalMinutes: 7 * 2 + 45 });
    expect(list.answer).toContain("proof for the provider");
  }, 60000);
});

describe("Site Watch", () => {
  const KIT = "tools/network/network-doctor";
  it("needs two failed looks, blames no site while this PC is offline, and tells when it is back", async () => {
    let up = true;
    desk.answers[`${KIT}#http_head`] = () =>
      up ? { ok: true, status: 200, ms: 80 } : { ok: false, error: "timed out" };
    desk.answers[`${KIT}#snapshot`] = { ok: true, online: true };
    desk.answers[`${KIT}#tls`] = {
      ok: true,
      authorized: true,
      validTo: new Date(at(60)).toUTCString(),
    };
    desk.turnOn("site-watch");
    for (const url of ["localhost", "http://192.0.2.1", "router.local", ""])
      expect((await desk.say("site-watch", "watch_site", { url })).ok, url).toBe(false);
    expect(
      await desk.say("site-watch", "watch_site", { url: "https://Shop.example.in/" }),
    ).toMatchObject({ ok: true, up: true });
    const look = (n: number) =>
      desk.event("site-watch", "on-schedule", { id: "round", at: at(1, 8) + n * HOUR });
    for (let n = 0; n < 48; n += 1) await look(n);
    expect(desk.notices).toEqual([]);
    up = false;
    await look(48);
    expect(desk.notices).toEqual([]);
    await look(49);
    await look(50);
    expect(desk.notices.map((note) => note.title)).toEqual(["shop.example.in is down"]);
    up = true;
    await look(51);
    expect(desk.notices.at(-1)).toMatchObject({
      title: "shop.example.in is back",
      body: "It was away for 3 h 0 min.",
    });
    up = false;
    desk.answers[`${KIT}#snapshot`] = { ok: true, online: false };
    expect(await look(52)).toMatchObject({ offline: true });
    expect(await look(53)).toMatchObject({ offline: true, news: 0 });
    up = true;
    desk.answers[`${KIT}#snapshot`] = { ok: true, online: true };
    // The certificate: at 14, 7 and 1 days, not every half hour.
    desk.notices.length = 0;
    for (let day = 40; day < 60; day += 0.5)
      await desk.event("site-watch", "on-schedule", { id: "round", at: at(0) + day * DAY });
    expect(desk.notices.length).toBe(3);
    desk.clock.at = at(3);
    expect((await desk.say("site-watch", "site_status")).sites[0]).toMatchObject({ drops: 1 });
    expect(await desk.say("site-watch", "unwatch_site", { url: "shop.example.in" })).toMatchObject({
      removed: true,
    });
  }, 90000);
});

describe("Light & Night Shift", () => {
  const SET = "tools/system/windows-settings#set_theme";
  it("switches twice a day for a week, and leaves alone what the owner set in between", async () => {
    desk.answers[SET] = { ok: true };
    desk.turnOn("light-night-shift");
    // One look an hour: the shift is seen at the next one, and a slow machine is done in time.
    for (let quarter = 0; quarter < 7 * 96; quarter += 4)
      await desk.event("light-night-shift", "on-schedule", {
        id: "round",
        at: at(1, 0) + quarter * 15 * 60_000,
      });
    const modes = desk.toolCalls.map((call) => call.args.mode);
    // Night, then light and dark for seven days.
    expect(modes).toEqual([
      "dark",
      ...Array.from({ length: 14 }, (_, i) => (i % 2 ? "dark" : "light")),
    ]);
    expect(desk.notices).toEqual([]);
    desk.clock.at = 0;
    const plan = await desk.say("light-night-shift", "shift_plan");
    expect(plan.answer).toContain("sunrise and sunset in Jaipur");
  }, 120000);

  it("without the owner's yes it asks once on its card; a PC without the setting is told once", async () => {
    desk.answers[SET] = { ok: false, unsupported: true, error: "Windows only." };
    desk.turnOn("light-night-shift");
    for (let i = 0; i < 4; i += 1)
      await desk.event("light-night-shift", "on-return", { at: at(1, 12, i), awayMs: 1 });
    expect(desk.toolCalls).toHaveLength(1);
    expect(desk.card("light-night-shift")).toMatchObject({
      actions: [{ command: "switch_now", args: { mode: "light" } }],
    });
    desk.clock.at = 0;
    expect(await desk.say("light-night-shift", "switch_now", { mode: "dark" })).toMatchObject({
      ok: false,
    });
    expect(await desk.say("light-night-shift", "switch_now", { mode: "blue" })).toMatchObject({
      ok: false,
      invalid: true,
    });
    await desk.say("light-night-shift", "pause_shift", { hours: 48 });
    expect(await desk.event("light-night-shift", "on-unlock", { at: at(1, 23) })).toMatchObject({
      paused: true,
    });
  }, 60000);
});

describe("Notification Curator", () => {
  const run = (id: string, ok: boolean, when: number, extra: object = {}) =>
    desk.event("notification-curator", "on-workflow-run", {
      id,
      ok,
      at: when,
      trigger: "schedule",
      ...extra,
    });
  const digest = (when: number, id = "midday") =>
    desk.event("notification-curator", "on-schedule", { id, at: when });

  it("a busy week is at most two digests a day, and what the owner did himself is not in them", async () => {
    desk.turnOn("notification-curator");
    for (let day = 1; day <= 7; day += 1) {
      for (let n = 0; n < 12; n += 1) await run("workflows/saved/price-round", true, at(day, 8, n));
      await run("workflows/saved/night-sync", false, at(day, 9), { failure: "timeout" });
      await run("workflows/saved/by-hand", false, at(day, 9), { trigger: "chat" });
      await digest(at(day, 13));
      await digest(at(day, 19), "evening");
      desk.clock.at = 0;
      await desk.say("notification-curator", "clear_digest");
    }
    expect(desk.notices.length).toBe(7);
    expect(desk.notices[0].body).toBe("night sync (workflow) failed once: it took too long.");
    expect(JSON.stringify(desk.notices)).not.toContain("by hand");
  }, 120000);

  it("tells at once what keeps failing, waits for the end of a call, and learns what is not useful", async () => {
    desk.turnOn("notification-curator");
    for (let n = 0; n < 6; n += 1) await run("workflows/saved/sync", false, at(1, 8, n));
    expect(desk.notices.map((note) => note.title)).toEqual(["sync keeps failing"]);
    await desk.event("notification-curator", "on-meeting-start", { app: "Zoom", at: at(1, 12) });
    expect(await digest(at(1, 13))).toMatchObject({ waits: true });
    expect(desk.notices).toHaveLength(1);
    await desk.event("notification-curator", "on-meeting-end", {
      app: "Zoom",
      ms: HOUR,
      at: at(1, 14),
    });
    expect(desk.notices).toHaveLength(2);
    // A day that is not a Sunday, whatever today is.
    const weekday = new Date(at(2)).getDay() === 0 ? 3 : 2;
    for (let i = 0; i < 3; i += 1) {
      await run("workflows/saved/chatty", false, at(weekday, 8 + i));
      await digest(at(weekday, 8 + i, 30));
      await desk.say("notification-curator", "not_useful");
    }
    await run("workflows/saved/chatty", false, at(weekday, 12));
    expect(await digest(at(weekday, 13))).toMatchObject({ empty: true, heldBack: 1 });
    const sunday = weekday + ((7 - new Date(at(weekday)).getDay()) % 7);
    await run("workflows/saved/chatty", false, at(sunday, 9));
    expect((await digest(at(sunday, 13))).empty).toBe(false);
    desk.clock.at = 0;
    expect(
      await desk.say("notification-curator", "mute_source", { source: "nobody" }),
    ).toMatchObject({ ok: true, changed: false });
  }, 90000);

  it("counts which part of FRIDAY speaks most and what he closes unread", async () => {
    desk.turnOn("notification-curator");
    const now = Date.now();
    const notice = (source: string, outcome: string) =>
      desk.event("notification-curator", "on-notice", { source, level: "info", outcome, at: now });
    for (let n = 0; n < 3; n += 1) await notice("Tasks", "shown");
    await notice("Tasks", "dismissed");
    await notice("Doctor", "shown");
    desk.clock.at = 0;
    const said = await desk.say("notification-curator", "noisy_sources");
    expect(said.notices).toEqual([
      { source: "Tasks", shown: 3, closedUnread: 1 },
      { source: "Doctor", shown: 1, closedUnread: 0 },
    ]);
    expect(said.answer).toContain("Tasks: 3 notices, 1 closed unread");
  }, 60000);

  it("a question that was answered is gone from the digest", async () => {
    desk.turnOn("notification-curator");
    const ask = (stage: string, when: number) =>
      desk.event("notification-curator", "on-approval", {
        id: "tools/filesystem/files#move",
        risk: "write",
        stage,
        at: when,
      });
    const now = Date.now();
    await ask("asked", now);
    desk.clock.at = 0;
    expect((await desk.say("notification-curator", "digest")).questions).toBe(1);
    await ask("answered", now + 1);
    desk.clock.at = 0;
    expect((await desk.say("notification-curator", "digest")).empty).toBe(true);
  }, 60000);
});
