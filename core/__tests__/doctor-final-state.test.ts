/**
 * Doctor's final table is honest (audit F2): a row reused from `npm run setup` takes its status from the notices left
 * AFTER every step ran (a later step clears a stale one), a reused download row is not claimed when the model prefetch
 * was switched off, and a Windows-only step on another system is a SKIP row, never a PASS that ran nothing.
 * Fake steps and a fake notice record; no network, no real PC.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const doctor = require_(path.join(root, "scripts/doctor.cjs"));

type Notice = { id: string; kind: string; label: string; reason: string };
const STALE: Notice = {
  id: "voice:doctor-voice-stack-runners-models-packages-and-connections",
  kind: "voice",
  label: "voice stack",
  reason: "x",
};
const ok = () => ({ status: 0 });

function laterStepClears(env: Record<string, string>) {
  let notices: Notice[] = [STALE];
  const lines: string[] = [];
  const steps = [
    { name: "speech, voice and chat models", run: ok, setupVerified: true, tier: "notice" },
    { name: "voice files load and speak", run: ok, setupVerified: true, tier: "notice" },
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
  });
  return { result, lines };
}

describe("a reused row reads the notices as they stand at the end of the run", () => {
  it("is PASS when a later step cleared the stale notice, and the footer agrees", () => {
    const { result, lines } = laterStepClears({ FRIDAY_SETUP_RUN: "1" });
    expect(result.rows.map((r: { notice?: boolean }) => Boolean(r.notice))).toEqual([
      false,
      false,
      false,
    ]);
    expect(lines.filter((l) => /^NOTICE\s/.test(l))).toHaveLength(0);
    expect(
      lines.some((l) => /^DOCTOR PASS - FRIDAY is ready to test, build and run\./.test(l)),
    ).toBe(true);
  });

  it("stays a pass under FRIDAY_SETUP_STRICT=1 when nothing is open at the end", () => {
    const { result, lines } = laterStepClears({ FRIDAY_SETUP_RUN: "1", FRIDAY_SETUP_STRICT: "1" });
    expect(result.ok).toBe(true);
    expect(lines.some((l) => /^FAIL\s/.test(l))).toBe(false);
  });
});

describe("a reused model row needs the model prefetch to have run", () => {
  const steps = [
    {
      name: "speech, voice and chat models",
      run: ok,
      setupVerified: true,
      needsPrefetch: true,
      tier: "notice",
    },
  ];
  const go = (env: Record<string, string>) => {
    const lines: string[] = [];
    const result = doctor.runDoctor(steps, (l: string) => lines.push(l), env, {});
    return { result, lines };
  };

  it("FRIDAY_PREFETCH=0 does not print 'verified by npm run setup' and the row is SKIP", () => {
    const { result, lines } = go({ FRIDAY_SETUP_RUN: "1", FRIDAY_PREFETCH: "0" });
    expect(lines.join("\n")).not.toMatch(/verified by npm run setup/);
    expect(lines.join("\n")).toMatch(/skipped \(FRIDAY_PREFETCH=0\)/);
    expect(lines.some((l) => /^SKIP\s+speech, voice and chat models/.test(l))).toBe(true);
    expect(result.ok).toBe(true);
  });

  it("a hosted run without FRIDAY_PREFETCH=1 is skipped too", () => {
    const { lines } = go({ FRIDAY_SETUP_RUN: "1", CI: "true" });
    expect(lines.some((l) => /^SKIP\s+speech, voice and chat models/.test(l))).toBe(true);
  });

  it("with the prefetch on the row is reused as before", () => {
    const { lines } = go({ FRIDAY_SETUP_RUN: "1" });
    expect(lines.join("\n")).toMatch(/verified by npm run setup a moment ago/);
    expect(lines.some((l) => /^PASS\s+speech, voice and chat models/.test(l))).toBe(true);
  });
});

describe("a Windows-only step on another system is a SKIP row", () => {
  const steps = [
    { name: "voice files load and speak", run: ok, windowsOnly: true, tier: "notice" },
    { name: "other", run: ok, tier: "blocker" },
  ];
  const go = (platform: string, env: Record<string, string> = {}) => {
    const lines: string[] = [];
    let ran = 0;
    const counted = steps.map((s) => ({
      ...s,
      run: () => {
        ran += 1;
        return { status: 0 };
      },
    }));
    const result = doctor.runDoctor(counted, (l: string) => lines.push(l), env, { platform });
    return { result, lines, ran: () => ran };
  };

  it("prints SKIP, does not run the step, keeps PASS for the rest and the closing line", () => {
    const { result, lines, ran } = go("linux");
    expect(lines.some((l) => /^SKIP\s+voice files load and speak \(Windows only/.test(l))).toBe(
      true,
    );
    expect(lines.some((l) => /^PASS\s+other/.test(l))).toBe(true);
    expect(ran()).toBe(1);
    expect(result.ok).toBe(true);
    expect(lines.some((l) => /^DOCTOR PASS/.test(l))).toBe(true);
  });

  it("runs on win32, and FRIDAY_VOICE_SMOKE=1 forces it elsewhere", () => {
    expect(go("win32").ran()).toBe(2);
    expect(go("linux", { FRIDAY_VOICE_SMOKE: "1" }).ran()).toBe(2);
  });

  it("the shipped voice-smoke step is marked windowsOnly and the models step needsPrefetch", () => {
    const byName = (n: string) => doctor.STEPS.find((s: { name: string }) => s.name === n);
    expect(byName("voice files load and speak").windowsOnly).toBe(true);
    expect(byName("speech, voice and chat models").needsPrefetch).toBe(true);
  });
});
