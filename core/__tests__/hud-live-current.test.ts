/**
 * The Auto/Manual HUD graph: a readable size when captions or diagnostics open, a continuous wire current drawn with
 * transforms only, a square orb with the logo centred in it, cards that keep their objects when nothing changed, and
 * the adaptive tiers that hold the costly loops without stopping the live ones. Static renders and pure helpers only:
 * no window, no GPU, no date.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FridayOrb } from "../../src/components/friday/FridayOrb";
import { CircuitWires, NeuralCircuit } from "../../src/components/friday/NeuralCircuit";
import {
  CAPTION_DROP_OF_ORB,
  CAPTION_TOP_CSS,
  HUD_LOGO_SCALE,
  HUD_RING_OF_ORB,
  LOGO_RING_SPAN,
  MIN_READABLE_SCALE,
  ORB_BOX_CSS,
  WIRE_PERIOD_PX,
  circuitDesignSize,
  circuitFitScale,
  circuitLayoutFor,
  compactFit,
  largeCircuitDesignSize,
  largeCircuitFitScale,
  voiceErrorChip,
  wireSegments,
} from "../../src/lib/friday/chat-level";
import { shareComponents, type LiveComponent } from "../../src/lib/friday/use-friday-live";

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");
const count = (html: string, needle: RegExp) => (html.match(needle) ?? []).length;

describe("the graph keeps a readable size", () => {
  it("is the large graph at scale 1 at its design size", () => {
    const need = largeCircuitDesignSize(1080);
    expect(circuitLayoutFor(true, 1, need.width, need.height, 1080)).toEqual({
      large: true,
      scale: 1,
      dense: false,
    });
    expect(circuitLayoutFor(false, 1, 0, 0, 0)).toEqual({ large: false, scale: 1, dense: false });
  });

  it("switches to the compact graph when the large one would shrink below the readable scale", () => {
    // The owner's 1080p window with diagnostics open: a 1642 x 387 stage.
    const fitted = largeCircuitFitScale(1642, 387, 1080);
    expect(fitted).toBeLessThan(MIN_READABLE_SCALE);
    const layout = circuitLayoutFor(true, fitted, 1642, 387, 1080);
    expect(layout.large).toBe(false);
    expect(layout.scale).toBeGreaterThan(fitted);
    expect(layout.scale).toBeGreaterThanOrEqual(0.88);
    expect(layout.scale).toBeLessThanOrEqual(compactFit(1642, 387, 1080).scale);
    // The cards keep one-line summaries there, so seven rows fit at that scale without touching.
    expect(layout.dense).toBe(true);
  });

  it("never returns a scale below the readable one when the compact graph fits better", () => {
    for (const vh of [680, 768, 900, 1080, 1440])
      for (let h = 120; h <= 900; h += 20)
        for (const w of [700, 1000, 1400, 1900]) {
          const fitted = largeCircuitFitScale(w, h, vh);
          const layout = circuitLayoutFor(true, fitted, w, h, vh);
          const compact = circuitFitScale(w, h, vh);
          if (fitted < MIN_READABLE_SCALE && compact >= MIN_READABLE_SCALE + 0.02)
            expect(layout.scale, `${w}x${h} @${vh}`).toBeGreaterThanOrEqual(MIN_READABLE_SCALE);
          // Never smaller than either presentation could have been (up to one quantisation step).
          expect(layout.scale).toBeGreaterThanOrEqual(Math.min(fitted, compact) - 0.02);
          expect(layout.scale).toBeLessThanOrEqual(1);
          expect(layout.scale).toBeGreaterThanOrEqual(0.3);
        }
  });

  it("moves the scale in steps, so a height transition does not re-scale on every frame", () => {
    const seen = new Set<number>();
    for (let h = 300; h < 330; h += 1)
      seen.add(circuitLayoutFor(false, circuitFitScale(900, h, 1080), 900, h, 1080).scale);
    expect(seen.size).toBeLessThanOrEqual(4);
    for (const s of seen) expect(Math.round(s * 50) / 50).toBeCloseTo(s, 9);
  });

  it("reserves the stage's height when captions or a side pane open", () => {
    const auto = read("src/components/friday/AutoMode.tsx");
    expect(auto).toContain(
      '"h-[42vh] max-h-[max(6rem,calc(100%_-_var(--friday-voice-stage-min)))]"',
    );
    expect(read("src/styles.css")).toMatch(
      /\.friday-voice \{\s*--friday-voice-stage-min: clamp\(17rem, 55vh, 30rem\);/,
    );
  });
});

describe("the wire current", () => {
  it("splits each wire into card-to-bend and bend-to-core, pointing at the core", () => {
    const [left, right] = wireSegments(
      [
        { id: "brain", side: "left", x: 12, y: 10 },
        { id: "model", side: "right", x: 88, y: 90 },
      ],
      1000,
      500,
    );
    const [la, lb] = left!.segments;
    expect(la).toMatchObject({ left: 170, top: 50, length: 170, angle: 0, phase: 0 });
    expect(lb.left).toBe(340);
    expect(lb.top).toBe(50);
    expect(lb.length).toBeCloseTo(Math.hypot(160, 200), 1);
    expect(lb.angle).toBeCloseTo((Math.atan2(200, 160) * 180) / Math.PI, 1);
    // The current runs on through the bend: the second piece starts where the first one's pattern left off.
    expect(lb.phase).toBeCloseTo(170 % WIRE_PERIOD_PX, 5);
    const [ra, rb] = right!.segments;
    expect(ra).toMatchObject({ left: 830, top: 450, length: 170, angle: 180 });
    expect(rb.left).toBe(660);
    expect(rb.angle).toBeCloseTo((Math.atan2(-200, -160) * 180) / Math.PI, 1);
  });

  it("puts a standby current on every wire while live, and the bright one only on active wires", () => {
    const nodes = [
      { id: "brain", side: "left", x: 12, y: 10, active: true, tone: "red" },
      { id: "model", side: "right", x: 88, y: 90, active: false, tone: "blue" },
    ] as const;
    const live = renderToStaticMarkup(
      createElement(CircuitWires, { nodes: [...nodes], width: 1000, height: 500, live: true }),
    );
    expect(count(live, /class="wire-seg"/g)).toBe(4);
    expect(count(live, /class="wire-current circuit-flow"/g)).toBe(4);
    expect(count(live, /circuit-live/g)).toBe(2);
    expect(live).toContain("--wire-tone:red");
    expect(live).toMatch(/transform:rotate\(/);
    // Offline: still, grey traces; nothing moves but a component that is really working.
    const offline = renderToStaticMarkup(
      createElement(CircuitWires, { nodes: [...nodes], width: 1000, height: 500, live: false }),
    );
    expect(offline).not.toContain("circuit-flow");
    expect(count(offline, /circuit-live/g)).toBe(2);
    expect(offline).toContain('stroke="var(--color-muted-foreground)"');
  });

  it("renders the current on every wire of the full graph, unmeasured", () => {
    for (const props of [{ large: true }, {}]) {
      const html = renderToStaticMarkup(createElement(NeuralCircuit, props));
      const wires = count(html, /vector-effect="non-scaling-stroke"/g);
      expect(wires).toBeGreaterThan(10);
      expect(count(html, /class="wire-seg"/g)).toBe(2 * wires);
      expect(count(html, /class="wire-current circuit-flow"/g)).toBe(2 * wires);
      expect(html).toContain("width:100%;height:100%");
      // The core glow is round HTML, not an ellipse in the stretched SVG.
      expect(html).not.toContain('<circle cx="50" cy="50"');
      expect(html).toContain("radial-gradient(closest-side");
    }
  });

  it("keeps the standby current a decoration and the live current a status in the tiers", () => {
    const css = read("src/styles.css");
    // Battery: the decoration goes, the live current stays (like the pulse dots).
    expect(css).toMatch(/html\.friday-lite \.circuit-flow \{\s*display: none !important;/);
    expect(css).not.toMatch(/html\.friday-lite \.circuit-live/);
    for (const hold of ["friday-hidden", "friday-unfocused"])
      expect(css).toContain(`html.${hold} .circuit-live`);
    // Scrolling, clicking and typing never hold the live current.
    expect(css).not.toContain("html.friday-busy .circuit-live");
    expect(css).toMatch(/html\.friday-booting :is\([^)]*\.circuit-live/);
    expect(css).toContain("html.no-circuit .neural-circuit .circuit-current { display: none; }");
    const reduced = css.slice(
      css.indexOf("@media (prefers-reduced-motion: reduce) {\n  .circuit-flow"),
    );
    expect(reduced.slice(0, reduced.indexOf("}"))).toContain(".circuit-live");
  });
});

describe("the adaptive tiers hold the costly loops without a jump", () => {
  const css = read("src/styles.css");
  const block = css.slice(
    css.indexOf("html.friday-perf-balanced body::before"),
    css.indexOf("html.friday-perf-lean"),
  );
  const rule = block.slice(block.indexOf("{"), block.indexOf("}"));

  it("pauses the held loops instead of removing them", () => {
    expect(rule).toContain("animation-play-state: paused !important");
    expect(rule).not.toMatch(/animation:\s*none/);
    for (const held of [".orb-halo", ".orb-sweep"])
      expect(block).toContain(`html.friday-perf-balanced ${held}`);
  });

  it("never holds a status loop in the balanced or lean tier (an active card's glow, the live current, the dots)", () => {
    const selectors = block.slice(0, block.indexOf("{"));
    for (const status of [".node-glow", ".circuit-live", ".pulse-dot"])
      expect(selectors).not.toContain(status);
    expect(css).not.toMatch(/html\.friday-perf-balanced[^{,]*\.(node-glow|pulse-dot)/);
    const lean = css.slice(css.indexOf("html.friday-perf-lean *:not("));
    const leanSel = lean.slice(0, lean.indexOf("{"));
    for (const status of [".circuit-live", ".node-glow", ".pulse-dot"])
      expect(leanSel).toContain(status);
    expect(leanSel).toContain("*:not(.animate-spin, .node-glow)::after");
  });

  it("keeps the breathing mark, the turning rings and both currents moving", () => {
    const selectors = block.slice(0, block.indexOf("{"));
    for (const moving of [
      ".orb-breathe",
      ".orb-spin-slow",
      ".orb-spin-rev",
      ".circuit-live",
      ".circuit-flow",
    ])
      expect(selectors).not.toContain(moving);
    // Nowhere else does the balanced tier name the current.
    expect(css).not.toMatch(/html\.friday-perf-balanced[^{,]*\.circuit-(flow|live)/);
  });

  it("still stops the standby current for reduced motion, battery, the lean tier and a held window", () => {
    const reduced = css.slice(
      css.indexOf("@media (prefers-reduced-motion: reduce) {\n  .circuit-flow"),
    );
    expect(reduced.slice(0, reduced.indexOf("}"))).toMatch(/\.circuit-flow[\s\S]*animation: none/);
    expect(css).toMatch(/html\.friday-lite \.circuit-flow \{\s*display: none !important;/);
    expect(css).toMatch(
      /html\.friday-perf-lean \*:not\(\.animate-spin[^)]*\),[\s\S]*?\{\s*animation: none !important;/,
    );
    for (const hold of ["friday-hidden", "friday-unfocused"])
      expect(css).toContain(`html.${hold} .circuit-flow`);
    expect(css).toMatch(/html\.no-motion \*,/);
  });
});

describe("the mark is square and the logo fits its orb", () => {
  it("sizes the HUD orb from one CSS length, so it never turns into an ellipse", () => {
    const large = renderToStaticMarkup(createElement(NeuralCircuit, { large: true }));
    // The orb box is the accent ring around it, one CSS length for both sides.
    expect(ORB_BOX_CSS).toEqual({ large: "min(470px, 41vh)", compact: "min(330px, 30vh)" });
    expect(large).toContain("--hud-orb:min(470px, 41vh)");
    expect(large).toContain("w-[470px] max-w-[41vh]");
    expect(large).toContain("width:var(--hud-orb);height:var(--hud-orb)");
    const compact = renderToStaticMarkup(createElement(NeuralCircuit));
    expect(compact).toContain("--hud-orb:min(330px, 30vh)");
    expect(compact).toContain("w-[330px] max-w-[30vh]");
    expect(compact).toContain("width:var(--hud-orb);height:var(--hud-orb)");
    expect(read("src/components/friday/NeuralCircuit.tsx")).not.toMatch(/max-w-\[2[07]vh\]/);
  });

  it("centres the logo's ring and scales it about its centre on the HUD only", () => {
    const hud = renderToStaticMarkup(createElement(NeuralCircuit, { large: true }));
    // The ring fills 82% of the orb box: 0.82 / 0.56 of the artwork.
    expect(HUD_RING_OF_ORB).toBe(0.82);
    expect(LOGO_RING_SPAN).toBe(0.56);
    expect(HUD_LOGO_SCALE).toBe(1.464);
    expect(LOGO_RING_SPAN * HUD_LOGO_SCALE).toBeGreaterThanOrEqual(0.8);
    expect(LOGO_RING_SPAN * HUD_LOGO_SCALE).toBeLessThanOrEqual(0.85);
    expect(hud).toContain(
      "transform-origin:49.3% 45.9%;transform:translate(0.7%, 4.1%) scale(1.464)",
    );
    // The breathing loop stays on the image; the static fit sits on its wrapper.
    expect(hud).toMatch(
      /scale\(1\.464\)"><img[^>]*class="block size-full object-contain orb-breathe"/,
    );
    expect(hud).toContain('decoding="async"');
    const plain = renderToStaticMarkup(createElement(FridayOrb, { size: 18, still: true }));
    expect(plain).not.toContain("scale(1.464)");
    expect(plain).not.toContain("transform-origin");
    expect(read("src/components/friday/TitleStrip.tsx")).not.toMatch(/<FridayOrb[^>]*logoScale/);
  });

  it("puts the caption under the scaled logo's tracery, never on it", () => {
    const hud = renderToStaticMarkup(createElement(NeuralCircuit, { large: true }));
    expect(hud).toContain(`top:${CAPTION_TOP_CSS}`);
    expect(CAPTION_TOP_CSS).toBe("calc(50% + var(--hud-orb) * 0.47 + 8px)");
    // The artwork's tracery reaches 0.565 of the ring's diameter below its centre (measured from the PNG's alpha).
    expect(CAPTION_DROP_OF_ORB).toBeGreaterThanOrEqual(0.565 * HUD_RING_OF_ORB);
    expect(read("src/components/friday/NeuralCircuit.tsx")).not.toMatch(/-bottom-1[46]/);
  });

  it("paints the halo's blur once on a still child and animates only its parent", () => {
    const html = renderToStaticMarkup(createElement(FridayOrb, { size: 300 }));
    expect(html).toMatch(
      /<span class="absolute inset-0 rounded-full orb-halo"><span class="absolute inset-0 rounded-full blur-xl"/,
    );
    expect(html).not.toMatch(/orb-halo[^"]*blur-xl|blur-xl[^"]*orb-halo/);
  });

  it("goes grey and still when the core is down", () => {
    const off = renderToStaticMarkup(
      createElement(FridayOrb, { live: false, logoScale: HUD_LOGO_SCALE }),
    );
    expect(off).toContain("grayscale");
    expect(off).not.toMatch(/orb-(breathe|halo|sweep|spin)/);
    expect(read("src/components/friday/NeuralCircuit.tsx")).toContain("live={coreLive}");
  });

  it("stops the rings around the mark too when the core is down", () => {
    const circuit = read("src/components/friday/NeuralCircuit.tsx");
    // No ring carries a spin class on its own: each turns only through the core-live signal.
    expect(circuit).not.toMatch(/"[^"]*orb-spin-(slow|rev)[^"]*gpu-layer[^"]*"/);
    expect(count(circuit, /coreLive && "orb-spin-(slow|rev)"/g)).toBe(3);
  });
});

describe("cards keep their objects when nothing changed", () => {
  const card = (over: Partial<LiveComponent> = {}): LiveComponent => ({
    id: "brain",
    label: "Brain",
    tone: "red",
    side: "left",
    x: 12,
    y: 10,
    active: false,
    state: "idle",
    status: "12/12 agents ready",
    details: [{ k: "run", v: "none" }],
    ...over,
  });

  it("returns the previous array when every card is equal", () => {
    const first = shareComponents(null, [card(), card({ id: "planner", label: "Planner" })]);
    const again = shareComponents(first, [card(), card({ id: "planner", label: "Planner" })]);
    expect(again).toBe(first);
  });

  it("replaces only the card whose progress moved", () => {
    const first = shareComponents(null, [
      card({ active: true, progress: 10 }),
      card({ id: "planner", label: "Planner" }),
    ]);
    const next = shareComponents(first, [
      card({ active: true, progress: 20 }),
      card({ id: "planner", label: "Planner" }),
    ]);
    expect(next).not.toBe(first);
    expect(next[0]).not.toBe(first[0]);
    expect(next[0]?.progress).toBe(20);
    expect(next[1]).toBe(first[1]);
  });

  it("compares every field of a card, including one it does not name", () => {
    const first = shareComponents(null, [card({ age: "4s ago" })]);
    expect(shareComponents(first, [card({ age: "5s ago" })])[0]).not.toBe(first[0]);
    // A field the type gains later is still compared, so a card never goes stale.
    const extra = { ...card(), lane: "a" } as LiveComponent;
    const later = shareComponents([extra], [{ ...card(), lane: "b" } as LiveComponent]);
    expect(later[0]).not.toBe(extra);
    expect(shareComponents(first, [card({ age: "4s ago", action: "x" })])[0]).not.toBe(first[0]);
  });

  it("sees a changed readout line as a change", () => {
    const first = shareComponents(null, [card()]);
    const next = shareComponents(first, [card({ details: [{ k: "run", v: "a1" }] })]);
    expect(next[0]).not.toBe(first[0]);
  });
});

describe("one owner per voice status on the bar", () => {
  const base = {
    error: "Koi microphone nahi mila.",
    micLine: "Other",
    repairRunning: false,
    downloadShown: false,
    fixable: true,
  };

  it("shows a fault the mic chip does not already state", () => {
    expect(voiceErrorChip(base)).toEqual({ show: true, text: base.error });
  });

  it("keeps only the Fix control when the mic chip says the same words", () => {
    expect(voiceErrorChip({ ...base, micLine: base.error })).toEqual({ show: true, text: null });
    expect(voiceErrorChip({ ...base, micLine: base.error, fixable: false })).toEqual({
      show: false,
      text: null,
    });
  });

  it("shows what a repair is fixing, not the stale fault, and steps back for a download bar", () => {
    expect(voiceErrorChip({ ...base, repairRunning: true })).toEqual({ show: true, text: null });
    expect(voiceErrorChip({ ...base, repairRunning: true, downloadShown: true }).show).toBe(false);
    expect(voiceErrorChip({ ...base, error: null }).show).toBe(false);
  });
});

describe("design sizes stay in step with the orb's CSS length", () => {
  it("uses the same caps as the rendered orb", () => {
    expect(circuitDesignSize(1000).height).toBeGreaterThanOrEqual(Math.min(220, 200) + 2 * 64 + 16);
    expect(largeCircuitDesignSize(1000).height).toBeGreaterThanOrEqual(Math.min(310, 270));
  });
});
