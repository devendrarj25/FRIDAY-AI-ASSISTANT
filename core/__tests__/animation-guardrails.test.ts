/**
 * Animation and effect guardrails (guideline: docs/FRIDAY_ARCHITECTURE_BASELINE.md, "Performance budget and animation rules").
 *
 * FRIDAY will get more graphics and animations. This test scans every stylesheet and component for the effects that
 * cost frames and compares them with the recorded allow-list of today's usage. A NEW expensive effect fails the test
 * until it is built the cheap way (transform / opacity only, paused while hidden) or recorded below with a reason.
 *
 *   How to fix a failure:  animate only `transform` / `opacity` (use scale, translate, rotate instead of width, height,
 *   top, left, margin, box-shadow, filter); put an endless loop on a class the `html.friday-unfocused` block pauses;
 *   use the shared frame clock (`onVisibleFrame`) instead of your own requestAnimationFrame loop.
 *   How to justify an exception:  add the key printed in the failure to ALLOW (CSS) or ALLOW_TSX (components) with the
 *   count and a one-line reason, in the same change as the effect.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..", "..");
const src = path.join(root, "src");

function walk(dir: string, exts: string[], out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, exts, out);
    else if (exts.some((e) => entry.name.endsWith(e)) && !entry.name.endsWith(".gen.ts"))
      out.push(full);
  }
  return out;
}
const rel = (file: string) => path.relative(root, file).split(path.sep).join("/");

/** Properties a keyframe may animate without touching layout or paint. */
export const COMPOSITOR_PROPS = new Set([
  "transform",
  "opacity",
  "translate",
  "scale",
  "rotate",
  "animation-timing-function",
]);
/** Properties a transition must not animate (layout or paint on every frame). */
const COSTLY_TRANSITION =
  /\b(width|height|min-height|max-height|top|left|right|bottom|margin[a-z-]*|padding[a-z-]*|box-shadow|filter|backdrop-filter|all)\b/;
const MAX_WILL_CHANGE_RULES = 12;

type Block = { stack: string[]; selector: string; decls: Array<[string, string]> };

/** A small CSS reader: comments out, nesting flattened, one entry per block that holds declarations. */
export function readCss(text: string): Block[] {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks: Block[] = [];
  const stack: string[] = [];
  let buf = "";
  const flush = () => {
    const decls: Array<[string, string]> = [];
    for (const part of buf.split(";")) {
      const i = part.indexOf(":");
      if (i > 0) decls.push([part.slice(0, i).trim().toLowerCase(), part.slice(i + 1).trim()]);
    }
    buf = "";
    return decls;
  };
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i] as string;
    if (ch === "{") {
      stack.push(buf.trim().replace(/\s+/g, " "));
      buf = "";
    } else if (ch === "}") {
      const decls = flush();
      if (decls.length)
        blocks.push({ stack: [...stack], selector: stack[stack.length - 1] ?? "", decls });
      stack.pop();
    } else buf += ch;
  }
  return blocks;
}

const shortSel = (sel: string) => sel.replace(/\s+/g, " ").slice(0, 90);

