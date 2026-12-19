/**
 * The agent toolkit step reports like the rest of the console: one download-board row per tool (size, elapsed time,
 * speed, hash), winget's own narration collapsed into that row, the intentional skips in one aligned table, one
 * verified line when the step finished clean a short while ago, and the open-items list only where its owner says.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolkit = require_(path.join(root, "scripts/prefetch-toolkit.cjs"));
const manifest = require_(path.join(root, "config/agent-toolkit.json"));

type Printer = ((event: unknown) => void) & {
  end: () => void;
  summary: () => {
    bytes: number;
    seconds: number;
    hash: boolean;
    winget: boolean;
    version: string;
  };
};

function wingetRun(env: Record<string, string> = {}) {
  const lines: string[] = [];
  let at = 0;
  const print: Printer = toolkit.eventPrinter((l: string) => lines.push(l), "ripgrep", undefined, {
    tty: false,
    out: { write: () => undefined },
    now: () => at,
    env,
  });
  print({ line: "Found ripgrep [BurntSushi.ripgrep.MSVC] Version 16.0.0" });
  print({
    phase: "Downloading",
    percent: 40,
    bytesDone: 6 * 1024 ** 2,
    bytesTotal: 15 * 1024 ** 2,
    speedMbps: 2.5,
    source: "winget",
  });
  print({ line: "Downloading https://github.com/BurntSushi/ripgrep/releases/x.zip" });
  print({ line: "Successfully verified installer hash" });
  print({ line: "Starting package install..." });
  print({ line: "Successfully installed" });
  print.end();
  // The clock is explicit (the printer reads it for the meter and the throttle too): the job took six seconds.
  at = 6000;
  return { lines, summary: print.summary() };
}

describe("winget's one-sentence answers stay out of the board", () => {
  const answers = [
    "No installed package found matching input criteria.",
    "No applicable update found.",
    "No available upgrade found.",
    "No newer package versions are available from the configured sources.",
  ];
  const printed = (env: Record<string, string>) => {
    const lines: string[] = [];
    const print: Printer = toolkit.eventPrinter((l: string) => lines.push(l), "PHP", undefined, {
      tty: false,
      out: { write: () => undefined },
      now: () => 0,
      env,
    });
    for (const line of answers) print({ line });
    print.end();
    return { lines, summary: print.summary() };
  };

  it("prints none of them, and none of them counts as proof of a winget install", () => {
    const { lines, summary } = printed({});
    expect(lines).toEqual([]);
    expect(summary.winget).toBe(false);
    for (const line of answers)
      expect(
        toolkit.WINGET_ANSWERS.some((pattern: RegExp) => pattern.test(line)),
        line,
      ).toBe(true);
    // An ordinary job line still passes.
    expect(
      toolkit.WINGET_ANSWERS.some((pattern: RegExp) => pattern.test("installer exit code 1603")),
    ).toBe(false);
  });

  it("keeps them with FRIDAY_VERBOSE=1, still without claiming winget", () => {
    const { lines, summary } = printed({ FRIDAY_VERBOSE: "1" });
    expect(lines.join("\n")).toContain("No installed package found matching input criteria.");
    expect(summary.winget).toBe(false);
  });

  const all = Object.fromEntries(
    manifest.prefetch.map((row: { id: string }) => [
      row.id,
      row.id === ".NET SDK" ? "10.0.100" : "1.0.0",
    ]),
  ) as Record<string, string>;
  const runWith = async (result: Record<string, unknown>) => {
    const lines: string[] = [];
    const stub = {
      detectTools: async () => ({
        tools: Object.entries(all).map(([id, version]) => ({ id, installed: true, version })),
      }),
      wingetUpgrades: async () => ({}),
      toolById: (id: string) => ({ id }),
      latestFor: async (tool: { id: string }) => (tool.id === "CMake" ? "2.0.0" : null),
      runJob: async (job: { id: string }, emit: (e: unknown) => void) => {
        emit({ id: job.id, line: "No installed package found matching input criteria." });
        return result;
      },
    };
    await toolkit.prefetchToolkit("C:/friday", {
      platform: "win32",
      env: { CI: "", GITHUB_ACTIONS: "", PATH: "" },
      ledger: toolkit.memoryLedger(),
      stamps: { fresh: () => null, tally: () => undefined, record: () => undefined },
      exists: () => false,
      installedBin: () => null,
      toolchain: stub,
      log: (l: string) => lines.push(l),
    });
    return lines.join("\n");
  };

  it("a copy winget did not install: only the closing line says so", async () => {
    const text = await runWith({ ok: true, outsideWinget: true });
    expect(text).not.toContain("No installed package found");
    expect(text).toContain(
      "CMake 1.0.0 was not installed by winget; left as it is (2.0.0 is out; update it from its own installer)",
    );
  });

  it("the vendor's installer took over: only the fetched row says so, from the official installer", async () => {
    const text = await runWith({ ok: true, via: "url", probe: { version: "2.0.0" } });
    expect(text).not.toContain("No installed package found");
    expect(text).toMatch(/CMake +\[#{24}\] DONE {2}2\.0\.0 .*official installer/);
    expect(text).not.toMatch(/CMake +\[#{24}\] DONE .* winget/);
  });
});

describe("winget is one row per tool", () => {
  it("collects winget's narration for the closing row instead of printing it", () => {
    const { lines, summary } = wingetRun();
    expect(lines.join("\n")).not.toMatch(/Found|Downloading https|Starting package|Successfully/);
    expect(lines).toHaveLength(1); // only the live board row at 40%
    expect(lines[0]).toMatch(/^ripgrep +\[#+-+\] +40%/);
    expect(summary).toMatchObject({
      bytes: 15 * 1024 ** 2,
      hash: true,
      winget: true,
      version: "16.0.0",
    });
    expect(summary.seconds).toBeGreaterThan(0);
  });

  it("keeps the raw lines with FRIDAY_VERBOSE=1", () => {
    const { lines } = wingetRun({ FRIDAY_VERBOSE: "1" });
    expect(lines.join("\n")).toContain("Successfully verified installer hash");
    expect(lines.join("\n")).toContain("Starting package install");
  });

  it("closes with version, size in elapsed time, speed, the source and the hash", () => {
    const { summary } = wingetRun();
    const row = toolkit.fetchedRow("ripgrep", summary, { version: "16.0.0" });
    expect(row).toMatch(
      /^ripgrep +\[#{24}\] DONE {2}16\.0\.0 {2}15\.7 MB in 6s {2}2\.6 MB\/s {2}winget {2}hash verified$/,
    );
  });

  it("claims no size when winget printed none, and no hash when it was not verified", () => {
    const row = toolkit.fetchedRow(
      "uv",
      { bytes: 0, seconds: 8, hash: false, winget: true, version: "" },
      { version: "0.5.0" },
    );
    expect(row).toContain("0.5.0");
    expect(row).toContain("winget");
    expect(row).not.toMatch(/MB|hash verified|sha256/);
  });

  it("a vendor download that was checked says sha256 ok", () => {
    const row = toolkit.fetchedRow(
      "CMake",
      { bytes: 40 * 1024 ** 2, seconds: 10, hash: true, winget: false, version: "" },
      { version: "4.0.1" },
    );
    expect(row).toMatch(
      /DONE {2}4\.0\.1 {2}41\.9 MB in 10s {2}4\.2 MB\/s {2}official installer {2}sha256 ok$/,
    );
  });

  it("the toolchain announces a checked SHA-256 as an event the closing row reads", () => {
    const source = readFileSync(path.join(root, "electron/toolchain.cjs"), "utf8");
    expect(source).toContain('line: "sha256 verified", verified: true');
  });
});

describe("a tool that is already here", () => {
  it("is `ready <version> already installed`, never a download that took 0s", () => {
    const row = toolkit.presentRow("Git", "2.47.1");
    expect(row).toMatch(/^Git +\[#{24}\] KEPT {2}2\.47\.1 {2}already installed$/);
    expect(row).not.toMatch(/ in |MB\/s|sha256/);
  });
});

describe("the closing table", () => {
  it("lines STATUS, TOOL, VERSION and NOTE up and wraps a long note under NOTE", () => {
    const lines: string[] = toolkit.noteTable([
      {
        status: "skipped",
        tool: "Sandbox runner (Windows Sandbox)",
        version: "",
        note: "Windows Sandbox is not part of Windows Home; use a Pro, Enterprise or Education edition to get it",
      },
      { status: "later", tool: "vLLM", version: "", note: "Install Manager: a heavy server" },
    ]);
    expect(lines[0]).toMatch(/^\[FRIDAY\] STATUS +TOOL +VERSION +NOTE$/);
    const col = lines[0]!.indexOf("NOTE");
    expect(lines[1]!.indexOf("Windows Sandbox is")).toBe(col);
    expect(lines[2]!.slice(0, col).trim()).toBe(""); // the wrapped note sits under NOTE
    expect(lines.join("\n")).toMatch(/later +vLLM +- +Install Manager: a heavy server/);
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(100);
    expect(toolkit.noteTable([])).toEqual([]);
  });
});

describe("one verified line", () => {
  const win = { platform: "win32", env: { CI: "", GITHUB_ACTIONS: "" } };
  const every = (version = "1.0.0") =>
    Object.fromEntries(
      manifest.prefetch.map((row: { id: string }) => [
        row.id,
        row.id === ".NET SDK" ? "10.0.100" : version,
      ]),
    );
  function stub(installed: Record<string, string>) {
    const jobs: string[] = [];
    return {
      jobs,
      detectTools: async () => ({
        tools: Object.entries(installed).map(([id, version]) => ({ id, installed: true, version })),
      }),
      wingetUpgrades: async () => ({}),
      toolById: (id: string) => ({ id }),
      latestFor: async () => null,
      runJob: async (job: { id: string }) => {
        jobs.push(job.id);
        return { ok: true };
      },
    };
  }
  function stamps(age: number | null) {
    const calls: string[] = [];
    return {
      calls,
      fresh: (name: string) => (age === null ? null : { minutes: age, by: "setup", at: "" }),
      record: (name: string, o: { by: string }) => calls.push(`record ${name} ${o.by}`),
      clear: (name: string) => calls.push(`clear ${name}`),
    };
  }
  const run = (tc: ReturnType<typeof stub>, st: ReturnType<typeof stamps>, env = {}) => {
    const lines: string[] = [];
    return toolkit
      .prefetchToolkit("C:/friday", {
        ...win,
        env: { ...win.env, ...env },
        ledger: toolkit.memoryLedger(),
        toolchain: tc,
        stamps: st,
        log: (l: string) => lines.push(l),
      })
      .then((rows: unknown[]) => ({ rows, lines }));
  };

  it("prints `ok agent-tools verified N min ago (N present)` and no per-tool rows when the stamp is fresh and every tool is here", async () => {
    const { lines, rows } = await run(stub(every()), stamps(12));
    // The first line comes before the PC is probed; then the one verified line and nothing per tool.
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^\[FRIDAY\] agent toolkit: checking \d+ tools on this PC \.\.\.$/);
    expect(lines[1]).toMatch(
      /^\[FRIDAY\] ok {7}agent-tools {2}verified 12 min ago \(\d+ present\)$/,
    );
    expect((rows as { ok: boolean }[]).every((row) => row.ok)).toBe(true);
  });

  it("runs in full when the stamp is stale, missing, forced, or the verbose switch is on", async () => {
    for (const [st, env] of [
      [stamps(null), {}],
      [stamps(5), { FRIDAY_FORCE: "1" }],
      [stamps(5), { FRIDAY_VERBOSE: "1" }],
    ] as const) {
      const { lines } = await run(stub(every()), st, env);
      expect(lines.join("\n")).toContain("agent toolkit done:");
      expect(lines.join("\n")).not.toContain("agent-tools  verified");
    }
  });

  it("a missing tool is installed even under a fresh stamp", async () => {
    const installed = every();
    delete installed["ripgrep"];
    const tc = stub(installed);
    await run(tc, stamps(3));
    expect(tc.jobs).toContain("ripgrep");
  });

  it("records the stamp (by the owning command) on a clean run and clears it on a failure", async () => {
    const ok = stamps(null);
    await run(stub(every()), ok, { FRIDAY_SUMMARY_OWNER: "build" });
    expect(ok.calls).toEqual(["record agent-tools build"]);
    const bad = stamps(null);
    const tc = stub({});
    tc.runJob = async () => ({ ok: false, error: "x" }) as never;
    await run(tc, bad);
    expect(bad.calls).toEqual(["clear agent-tools"]);
  });
});

describe("the open-items list", () => {
  const notices = [{ id: "tool:aria2", kind: "tool", label: "aria2", reason: "install failed" }];
  it("is printed by this step only when no command owns the summary", () => {
    expect(toolkit.openItemLines(notices, {}).join("\n")).toContain("aria2");
    // aria2 is an agent tool FRIDAY installs later from Install Manager / Models: it is not an open item of the build
    for (const owner of ["setup", "doctor", "build"]) {
      expect(toolkit.openItemLines(notices, { FRIDAY_SUMMARY_OWNER: owner })).toEqual([
        "[FRIDAY] 1 item for later in FRIDAY > Install Manager / Models, listed at the end",
      ]);
    }
    expect(toolkit.openItemLines([], { FRIDAY_SUMMARY_OWNER: "setup" })).toEqual([]);
  });

  it("an item the build needs is open, a later one is counted apart (one meaning of open)", () => {
    const blocking = {
      id: "llama-backend",
      kind: "llama",
      label: "llama.cpp backend",
      reason: "it did not install",
      state: "failed",
      stage: 6,
    };
    const env = { FRIDAY_SUMMARY_OWNER: "setup" };
    expect(toolkit.openItemLines([blocking], env)).toEqual([
      "[FRIDAY] 1 item open, listed at the end",
    ]);
    expect(toolkit.openItemLines([blocking, ...notices], env)).toEqual([
      "[FRIDAY] 1 item open, listed at the end",
      "[FRIDAY] 1 item for later in FRIDAY > Install Manager / Models, listed at the end",
    ]);
  });
});

describe("the toolkit stage needs no Python", () => {
  it("never reads the Python environment, so it can run before it", () => {
    const source = readFileSync(path.join(root, "scripts/prefetch-toolkit.cjs"), "utf8");
    expect(source).not.toMatch(/setup-python|python-runtime|explicit-python|\.venv/);
  });
});

describe("winget's portable-install narration stays out of the board, real errors stay in", () => {
  // The lines of the owner's setup log for uv (Python), in winget's order.
  const chatter = [
    "This package requires the following dependencies:",
    "  - Packages",
    "      Microsoft.VCRedist.2015+.x64",
    "Extracting archive...",
    "Successfully extracted archive",
    'Command line alias added: "uv"',
    "Review PATH for 'C:\\Users\\owner\\.local\\bin'. Existing entries were preserved because WinGet cannot establish their ownership. Remove them manually if they are no longer needed.",
    "Path environment variable modified; restart your shell to use the new value.",
  ];
  const errors = [
    "Installer failed with exit code: 1603",
    "An unexpected error occurred while executing the command: 0x8a15000f : Data required by the source is missing",
  ];
  const printed = (feed: string[], env: Record<string, string>) => {
    const lines: string[] = [];
    const print: Printer = toolkit.eventPrinter(
      (l: string) => lines.push(l),
      "uv (Python)",
      undefined,
      {
        tty: false,
        out: { write: () => undefined },
        now: () => 0,
        env,
      },
    );
    for (const line of feed) print({ line });
    print.end();
    return { lines, summary: print.summary() };
  };

  it("prints none of the eight lines, and none of them counts as proof of a winget install", () => {
    const { lines, summary } = printed(chatter, {});
    expect(lines).toEqual([]);
    expect(summary.winget).toBe(false);
  });

  it("keeps every one of them with FRIDAY_VERBOSE=1, still without claiming winget", () => {
    const { lines, summary } = printed(chatter, { FRIDAY_VERBOSE: "1" });
    expect(lines).toHaveLength(chatter.length);
    expect(lines.join("\n")).toContain("Microsoft.VCRedist.2015+.x64");
    expect(lines.join("\n")).toContain("Path environment variable modified");
    expect(summary.winget).toBe(false);
  });

  it("still prints a real installer error, after the chatter and on its own", () => {
    for (const feed of [errors, [...chatter, ...errors]]) {
      const text = printed(feed, {}).lines.join("\n");
      for (const error of errors) expect(text, error).toContain(error.slice(0, 40));
    }
    for (const error of errors)
      expect(
        toolkit.WINGET_CHATTER.some((pattern: RegExp) => pattern.test(error)),
        error,
      ).toBe(false);
  });

  it("hides a bare dotted id line only inside winget's dependency list", () => {
    // Outside the list a dotted line and a group header are ordinary messages and print.
    const outside = printed(["Some.Tool.Message", "- Packages"], {}).lines.join("\n");
    expect(outside).toContain("Some.Tool.Message");
    expect(outside).toContain("- Packages");
    // Any other line ends the list, so a dotted line after it prints again.
    const after = printed(
      [
        "This package requires the following dependencies:",
        "Extracting archive...",
        "Other.Dotted.Line",
      ],
      {},
    ).lines.join("\n");
    expect(after).toContain("Other.Dotted.Line");
  });
});
