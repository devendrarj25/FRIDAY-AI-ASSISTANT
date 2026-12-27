/**
 * The HUD graph: a continuous wire current drawn with transforms only, a square orb with the logo centred in it, cards
 * that keep their objects when nothing changed, and one rule for when it may stop: never while it is on screen, except
 * for reduced motion, a parked HUD and a service that is really down. Static renders, the style sheet and pure helpers
 * only: no window, no GPU, no date. Where things stand is hud-layout.test.ts.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FridayOrb } from "../../src/components/friday/FridayOrb";
import { CircuitWires, HudCard, NeuralCircuit } from "../../src/components/friday/NeuralCircuit";
import { voiceErrorChip } from "../../src/lib/friday/chat-level";
import {
  CAPTION_DROP_OF_ORB,
  CAPTION_TOP_CSS,
  HUD_LOGO_SCALE,
  HUD_RING_OF_ORB,
  LOGO_RING_SPAN,
  hudLayout,
} from "../../src/lib/friday/hud-layout";
import {
  CARD_IDS,
  shareComponents,
  type LiveComponent,
} from "../../src/lib/friday/use-friday-live";
import { readCss } from "./helpers/css-blocks";

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");
const count = (html: string, needle: RegExp) => (html.match(needle) ?? []).length;
const css = read("src/styles.css");

/** Every loop of the HUD. */
const LOOPS = [
  "orb-breathe",
  "orb-spin-slow",
  "orb-spin-rev",
  "orb-halo",
  "orb-sweep",
  "circuit-flow",
  "circuit-live",
  "node-glow",
  "pulse-dot",
] as const;