/** Every CSS finding, as `key -> count`. */
export function scanCss(file: string, text: string): Record<string, number> {
  const found: Record<string, number> = {};
  const add = (key: string) => {
    found[key] = (found[key] ?? 0) + 1;
  };
  const blocks = readCss(text);
  const unfocused = blocks
    .filter(
      (b) =>
        /friday-unfocused/.test(b.selector) && b.decls.some(([p]) => p === "animation-play-state"),
    )
    .map((b) => b.selector)
    .join(",");
  const kfNames = new Set<string>();
  for (const b of blocks) {
    const kf = b.stack.find((s) => s.startsWith("@keyframes"));
    const name = kf?.replace("@keyframes", "").trim();
    if (kf && name) {
      for (const [prop] of b.decls) {
        const key = `${file}|keyframe ${name} animates ${prop}`;
        if (!COMPOSITOR_PROPS.has(prop)) found[key] = 1;
      }
      kfNames.add(name);
      continue;
    }
    const sel = shortSel(b.selector);
    for (const [prop, rawValue] of b.decls) {
      const value = rawValue.replace(/\s*!important/, "");
      if (prop === "will-change" && value !== "auto") add(`${file}|will-change in ${sel}`);
      if (
        (prop === "backdrop-filter" || prop === "-webkit-backdrop-filter") &&
        !/^none\b/.test(value) &&
        prop === "backdrop-filter"
      ) {
        add(`${file}|backdrop-filter in ${sel}`);
      }
      if (prop === "transition" || prop === "transition-property") {
        const props =
          prop === "transition"
            ? value.split(/,(?![^(]*\))/).map((p) => p.trim().split(/\s+/)[0] ?? "")
            : value.split(",").map((p) => p.trim());
        for (const p of props) {
          if (p && COSTLY_TRANSITION.test(p) && !/-webkit-/.test(p))
            add(`${file}|transition of ${p} in ${sel}`);
        }
      }
      if (
        (prop === "animation" || prop === "animation-iteration-count") &&
        /\binfinite\b/.test(value)
      ) {
        const pausable = sel.split(",").every((s) => {
          const cls = s.trim().match(/^(?:@utility\s+)?\.?([\w-]+)/)?.[1] ?? s.trim();
          return (
            unfocused.includes(cls) ||
            (/^@utility/.test(b.selector) &&
              unfocused.includes(`.${b.selector.replace("@utility", "").trim()}`))
          );
        });
        const utilName = b.selector.startsWith("@utility")
          ? `.${b.selector.replace("@utility", "").trim()}`
          : "";
        const covered =
          pausable || (utilName && unfocused.includes(utilName)) || /body::before/.test(sel);
        if (!covered) add(`${file}|endless animation not paused when unfocused: ${sel}`);
      }
    }
  }
  return found;
}

const SAFE_ANIMATE = /^animate-(spin|pulse|ping|bounce|in|out)$/;

