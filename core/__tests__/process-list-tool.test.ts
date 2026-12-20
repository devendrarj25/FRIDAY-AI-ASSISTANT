/** tools/system/system-monitor (processes, lib/process-list): parsed names only, scrubbed, with an is-running query. The command host is stood in. */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const tool = require_("../../tools/system/system-monitor/lib/process-list.cjs") as {
  run: (input?: Record<string, unknown>, deps?: Record<string, unknown>) => Promise<any>;
  parseProcessList: (
    out: string,
    platform: string,
  ) => Array<{ name: string; count: number; memoryMb: number }>;
};

const tasklist = [
  '"testapp.exe","1204","Console","1","102,400 K"',
  '"testapp.exe","1300","Console","1","51,200 K"',
  '"svchost.exe","800","Services","0","20,480 K"',
].join("\r\n");
const ps = ["  11 root 2048 init", "  12 someuser 4096 testapp", "  13 someuser 1024 testapp"].join(
  "\n",
);

describe("process list tool", () => {
  it("groups tasklist rows by name and drops PIDs and sessions", () => {
    const rows = tool.parseProcessList(tasklist, "win32");
    expect(rows[0]).toEqual({ name: "testapp", count: 2, memoryMb: 150 });
    expect(JSON.stringify(rows)).not.toMatch(/1204|Console/);
  });

  it("groups ps rows and never returns the user name", () => {
    const rows = tool.parseProcessList(ps, "posix");
    expect(rows.find((r) => r.name === "testapp")).toMatchObject({ count: 2 });
    expect(JSON.stringify(rows)).not.toContain("someuser");
  });

  it("answers is-running by name, null when the list is empty", async () => {
    const sandbox = { runCommand: async () => ({ ok: true, output: tasklist }) };
    const yes = await tool.run({ running: "TestApp.exe" }, { platform: "win32", sandbox });
    expect(yes.running).toBe(true);
    const no = await tool.run({ running: "other" }, { platform: "win32", sandbox });
    expect(no.running).toBe(false);
    const empty = await tool.run(
      { running: "x" },
      { platform: "win32", sandbox: { runCommand: async () => ({ ok: false, output: "" }) } },
    );
    expect(empty.running).toBeNull();
  });

  it("scrubs a user path out of a failure text", async () => {
    const home = ["C:", "Users", "SomeOwner", "x"].join("\\");
    const out = await tool.run(
      {},
      {
        platform: "win32",
        sandbox: { runCommand: async () => ({ ok: false, output: `denied at ${home}` }) },
      },
    );
    expect(out.error).not.toContain("SomeOwner");
  });
});