describe("the wire current", () => {
  const layout = hudLayout(1642, 740);
  const wires = CARD_IDS.map((id, i) => ({ id, active: i === 0, tone: i === 0 ? "red" : "blue" }));

  it("puts a standby current on every wire, and the bright one only on active wires", () => {
    const html = renderToStaticMarkup(createElement(CircuitWires, { layout, wires, live: true }));
    expect(count(html, /class="wire-seg"/g)).toBe(28);
    expect(count(html, /class="wire-current circuit-flow"/g)).toBe(28);
    expect(count(html, /circuit-live/g)).toBe(2);
    expect(count(html, /class="wire-bright hud-fade" data-on="1"/g)).toBe(2);
    expect(html).toContain("--wire-tone:red");
    expect(html).toMatch(/transform:rotate\(/);
  });

  it("clips the slanted pieces in two upright lanes, so no turned clip costs a surface of its own", () => {
    const html = renderToStaticMarkup(createElement(CircuitWires, { layout, wires, live: true }));
    expect(count(html, /class="wire-lane"/g)).toBe(2);
    const lanes = html.slice(html.indexOf('class="wire-lane"'));
    expect(count(lanes, /class="wire-seg"/g)).toBe(14);
    // Outside the lanes stand only the pieces that lie flat.
    const flat = html.slice(0, html.indexOf('class="wire-lane"'));
    expect(flat.match(/rotate\(([-\d.]+)deg\)/g)?.every((r) => /\((0|180|-180)deg/.test(r))).toBe(
      true,
    );
    expect(css).toMatch(/\.wire-lane \.wire-seg \{\s*overflow: visible;/);
    expect(css).toMatch(/\.wire-lane \{[^}]*overflow: hidden;/);
  });

  it("goes grey offline and keeps its pieces, so it goes on from the same frame", () => {
    const html = renderToStaticMarkup(createElement(CircuitWires, { layout, wires, live: false }));
    expect(html).toContain('stroke="var(--color-muted-foreground)"');
    expect(count(html, /class="wire-current circuit-flow"/g)).toBe(28);
  });

  it("is the same graph for Chat and Voice: it takes no look from its place", () => {
    const html = renderToStaticMarkup(createElement(NeuralCircuit));
    expect(count(html, /data-hud-card=/g)).toBe(14);
    expect(count(html, /vector-effect="non-scaling-stroke"/g)).toBe(14);
    expect(count(html, /class="wire-current circuit-flow"/g)).toBe(28);
    // The core glow is round HTML, not an ellipse in the stretched SVG.
    const traces = html.slice(html.indexOf("data-hud-wires"));
    expect(traces.slice(0, traces.indexOf("</svg>"))).not.toContain("<circle");
    expect(html).toContain("radial-gradient(closest-side");
    const src = read("src/components/friday/NeuralCircuit.tsx");
    expect(src).not.toMatch(/\bmode\b\s*[=:?]/);
    const props = src.slice(src.indexOf("export type NeuralCircuitProps"));
    expect(props.slice(0, props.indexOf("};")).match(/^ {2}\w+\??:/gm)).toEqual([
      "  parked?:",
      "  onSelectNode?:",
    ]);
  });
});

describe("when the HUD may stop", () => {
  const blocks = readCss(css);
  /** The states in which a rule may pause or remove a loop of the HUD. */
  const ALLOWED =
    /html\.friday-(?:hidden|booting)|html\.no-(?:motion|circuit)|\.hud-parked|\.core-off|prefers-reduced-motion/;

  it("never while it is on screen: not for a tier, low memory, battery, another window or a busy page", () => {
    const stops = blocks.filter((b) =>
      b.decls.some(
        ([prop, value]) =>
          (prop === "animation-play-state" && value.startsWith("paused")) ||
          (prop === "animation" && value.startsWith("none")) ||
          (prop === "display" && value.startsWith("none")),
      ),
    );
    expect(stops.length).toBeGreaterThan(5);
    const wrong: string[] = [];
    for (const block of stops) {
      if (ALLOWED.test(block.stack.join(" "))) continue;
      for (const sel of block.selector.split(/,(?![^(]*\))/)) {
        const named = sel.replace(/:not\([^)]*\)/g, "");
        for (const loop of LOOPS)
          if (new RegExp(`\\.${loop}\\b`).test(named)) wrong.push(sel.trim());
        // A rule for every element must leave the HUD out by name.
        if (/\*(?::not|\s|$)/.test(sel.trim()))
          for (const loop of LOOPS)
            if (!/::(?:before|after)/.test(sel) && !sel.includes(`.${loop}`))
              wrong.push(`${sel.trim()} takes ${loop}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("steps every loop together where a PC must save, and only their timing", () => {
    for (const rate of ["30", "15"]) {
      const rules = blocks.filter((b) =>
        b.stack.some((s) => s === `html[data-hud-rate="${rate}"]`),
      );
      for (const loop of [
        "orb-spin-slow",
        "orb-spin-rev",
        "orb-sweep",
        "circuit-flow",
        "circuit-live",
      ]) {
        const rule = rules.find((b) => b.selector === `.${loop}`);
        expect(rule?.decls[0]?.[0], loop).toBe("animation-timing-function");
        expect(rule?.decls[0]?.[1], loop).toMatch(/^steps\(\d+\)/);
      }
    }
    const eased = blocks.filter((b) => b.stack.some((s) => s === "html[data-hud-rate]"));
    for (const loop of ["orb-breathe", "orb-halo", "node-glow", "pulse-dot"])
      expect(
        eased.some((b) => b.selector.includes(`.${loop}`)),
        loop,
      ).toBe(true);
    // The treads are whole frames: the period times the rate.
    const period: Record<string, number> = {
      "orb-spin-slow": 24,
      "orb-spin-rev": 16,
      "orb-sweep": 3.4,
      "circuit-flow": 1.6,
      "circuit-live": 7 / 15,
    };
    for (const rate of [30, 15])
      for (const [loop, seconds] of Object.entries(period)) {
        const rule = blocks.find(
          (b) => b.stack.includes(`html[data-hud-rate="${rate}"]`) && b.selector === `.${loop}`,
        );
        const treads = Number(/steps\((\d+)\)/.exec(rule?.decls[0]?.[1] ?? "")?.[1]);
        expect(treads, `${loop} at ${rate}`).toBeCloseTo(seconds * rate, 6);
      }
  });

  it("stands still where it was when it is parked or the service is down, and is not drawn while parked", () => {
    const paused = blocks.find((b) => b.selector.includes(".hud-parked *"));
    expect(paused?.selector).toContain(".core-off *");
    expect(paused?.decls).toContainEqual(["animation-play-state", "paused !important"]);
    const parked = Object.fromEntries(
      blocks.find((b) => b.selector === ".neural-circuit.hud-parked")?.decls ?? [],
    );
    expect(parked).toMatchObject({
      opacity: "0",
      visibility: "hidden",
      "content-visibility": "hidden",
    });
    const html = renderToStaticMarkup(createElement(NeuralCircuit, { parked: true }));
    expect(html).toMatch(/class="neural-circuit [^"]*\bhud-parked\b/);
    // Nothing is taken apart: the same picture stands behind it.
    expect(count(html, /data-hud-card=/g)).toBe(14);
  });

  it("still switches off for reduced motion and for the owner's own switches", () => {
    const reduced = blocks
      .filter(
        (b) =>
          b.stack.some((s) => s.includes("prefers-reduced-motion: reduce")) &&
          b.decls.some(([p, v]) => p === "animation" && v === "none"),
      )
      .map((b) => b.selector)
      .join(",");
    for (const loop of LOOPS) expect(reduced, loop).toContain(`.${loop}`);
    expect(css).toMatch(/html\.no-motion \*,/);
    expect(css).toContain("html.no-circuit .neural-circuit .circuit-current { display: none; }");
  });

  it("keeps the soft halo of the logo in every tier", () => {
    expect(css).toMatch(/html\.no-gpu \*:not\(\.orb-glow\) \{\s*filter: none !important;/);
    expect(css).toContain("html.friday-perf-lean .blur-xl:not(.orb-glow) {");
    expect(renderToStaticMarkup(createElement(FridayOrb))).toContain("orb-glow absolute inset-0");
  });
});

describe("the mark is square and the logo fits its orb", () => {
  it("sizes the orb, its rings and the glow from one length, so nothing turns into an ellipse", () => {
    const html = renderToStaticMarkup(createElement(NeuralCircuit));
    const { orb } = hudLayout(0, 0);
    expect(html).toContain(`--hud-orb:${orb}px`);
    expect(html).toContain("width:var(--hud-orb);height:var(--hud-orb)");
    expect(count(html, /absolute aspect-square rounded-full/g)).toBe(4);
    expect(count(html, /width:calc\(var\(--hud-orb\) \* [\d.]+\)/g)).toBe(4);
    expect(read("src/components/friday/NeuralCircuit.tsx")).not.toMatch(/\d(?:vh|vw)\b/);
  });

  it("centres the logo's ring and scales it about its centre on the HUD only", () => {
    const hud = renderToStaticMarkup(createElement(NeuralCircuit));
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
    const hud = renderToStaticMarkup(createElement(NeuralCircuit));
    expect(hud).toContain(`top:${CAPTION_TOP_CSS}`);
    expect(CAPTION_TOP_CSS).toBe("calc(50% + var(--hud-orb) * 0.47 + 8px)");
    // The artwork's tracery reaches 0.565 of the ring's diameter below its centre (measured from the PNG's alpha).
    expect(CAPTION_DROP_OF_ORB).toBeGreaterThanOrEqual(0.565 * HUD_RING_OF_ORB);
    expect(read("src/components/friday/NeuralCircuit.tsx")).not.toMatch(/-bottom-1[46]/);
  });

  it("paints the halo's blur and the ring's mask once on still children and moves only their parents", () => {
    const html = renderToStaticMarkup(createElement(FridayOrb, { size: 300 }));
    expect(html).toMatch(
      /<span class="absolute inset-0 rounded-full orb-halo"><span class="orb-glow absolute inset-0 rounded-full blur-xl"/,
    );
    expect(html).not.toMatch(/orb-halo[^"]*blur-xl|blur-xl[^"]*orb-halo/);
    expect(html).toMatch(
      /<span class="absolute inset-\[6%\] orb-spin-slow"><span [^>]*mask-image:conic-gradient/,
    );
    expect(html).not.toMatch(/orb-spin-slow"[^>]*mask-image/);
  });

  it("goes grey and still when the core is down, and keeps every layer it had", () => {
    const off = renderToStaticMarkup(
      createElement(FridayOrb, { live: false, logoScale: HUD_LOGO_SCALE }),
    );
    expect(off).toContain("grayscale");
    expect(off).toMatch(/^(?:<link[^>]*>)?<span class="[^"]*\bcore-off\b/);
    for (const loop of ["breathe", "halo", "sweep", "spin-slow"])
      expect(off).toContain(`orb-${loop}`);
    const circuit = read("src/components/friday/NeuralCircuit.tsx");
    expect(circuit).toContain('!coreLive && "core-off"');
    // The rings around the mark stand under the same class.
    expect(circuit).not.toMatch(/coreLive && "orb-/);
    // One late answer of the service is not "down": the graphic asks the patient signal.
    expect(circuit).toContain("const coreLive = useCoreLive();");
    expect(circuit).not.toMatch(/useKernel(?:Status|Live)\b/);
  });
});

describe("a card in each arrangement", () => {
  const node: LiveComponent = {
    id: "model",
    label: "Model",
    tone: "red",
    side: "right",
    active: true,
    state: "working",
    status: "9 installed",
    short: "loading qwen3.5:2b",
    action: "loading qwen3.5:2b from the disk",
    details: [
      { k: "answered", v: "qwen" },
      { k: "installed", v: "9" },
      { k: "tokens", v: "—" },
    ],
  };
  const box = { side: "right", x: 100, y: 50, w: 140, h: 52 } as const;
  const draw = (variant: Parameters<typeof HudCard>[0]["variant"], lines = 0, over = {}) =>
    renderToStaticMarkup(
      createElement(HudCard, { node: { ...node, ...over }, box, variant, lines }),
    );

  it("shows the full words where they fit and the short ones where they do not", () => {
    expect(draw("full")).toContain(">loading qwen3.5:2b from the disk<");
    expect(draw("compact")).toContain(">loading qwen3.5:2b from the disk<");
    for (const small of ["dense", "dense-4", "chip-4"] as const) {
      const html = draw(small);
      expect(html).toContain(">loading qwen3.5:2b<");
      expect(html).toContain("truncate");
      // The full words stay in reach.
      expect(html).toContain("loading qwen3.5:2b from the disk");
    }
  });

  it("shows as many readouts as the stage has room for, and only on the wide cards", () => {
    expect(count(draw("full", 3), /tabular-nums/g)).toBe(3);
    expect(count(draw("full", 1), /tabular-nums/g)).toBe(1);
    expect(count(draw("full", 0), /tabular-nums/g)).toBe(0);
    expect(count(draw("dense", 3), /tabular-nums/g)).toBe(0);
  });

  it("breathes its glow on a layer beside the text, and an idle card has none", () => {
    expect(draw("full")).toMatch(/<span class="node-glow hud-fade [^"]*" data-on="1"/);
    expect(draw("full", 0, { active: false })).not.toContain("node-glow");
  });

  it("mirrors itself on the right side by the place it was given", () => {
    expect(draw("chip-4")).toContain("flex-row-reverse");
    expect(
      renderToStaticMarkup(
        createElement(HudCard, {
          node,
          box: { ...box, side: "left" },
          variant: "chip-4",
          lines: 0,
        }),
      ),
    ).not.toContain("flex-row-reverse");
  });
});

describe("cards keep their objects when nothing changed", () => {
  const card = (over: Partial<LiveComponent> = {}): LiveComponent => ({
    id: "brain",
    label: "Brain",
    tone: "red",
    side: "left",
    active: false,
    state: "idle",
    status: "ready",
    short: "ready",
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
    const first = shareComponents(null, [card({ activeAt: 4 })]);
    expect(shareComponents(first, [card({ activeAt: 5 })])[0]).not.toBe(first[0]);
    // A field the type gains later is still compared, so a card never goes stale.
    const extra = { ...card(), lane: "a" } as LiveComponent;
    const later = shareComponents([extra], [{ ...card(), lane: "b" } as LiveComponent]);
    expect(later[0]).not.toBe(extra);
    expect(shareComponents(first, [card({ activeAt: 4, action: "x" })])[0]).not.toBe(first[0]);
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
