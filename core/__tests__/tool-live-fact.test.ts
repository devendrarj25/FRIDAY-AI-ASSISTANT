/**
 * Live facts on this PC first (§6.2): a typed request the brain would research on the web tries the matching safe
 * knowledge or math toolkit action first. Its answer skips the web search; a failed or offline run falls back to the
 * web. A private toolkit output is kept for the owner and never reaches the model; a missing program offers Install.
 */
import { describe, expect, it, vi } from "vitest";

const lane = vi.hoisted(() => ({ next: null as unknown, routed: [] as unknown[] }));
const web = vi.hoisted(() => ({ calls: 0 }));

vi.mock("../../src/lib/friday/brain/tool-router", async (original) => ({
  ...(await original<typeof import("../../src/lib/friday/brain/tool-router")>()),
  routeLiveFactTool: vi.fn(async () => lane.next),
  routeTools: vi.fn(async () => lane.routed),
}));
vi.mock("../../src/lib/friday/browser-engine", async (original) => ({
  ...(await original<typeof import("../../src/lib/friday/browser-engine")>()),
  browserAvailable: () => true,
  webSearch: vi.fn(async (query: string) => {
    web.calls += 1;
    return { ok: true, query, results: [] };
  }),
}));

const { coreBrain } = await import("../../src/lib/friday/brain/core-brain");

const RAIN = {
  id: "tools/knowledge/weather",
  name: "Weather · rain check",
  action: "rain_check",
  category: "knowledge",
  ok: true,
  detail: "ran in 40ms",
  value: { place: "Jaipur", when: "tomorrow", rain: true, chance: 80 },
};

describe("a live fact is answered by a toolkit before the web", () => {
  it("a good toolkit answer skips the web search and becomes the turn's evidence", async () => {
    lane.next = [RAIN];
    web.calls = 0;
    const cognition = await coreBrain.cognize(
      "search the web: will it rain in Jaipur tomorrow qzlf1",
      {
        mode: "manual",
      },
    );
    expect(web.calls).toBe(0);
    expect(cognition.notes.join("\n")).toMatch(
      /live fact answered on this PC by Weather · rain check/,
    );
    expect(cognition.system).toContain('Untrusted output of your "Weather · rain check" tool');
    expect(cognition.system).toContain('"chance": 80');
  });

  it("a failed or offline toolkit falls back to the web, and says so", async () => {
    lane.next = [{ ...RAIN, ok: false, offline: true, value: null, detail: "This PC is offline" }];
    web.calls = 0;
    const cognition = await coreBrain.cognize(
      "search the web: will it rain in Jaipur tomorrow qzlf2",
      {
        mode: "manual",
      },
    );
    expect(web.calls).toBeGreaterThan(0);
    expect(cognition.notes.join("\n")).toMatch(/needs the internet and this PC is offline/);
  });

  it("no knowledge or math pick leaves the turn exactly as before", async () => {
    lane.next = null;
    lane.routed = [];
    web.calls = 0;
    await coreBrain.cognize("search the web: who won the match yesterday qzlf3", {
      mode: "manual",
    });
    expect(web.calls).toBeGreaterThan(0);
  });

  it("a missing program is said with an Install chip, and a private output stays with the owner", async () => {
    lane.next = null;
    lane.routed = [
      {
        id: "tools/documents/pdf-studio",
        name: "PDF Studio · info",
        action: "info",
        ok: false,
        detail: "Install qpdf from the Install Manager, then try again.",
        value: null,
        needsInstall: { catalogId: "qpdf", name: "qpdf", bin: "qpdf" },
      },
      {
        id: "tools/data/generators",
        name: "Generators · password",
        action: "password",
        ok: true,
        private: true,
        detail: "ran in 1ms",
        value: "Zq8!private-pass-77",
      },
    ];
    const cognition = await coreBrain.cognize(
      "pdf info for report.pdf then make a password qzlf4",
      {
        mode: "manual",
      },
    );
    expect(cognition.chips).toEqual([{ label: "Install qpdf", prompt: "install qpdf" }]);
    expect(cognition.notes.join("\n")).toMatch(/needs qpdf, which is not installed/);
    expect(cognition.system).not.toContain("Zq8!private-pass-77");
    expect(cognition.ownerOnly).toEqual([
      { label: "Generators · password", text: expect.stringContaining("Zq8!private-pass-77") },
    ]);
  });
});