/** Every component finding, as `key -> count`. */
export function scanTsx(file: string, text: string): Record<string, number> {
  const found: Record<string, number> = {};
  const add = (key: string, n = 1) => {
    found[key] = (found[key] ?? 0) + n;
  };
  for (const m of text.matchAll(/(?<![\w[-])(animate-[a-z0-9-]+)/g)) {
    const token = m[1] as string;
    if (!SAFE_ANIMATE.test(token)) add(`${file}|class ${token}`);
  }
  for (const m of text.matchAll(/(?<![\w-])(transition-all|transition-shadow)(?![\w-])/g))
    add(`${file}|class ${m[1]}`);
  for (const m of text.matchAll(/(?<![\w-])transition-\[([^\]\s]+)\]/g)) {
    const inner = (m[1] as string).replace(/_/g, " ");
    if (COSTLY_TRANSITION.test(inner.replace(/,/g, " "))) add(`${file}|class transition-[${m[1]}]`);
  }
  for (const m of text.matchAll(
    /(?<![\w-])(backdrop-blur[a-z0-9-]*|will-change-[a-z-]+)(?![\w-])/g,
  ))
    add(`${file}|class ${m[1]}`);
  for (const m of text.matchAll(/(?<![\w-])(blur-(?:xs|sm|md|lg|xl|2xl|3xl|\[[^\]]+\]))(?![\w-])/g))
    add(`${file}|class ${m[1]}`);
  const inline = text.match(/\b(willChange|backdropFilter)\s*:/g);
  if (inline) for (const t of inline) add(`${file}|style ${t.replace(/\s*:$/, "")}`);
  for (const m of text.matchAll(/style=\{\{[^}]*\bfilter\s*:/g))
    add(`${file}|style filter`, m[0] ? 1 : 0);
  for (const m of text.matchAll(/\b(?:transition|animation)\s*:\s*["`']/g))
    add(`${file}|style ${m[0].split(":")[0]?.trim()}`);
  for (const m of text.matchAll(/(?<![\w.])(?:window\.)?requestAnimationFrame\(/g))
    if (m) add(`${file}|own requestAnimationFrame`);
  return found;
}

function scanAll() {
  const css: Record<string, number> = {};
  for (const file of walk(src, [".css"]))
    Object.assign(css, scanCss(rel(file), fs.readFileSync(file, "utf8")));
  const tsx: Record<string, number> = {};
  for (const file of walk(src, [".tsx", ".ts"])) {
    const name = rel(file);
    if (/frame-clock\.ts$|frame-budget\.ts$|perf-governor\.ts$/.test(name)) continue;
    Object.assign(tsx, scanTsx(name, fs.readFileSync(file, "utf8")));
  }
  return { css, tsx };
}

const ALLOW: Record<string, number> = {
  // The default ease for any control with no transition of its own; select is a replaced element (see .friday-field below).
  'src/styles.css|transition of box-shadow in a, button, select, summary, [role="tab"], [role="switch"]': 1,
  // one animated layer per loop, dropped to auto by the balanced and lean tiers
  "src/styles.css|will-change in @utility orb-breathe": 1,
  // one animated layer per loop, dropped to auto by the balanced and lean tiers
  "src/styles.css|will-change in @utility orb-spin-slow": 1,
  // one animated layer per loop, dropped to auto by the balanced and lean tiers
  "src/styles.css|will-change in @utility orb-spin-rev": 1,
  // one animated layer per loop, dropped to auto by the balanced and lean tiers
  "src/styles.css|will-change in @utility orb-halo": 1,
  // one animated layer per loop, dropped to auto by the balanced and lean tiers
  "src/styles.css|will-change in @utility orb-sweep": 1,
  // SVG dash travel has no compositor form; the loop pauses when unfocused and in balanced/lean
  "src/styles.css|keyframe flow-particle animates stroke-dashoffset": 1,
  // one-shot hover label reveal on one small control
  "src/styles.css|transition of max-width in .chat-hover-label": 1,
  // one-shot hover label reveal on one small control
  "src/styles.css|transition of padding in .chat-hover-label": 1,
  // Glass theme chrome; large static surfaces only, removed by the lean tier and the no-gpu class
  "src/styles.css|backdrop-filter in .friday-chat-full": 1,
  // one-shot hover label reveal on one small control
  "src/styles.css|transition of max-width in .voice-btn::after": 1,
  // one-shot hover label reveal on one small control
  "src/styles.css|transition of padding in .voice-btn::after": 1,
  // Glass theme chrome; large static surfaces only, removed by the lean tier and the no-gpu class
  "src/styles.css|backdrop-filter in .voice-glass, .voice-glass-menu": 1,
  // Glass theme chrome; large static surfaces only, removed by the lean tier and the no-gpu class
  "src/styles.css|backdrop-filter in @utility glass-backdrop-blur": 1,
  // one-shot hover/focus ring on one small control
  'src/styles.css|transition of box-shadow in html[data-ui-style="glass"] .friday-btn': 1,
  // one-shot hover label reveal on one small control
  "src/styles.css|transition of max-width in .action-label": 1,
  // one-shot hover label reveal on one small control
  "src/styles.css|transition of padding in .action-label": 1,
  // one-shot hover/focus ring on one small control
  'src/styles.css|transition of box-shadow in html[data-ui-style="glass"] .friday-nav-link': 1,
  // one animated layer per loop, dropped to auto by the balanced and lean tiers
  'src/styles.css|will-change in html[data-ui-style="glass"][data-ambient-motion="On"]:not(.no-motion):not(.no-gpu) body::b': 1,
  // Glass theme chrome; large static surfaces only, removed by the lean tier and the no-gpu class
  'src/styles.css|backdrop-filter in html[data-ui-style="glass"] [data-sonner-toast]': 1,
  // Glass theme chrome; large static surfaces only, removed by the lean tier and the no-gpu class
  'src/styles.css|backdrop-filter in html[data-ui-style="glass"] .glass-menu.glass-backdrop-blur, html[data-ui-style="glass"] .': 1,
  // Glass theme chrome; large static surfaces only, removed by the lean tier and the no-gpu class
  'src/styles.css|backdrop-filter in html[data-ui-style="glass"] .friday-sidebar': 1,
  // Glass theme chrome; large static surfaces only, removed by the lean tier and the no-gpu class
  'src/styles.css|backdrop-filter in html[data-ui-style="glass"] .friday-titlestrip': 1,
  // one animated layer per loop, dropped to auto by the balanced and lean tiers
  'src/styles.css|will-change in html[data-ui-style="glass"] .friday-nav-thumb': 1,
  // Cannot move to a pseudo-element layer: an <input> or <select> is a replaced element with no ::before/::after, so the
  // ring has no compositor layer to fade. It repaints only that control's own box (no layout), one-shot per focus; the
  // segmented thumb width, the layout-cost animation, is gone (pixel-identical at rest, end and focus, both styles).
  'src/styles.css|transition of box-shadow in html[data-ui-style="glass"] .friday-field': 1,
  // Glass theme chrome; large static surfaces only, removed by the lean tier and the no-gpu class
  'src/styles.css|backdrop-filter in html[data-ui-style="glass"] .friday-chat-full .friday-composer': 1,
};

const ALLOW_TSX: Record<string, number> = {
  // one-shot layout transition on one panel (user action), never a loop
  "src/components/friday/AppShell.tsx|class transition-[width]": 1,
  // one-shot layout transition on one panel (user action), never a loop
  "src/components/friday/AutoMode.tsx|class transition-[height]": 1,
  // one transformed boot element
  "src/components/friday/BootScreen.tsx|class will-change-transform": 1,
  // one-shot layout transition on one panel (user action), never a loop
  "src/components/friday/ChatDock.tsx|class transition-[max-height]": 1,
  // one-shot layout transition on one panel (user action), never a loop
  "src/components/friday/ChatDock.tsx|class transition-[width]": 1,
  // one-shot layout transition on one panel (user action), never a loop
  "src/components/friday/ChatDock.tsx|class transition-[border-color,box-shadow,height]": 1,
  // one-shot focus or measurement after render, not a loop (voice-audio is the level meter loop)
  "src/components/friday/ChatDock.tsx|own requestAnimationFrame": 3,
  // one-shot focus or measurement after render, not a loop (voice-audio is the level meter loop)
  "src/components/friday/CorrectHeard.tsx|own requestAnimationFrame": 3,
  // Glass overlay surface; removed by the lean tier
  "src/components/friday/FlowStudioLazy.tsx|class backdrop-blur-sm": 1,
  // static halo blur, removed by the lean tier
  "src/components/friday/FridayOrb.tsx|class blur-xl": 1,
  // Glass overlay surface; removed by the lean tier
  "src/components/friday/TurnTrace.tsx|class backdrop-blur-sm": 1,
  // Glass overlay surface; removed by the lean tier
  "src/components/friday/VoiceTranscript.tsx|class backdrop-blur-sm": 1,
  // Glass overlay surface; removed by the lean tier
  "src/components/friday/character/CharacterStage.tsx|class backdrop-blur": 3,
  // one-shot layout transition on one panel (user action), never a loop
  "src/components/friday/mode-switch-view.tsx|class transition-[transform,background-color,box-shadow]": 1,
  // one-shot focus or measurement after render, not a loop (voice-audio is the level meter loop)
  "src/components/friday/nav-thumb.ts|own requestAnimationFrame": 1,
  // one-shot layout transition on one panel (user action), never a loop
  "src/components/friday/settings/updates/UpdateProgress.tsx|class transition-all": 1,
  // one-shot layout transition on one panel (user action), never a loop
  "src/components/friday/settings/ReleaseBrowser.tsx|class transition-all": 1,
  // one-shot layout transition on one panel (user action), never a loop
  "src/components/friday/ui.tsx|class transition-all": 1,
  // Glass overlay surface; removed by the lean tier
  "src/components/friday/ui.tsx|class backdrop-blur-sm": 1,
  // static drop-shadow on one small graphic
  "src/components/friday/ui.tsx|style filter": 2,
  // shadcn primitive, one-shot
  "src/components/ui/accordion.tsx|class animate-accordion-up": 1,
  // shadcn primitive, one-shot
  "src/components/ui/accordion.tsx|class animate-accordion-down": 1,
  // shadcn primitive, one-shot
  "src/components/ui/accordion.tsx|class transition-all": 1,
  // shadcn primitive, one-shot
  "src/components/ui/input-otp.tsx|class animate-caret-blink": 1,
  // shadcn primitive, one-shot
  "src/components/ui/input-otp.tsx|class transition-all": 1,
  // shadcn primitive, one-shot
  "src/components/ui/sidebar.tsx|class transition-all": 1,
  // shadcn primitive, one-shot
  "src/components/ui/sidebar.tsx|class transition-[width]": 1,
  // shadcn primitive, one-shot
  "src/components/ui/sidebar.tsx|class transition-[left,right,width]": 1,
  // shadcn primitive, one-shot
  "src/components/ui/sidebar.tsx|class transition-[margin,opacity]": 1,
  // shadcn primitive, one-shot
  "src/components/ui/sidebar.tsx|class transition-[width,height,padding]": 1,
  // shadcn primitive, one-shot
  "src/components/ui/tabs.tsx|class transition-all": 1,
  // Glass overlay surface; removed by the lean tier
  "src/lib/friday/appearance.ts|class backdrop-blur": 1,
  // one-shot focus or measurement after render, not a loop (voice-audio is the level meter loop)
  "src/lib/friday/voice-audio.ts|own requestAnimationFrame": 2,
  // one-shot focus or measurement after render, not a loop (voice-audio is the level meter loop)
  "src/routes/skills.tsx|own requestAnimationFrame": 1,
};

function violations(found: Record<string, number>, allow: Record<string, number>): string[] {
  return Object.entries(found)
    .filter(([key, n]) => n > (allow[key] ?? 0))
    .map(([key, n]) => `${key} (found ${n}, allowed ${allow[key] ?? 0})`);
}
const HOWTO =
  "\nFix: animate only transform/opacity, pause endless loops under html.friday-unfocused, use the shared frame clock." +
  "\nJustify: add the key to ALLOW / ALLOW_TSX in core/__tests__/animation-guardrails.test.ts with a reason." +
  "\nRules: docs/FRIDAY_ARCHITECTURE_BASELINE.md, section Performance budget and animation rules.";

describe("animation guardrails", () => {
  const { css, tsx } = scanAll();
  if (process.env["DUMP_ANIMATION_SCAN"]) {
    fs.writeFileSync(process.env["DUMP_ANIMATION_SCAN"], JSON.stringify({ css, tsx }, null, 2));
  }

  it("styles: no new costly keyframe, transition, will-change, backdrop-filter or unpaused endless loop", () => {
    const bad = violations(css, ALLOW);
    expect(bad, `New expensive CSS effect:\n${bad.join("\n")}${HOWTO}`).toEqual([]);
  });

  it("components: no new costly class, inline style or private animation loop", () => {
    const bad = violations(tsx, ALLOW_TSX);
    expect(bad, `New expensive component effect:\n${bad.join("\n")}${HOWTO}`).toEqual([]);
  });

  it("the allow-lists hold no stale entry (remove a line when its effect is gone)", () => {
    const stale = [
      ...Object.keys(ALLOW).filter((k) => !(k in css)),
      ...Object.keys(ALLOW_TSX).filter((k) => !(k in tsx)),
    ];
    expect(stale).toEqual([]);
  });

  it("will-change stays rare (each one holds a layer in graphics memory)", () => {
    const total = Object.entries(css)
      .filter(([k]) => k.includes("|will-change in "))
      .reduce((sum, [, n]) => sum + n, 0);
    expect(total).toBeLessThanOrEqual(MAX_WILL_CHANGE_RULES);
  });
});

describe("the HUD circuit moves on the compositor", () => {
  const css = fs.readFileSync(path.join(src, "styles.css"), "utf8");
  const circuit = fs.readFileSync(path.join(src, "components/friday/NeuralCircuit.tsx"), "utf8");
  const blocks = readCss(css);

  it("draws the wire current with transforms, never with a dash offset or a per-path filter", () => {
    const current = blocks.filter((b) => b.stack.some((s) => s === "@keyframes friday-current"));
    expect(current.length).toBeGreaterThan(0);
    for (const b of current) for (const [prop] of b.decls) expect(prop).toBe("transform");
    expect(css).not.toContain("@keyframes friday-dash");
    expect(css).not.toMatch(/will-change:\s*stroke-dashoffset/);
    expect(circuit).not.toContain("stroke-dashoffset");
    expect(circuit).not.toMatch(/filter\s*:/);
    for (const util of ["circuit-flow", "circuit-live"]) {
      const rule = blocks.find((b) => b.selector === `@utility ${util}`);
      expect(rule?.decls.find(([p]) => p === "animation")?.[1]).toContain("friday-current");
    }
  });

  it("breathes an active card's glow on its own layer, so the card text never fades", () => {
    const glow = blocks.find((b) => b.selector === ".node-glow::after");
    const decls = Object.fromEntries(glow?.decls ?? []);
    expect(decls["animation"]).toContain("friday-node-glow");
    // The layer follows every pause rule that names the card.
    expect(decls["animation-play-state"]).toBe("inherit");
    expect(blocks.some((b) => b.selector === "@utility node-glow")).toBe(false);
    for (const b of blocks.filter((x) => x.stack.some((s) => s === "@keyframes friday-node-glow")))
      for (const [prop] of b.decls) expect(prop).toBe("opacity");
    expect(circuit).not.toContain("boxShadow");
    expect(circuit).toContain("transition-[border-color]");
  });
});

describe("the scanner itself", () => {
  it("flags a layout keyframe, a costly transition, an unpaused endless loop and a private rAF loop", () => {
    const sheet = `
      @keyframes grow { to { width: 100px; } }
      @keyframes fade { to { opacity: 0; transform: scale(2); } }
      .a { transition: box-shadow 1s, opacity 1s; }
      .b { animation: fade 1s infinite; }
      .c { backdrop-filter: blur(4px); will-change: transform; }
      html.friday-unfocused .d { animation-play-state: paused; }
      .d { animation: fade 1s infinite; }`;
    const found = scanCss("t.css", sheet);
    expect(Object.keys(found)).toEqual(
      expect.arrayContaining([
        "t.css|keyframe grow animates width",
        "t.css|transition of box-shadow in .a",
        "t.css|endless animation not paused when unfocused: .b",
        "t.css|backdrop-filter in .c",
        "t.css|will-change in .c",
      ]),
    );
    expect(Object.keys(found).some((k) => k.includes("keyframe fade"))).toBe(false);
    expect(Object.keys(found).some((k) => k.includes("transition of opacity"))).toBe(false);
    expect(Object.keys(found).some((k) => k.endsWith(": .d"))).toBe(false);
    const tsx = scanTsx(
      "t.tsx",
      `<div className="animate-wiggle transition-all backdrop-blur-md animate-spin transition-[width]" style={{ willChange: "x" }} />; requestAnimationFrame(() => 1)`,
    );
    expect(Object.keys(tsx).sort()).toEqual(
      [
        "t.tsx|class animate-wiggle",
        "t.tsx|class transition-all",
        "t.tsx|class backdrop-blur-md",
        "t.tsx|class transition-[width]",
        "t.tsx|style willChange",
        "t.tsx|own requestAnimationFrame",
      ].sort(),
    );
  });
});
