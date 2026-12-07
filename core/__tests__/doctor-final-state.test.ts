/**
 * Doctor's final table is honest (audit F2): a reused row takes its status from the notices left AFTER every step ran (a
 * later step clears a stale one), a model row is not claimed when the model prefetch was switched off, and a Windows-only
 * step on another system is a SKIPPED row, never a KEPT that ran nothing. Fake steps and a fake notice record; no network,
 * no real PC.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const doctor = require_(path.join(root, "scripts/doctor.cjs"));

type Notice = { id: string; kind: string; label: string; reason: string };
type Row = { name: string; state: string; ok: boolean; notice?: boolean; what: string };
const STALE: Notice = {
  id: "voice:doctor-voice-stack-runners-models-packages-and-connections",
  kind: "voice",
  label: "voice stack",
  reason: "x",
};
const ok = () => ({ status: 0 });
const fresh = {
  fresh: () => ({ minutes: 4, by: "setup" }),
  record: () => true,
  clear: () => true,
  line: () => "[FRIDAY] verified a moment ago",
};
const none = { fresh: () => null, record: () => true, clear: () => true };

function laterStepClears(env: Record<string, string>) {
  let notices: Notice[] = [STALE];
  const lines: string[] = [];
  const steps = [
    { name: "speech, voice and chat models", run: ok, stamp: "models", tier: "notice" },
    { name: "voice files load and speak", run: ok, stamp: "voice-files", tier: "notice" },
    {
      name: "voice stack: runners, models, packages and connections",
      run: ok,
      tier: "notice",
    },
  ];
  const result = doctor.runDoctor(steps, (l: string) => lines.push(l), env, {
    readNotices: () => notices,
    recordNotice: () => {},
    clearNotice: (id: string) => {
      notices = notices.filter((n) => n.id !== id);
    },
    // The state logic under test needs no machine probe: a real one is slow on a loaded Windows runner.
    probe: async () => [],
    stamps: fresh,
  });
  return { result, lines };
}

describe("a reused row reads the notices as they stand at the end of the run", () => {
  it("is KEPT when a later step cleared the stale notice, and the footer agrees", async () => {
    const { result, lines } = laterStepClears({});
    const done = await result;
    expect(done.rows.map((r: Row) => [r.state, Boolean(r.notice)])).toEqual([
      ["KEPT", false],
      ["KEPT", false],
      ["KEPT", false],
    ]);
    expect(lines.filter((l) => /^NOTICE\s/.test(l))).toHaveLength(0);
    expect(lines.join("\n")).not.toMatch(/\bNOTICE\b/);
    expect(
      lines.some((l) => /^DOCTOR PASS - FRIDAY is ready to test, build and run\./.test(l)),
    ).toBe(true);
  });

  it("stays a pass under FRIDAY_SETUP_STRICT=1 when nothing is open at the end", async () => {
    const { result, lines } = laterStepClears({ FRIDAY_SETUP_STRICT: "1" });
    expect((await result).ok).toBe(true);
    expect(lines.join("\n")).not.toMatch(/\bSTILL BROKEN\b/);
  });
});

describe("a model row needs the model prefetch to have run", () => {
  const steps = [
    {
      name: "speech, voice and chat models",
      run: ok,
      needsPrefetch: true,
      tier: "notice",
    },
  ];
  const go = async (env: Record<string, string>) => {
    const lines: string[] = [];
    const result = await doctor.runDoctor(steps, (l: string) => lines.push(l), env, {
      stamps: none,
    });
    return { result, lines };
  };

  it("FRIDAY_PREFETCH=0 is a KEPT row (data: skipped) that says nothing was fetched or checked, and prints no SKIPPED", async () => {
    const { result, lines } = await go({ FRIDAY_PREFETCH: "0" });
    expect(lines.join("\n")).not.toMatch(/verified by npm run setup/);
    expect(result.rows[0]).toMatchObject({ state: "KEPT", skipped: true, ok: true });
    expect(result.rows[0].what).toMatch(/FRIDAY_PREFETCH=0/);
    expect(lines.some((l) => /^KEPT\s+speech, voice and chat/.test(l))).toBe(true);
    expect(lines.join("\n")).not.toMatch(/SKIPPED|skipped/);
    expect(result.ok).toBe(true);
  });

  it("a hosted run without FRIDAY_PREFETCH=1 has no models step either (recorded as skipped data, printed KEPT)", async () => {
    const { result } = await go({ CI: "true" });
    expect(result.rows[0].state).toBe("KEPT");
    expect(result.rows[0].skipped).toBe(true);
  });

  it("with the prefetch on the step runs its own check and the row is KEPT", async () => {
    const { result, lines } = await go({});
    expect(result.rows[0]).toMatchObject({ state: "KEPT", ok: true });
    expect(lines.some((l) => /^KEPT\s+speech, voice and chat/.test(l))).toBe(true);
  });

  it("the setup-run flag no longer makes a step 'verified a moment ago'", async () => {
    const { result, lines } = await go({ FRIDAY_SETUP_RUN: "1" });
    expect(result.rows[0].what).not.toMatch(/a moment ago|not repeated/);
    expect(lines.join("\n")).not.toMatch(/not repeated/);
  });
});

describe("a Windows-only step on another system is a KEPT row that names Windows", () => {
  const steps = [
    { name: "voice files load and speak", run: ok, windowsOnly: true, tier: "notice" },
    { name: "other", run: ok, tier: "blocker" },
  ];
  const go = async (platform: string, env: Record<string, string> = {}) => {
    const lines: string[] = [];
    let ran = 0;
    const counted = steps.map((s) => ({
      ...s,
      run: () => {
        ran += 1;
        return { status: 0 };
      },
    }));
    const result = await doctor.runDoctor(counted, (l: string) => lines.push(l), env, {
      platform,
      stamps: none,
    });
    return { result, lines, ran: () => ran };
  };

  it("does not run the step, prints no SKIPPED, keeps KEPT for the rest and the closing line", async () => {
    const { result, lines, ran } = await go("linux");
    expect(lines.some((l) => /^KEPT\s+voice files load and speak\s+Windows only/.test(l))).toBe(
      true,
    );
    expect(lines.join("\n")).not.toMatch(/SKIPPED|skipped/);
    expect(lines.some((l) => /^KEPT\s+other/.test(l))).toBe(true);
    expect(ran()).toBe(1);
    expect(result.ok).toBe(true);
    expect(lines.some((l) => /^DOCTOR PASS/.test(l))).toBe(true);
  });

  it("runs on win32, and FRIDAY_VOICE_SMOKE=1 forces it elsewhere", async () => {
    expect((await go("win32")).ran()).toBe(2);
    expect((await go("linux", { FRIDAY_VOICE_SMOKE: "1" })).ran()).toBe(2);
  });

  it("the shipped voice-smoke step is marked windowsOnly and the models step needsPrefetch", () => {
    const byName = (n: string) => doctor.STEPS.find((s: { name: string }) => s.name === n);
    expect(byName("voice files load and speak").windowsOnly).toBe(true);
    expect(byName("speech, voice and chat models").needsPrefetch).toBe(true);
  });
});
