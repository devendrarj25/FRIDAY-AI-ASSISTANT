/**
 * PC inventory: parsed from stand-in PowerShell output, capped, scrubbed and cached. No real PC is read.
 * Decoy secrets and user paths are built from parts so no real-looking value sits in the source.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const inv = require_("../../electron/pc-inventory.cjs") as {
  createPcInventory: (deps?: Record<string, unknown>) => {
    software: (o?: { force?: boolean }) => Promise<any>;
    apps: (o?: { force?: boolean }) => Promise<any>;
    peripherals: (o?: { force?: boolean }) => Promise<any>;
    isRunning: (name: string) => Promise<boolean | null>;
    resolve: (q: string) => Promise<any>;
  };
  redactPcText: (v: unknown) => string;
  resolveApp: (
    q: string,
    names: string[],
  ) => { status: string; match: string | null; candidates: string[] };
  parseSoftware: (t: string) => any[];
  parsePorts: (t: string) => any[];
  parseApps: (t: string) => any[];
  parsePeripherals: (t: string) => any[];
  parseAdapters: (t: string) => any[];
  SCRIPTS: Record<
    "PS_SOFTWARE" | "PS_START_APPS" | "PS_APPS" | "PS_PORTS" | "PS_DISPLAYS",
    string
  > &
    Record<string, string>;
};

const ok = (stdout: unknown) => ({ ok: true, stdout: JSON.stringify(stdout), error: null });
const decoyMail = ["owner", "mail.example"].join("@");
const decoyKey = ["sk", "A1b2C3d4E5f6G7h8I9j0K1l2"].join("-");
const decoyHome = ["C:", "Users", "SomeOwner", "AppData"].join("\\");

describe("redaction", () => {
  it("removes user paths, e-mails, phone numbers and key-looking strings", () => {
    const text = `Tool at ${decoyHome}\\x mail ${decoyMail} call +91 98765 43210 key ${decoyKey} password=hunter2`;
    const out = inv.redactPcText(text);
    expect(out).not.toContain("SomeOwner");
    expect(out).not.toContain(decoyMail);
    expect(out).not.toContain("98765");
    expect(out).not.toContain(decoyKey);
    expect(out).not.toContain("hunter2");
    expect(out).toContain("<email>");
  });
});

describe("parsers keep names only", () => {
  it("software: one row per name and version, no updates, no folders", () => {
    const rows = inv.parseSoftware(
      JSON.stringify([
        {
          n: "Test Editor",
          v: "1.9",
          p: "Test Corp",
          InstallLocation: decoyHome,
          UninstallString: "x",
        },
        { n: "Test Editor", v: "1.9", p: "Test Corp" },
        { n: "KB5012345", v: "1" },
        { n: "Security Update for Thing", v: "1" },
        { n: "Alpha Tool", v: "", p: "" },
      ]),
    );
    expect(rows.map((r) => r.name)).toEqual(["Alpha Tool", "Test Editor"]);
    expect(rows[1]).toEqual({ name: "Test Editor", version: "1.9", publisher: "Test Corp" });
    expect(JSON.stringify(rows)).not.toMatch(/InstallLocation|UninstallString|SomeOwner/);
  });

  it("a single JSON object (one row) is read like a list", () => {
    expect(inv.parseSoftware(JSON.stringify({ n: "Only One", v: "2" }))).toHaveLength(1);
    expect(inv.parseSoftware("not json")).toEqual([]);
  });

  it("ports: loopback versus network, no address", () => {
    const rows = inv.parsePorts(
      JSON.stringify([
        { port: 445, loop: false, proc: "System" },
        { port: 8765, loop: true, proc: "python" },
        { port: 8765, loop: true, proc: "python" },
        { port: 0, loop: true },
        { port: 70000, loop: true },
      ]),
    );
    expect(rows).toEqual([
      { port: 445, scope: "network", process: "System" },
      { port: 8765, scope: "loopback", process: "python" },
    ]);
  });

  it("apps: counts, memory and a window flag; no title or path", () => {
    const rows = inv.parseApps(
      JSON.stringify([
        { n: "testapp", c: 3, mb: 120, cpu: 5, w: 1, MainWindowTitle: "secret doc" },
      ]),
    );
    expect(rows).toEqual([
      { name: "testapp", count: 3, memoryMb: 120, cpuSeconds: 5, hasWindow: true },
    ]);
  });

  it("peripherals: class counts and a few names; adapters never carry a MAC", () => {
    const devices = inv.parsePeripherals(
      JSON.stringify([
        { c: "Mouse", n: "Test Mouse" },
        { c: "Mouse", n: "Other Mouse" },
        { c: "Camera", n: "Cam" },
      ]),
    );
    expect(devices[0]).toMatchObject({ class: "Mouse", count: 2 });
    const adapters = inv.parseAdapters(
      JSON.stringify([
        { n: "Wi-Fi", d: "Test NIC", s: "Up", speed: "1 Gbps", MacAddress: "00-11-22-33-44-55" },
      ]),
    );
    expect(JSON.stringify(adapters)).not.toMatch(/00-11-22/);
  });

  it("caps the software list", () => {
    const many = Array.from({ length: 900 }, (_, i) => ({
      n: `App ${String(i).padStart(4, "0")}`,
      v: "1",
    }));
    expect(inv.parseSoftware(JSON.stringify(many))).toHaveLength(600);
  });
});

describe("scripts are read-only", () => {
  it("hold no double quote, no write verb and no secret-bearing property", () => {
    for (const [name, script] of Object.entries(inv.SCRIPTS)) {
      expect(script, name).not.toContain('"');
      expect(script, name).not.toMatch(
        /\b(Remove|Set|Stop|Start|New|Out|Invoke|Uninstall|Install|Clear|Disable|Enable|Restart)-/,
      );
      expect(script, name).not.toMatch(
        /InstallLocation|UninstallString|SerialNumber|MacAddress|InstanceId|CommandLine|MainWindowTitle/,
      );
    }
  });
});

describe("the reader", () => {
  it("answers supported:false with a reason off Windows and never runs PowerShell", async () => {
    let ran = 0;
    const owner = inv.createPcInventory({
      platform: "linux",
      runPowerShell: async () => (ran++, ok([])),
    });
    for (const kind of ["software", "apps", "peripherals"] as const) {
      const got = await owner[kind]();
      expect(got.supported).toBe(false);
      expect(got.reason).toMatch(/not available on linux/);
    }
    expect(ran).toBe(0);
  });

  it("reads once, caches, and re-reads on force or after the time", async () => {
    let clock = 1000;
    let calls = 0;
    const host = async (script: string) => {
      calls += 1;
      if (script === inv.SCRIPTS.PS_SOFTWARE) return ok([{ n: "Test Editor", v: "1" }]);
      if (script === inv.SCRIPTS.PS_START_APPS) return ok([{ n: "Test Editor" }]);
      throw new Error("unexpected");
    };
    const owner = inv.createPcInventory({
      platform: "win32",
      runPowerShell: host,
      now: () => clock,
    });
    const first = await owner.software();
    expect(first.apps).toHaveLength(1);
    expect(calls).toBe(2);
    await owner.software();
    expect(calls).toBe(2);
    await owner.software({ force: true });
    expect(calls).toBe(4);
    clock += 11 * 60 * 1000;
    await owner.software();
    expect(calls).toBe(6);
  });

  it("a failed probe is a reason, not a guess", async () => {
    const owner = inv.createPcInventory({
      platform: "win32",
      runPowerShell: async () => ({ ok: false, stdout: null, error: `blocked at ${decoyHome}` }),
    });
    const got = await owner.software();
    expect(got.apps).toEqual([]);
    expect(got.reason).toMatch(/could not be read/);
    expect(got.reason).not.toContain("SomeOwner");
  });

  it("running apps and listening ports, and is-running by name", async () => {
    const host = async (script: string) =>
      script === inv.SCRIPTS.PS_APPS
        ? ok([{ n: "Test App", c: 1, mb: 10, cpu: 0, w: 1 }])
        : script === inv.SCRIPTS.PS_PORTS
          ? ok([{ port: 8080, loop: true, proc: "node" }])
          : { ok: false, stdout: null, error: "x" };
    const owner = inv.createPcInventory({ platform: "win32", runPowerShell: host });
    const got = await owner.apps();
    expect(got.apps[0].name).toBe("Test App");
    expect(got.ports[0].port).toBe(8080);
    expect(await owner.isRunning("testapp")).toBe(true);
    expect(await owner.isRunning("nothing")).toBe(false);
  });

  it("peripherals report which parts could not be read", async () => {
    const host = async (script: string) =>
      script === inv.SCRIPTS.PS_DISPLAYS
        ? ok([{ w: 1920, h: 1080, primary: true }])
        : { ok: false, stdout: null, error: "denied" };
    const got = await inv
      .createPcInventory({ platform: "win32", runPowerShell: host })
      .peripherals();
    expect(got.displays).toHaveLength(1);
    expect(got.driverErrors).toBeNull();
    expect(got.unread).toContain("driver errors");
  });
});

describe("launch resolver never guesses", () => {
  const names = [
    "Google Chrome",
    "Microsoft Word",
    "WordPad",
    "Visual Studio Code",
    "Code - Insiders",
    "Notepad",
  ];
  it("exact name, whole word, then a part; ambiguity lists the candidates", () => {
    expect(inv.resolveApp("notepad", names)).toMatchObject({ status: "exact", match: "Notepad" });
    expect(inv.resolveApp("open chrome", names)).toMatchObject({
      status: "single",
      match: "Google Chrome",
    });
    expect(inv.resolveApp("word", names)).toMatchObject({
      status: "single",
      match: "Microsoft Word",
    });
    const code = inv.resolveApp("code", names);
    expect(code.status).toBe("ambiguous");
    expect(code.match).toBeNull();
    expect(code.candidates).toEqual(["Visual Studio Code", "Code - Insiders"]);
    expect(inv.resolveApp("quantum editor", names).status).toBe("none");
    expect(inv.resolveApp("", names).status).toBe("none");
  });

  it("strips Hinglish launch words", () => {
    expect(inv.resolveApp("chrome kholo", names).match).toBe("Google Chrome");
    expect(inv.resolveApp("notepad chalao", names).match).toBe("Notepad");
  });

  it("resolves against the Start menu and the install list through the reader", async () => {
    const host = async (script: string) =>
      script === inv.SCRIPTS.PS_START_APPS
        ? ok([{ n: "Google Chrome" }])
        : script === inv.SCRIPTS.PS_SOFTWARE
          ? ok([])
          : { ok: false, stdout: null, error: "x" };
    const got = await inv
      .createPcInventory({ platform: "win32", runPowerShell: host })
      .resolve("chrome");
    expect(got).toMatchObject({ status: "single", match: "Google Chrome", supported: true });
  });
});
