/**
 * What the first screen is allowed to load.
 *
 * The renderer entry (src/renderer/main.tsx) and the root route reach, through static imports, every module that is
 * parsed and evaluated before the first paint. The heavy engines (voice, brain, doctor, installer, models, the flow
 * chart) are loaded right after the first paint through `import()` (AppShell.tsx, TitleStrip.tsx, shell-services.ts,
 * WiringVisualizerLazy.tsx, NotificationCenter.tsx). A static import that reaches one of them again would put it back
 * in front of the first paint, so this test walks the static graph and fails with the chain that did it.
 * Route files other than the root route are lazy chunks and are not part of the first screen.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..", "..");
const SRC = path.join(ROOT, "src");

function resolveSpec(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return null;
  for (const suffix of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
    const candidate = base + suffix;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function eagerGraph(): { files: Map<string, string | null> } {
  const files = new Map<string, string | null>();
  const visit = (file: string, via: string | null) => {
    if (files.has(file)) return;
    files.set(file, via);
    if (!/\.tsx?$/.test(file)) return;
    const text = readFileSync(file, "utf8");
    const pattern = /(?:^|\n)\s*(import|export)\s+(type\s+)?([^;'"]*?\s+from\s*)?['"]([^'"]+)['"]/g;
    for (const m of text.matchAll(pattern)) {
      if (m[2]) continue;
      const target = resolveSpec(file, m[4] ?? "");
      if (!target) continue;
      if (/[\\/]src[\\/]routes[\\/]/.test(target) && !/__root\.tsx$/.test(target)) continue;
      visit(target, file);
    }
  };
  visit(path.join(SRC, "renderer", "main.tsx"), null);
  visit(path.join(SRC, "routes", "__root.tsx"), "root");
  return { files };
}

function chain(files: Map<string, string | null>, target: string): string {
  const out: string[] = [];
  let current: string | null | undefined = target;
  while (current && out.length < 12) {
    out.push(path.relative(SRC, current));
    current = files.get(current);
  }
  return out.join(" <- ");
}

/** Large engines that must stay behind import(): each is loaded after the first paint. */
const LAZY_ONLY = [
  "lib/friday/ask.ts",
  "lib/friday/sandbox-agent.ts",
  "lib/friday/desk-bridge.ts",
  "lib/friday/self/workflow-launch.ts",
  "lib/friday/assistant-mode.ts",
  "lib/friday/brain-engine.ts",
  "lib/friday/doctor-engine.ts",
  "lib/friday/installer-engine.ts",
  "lib/friday/models-engine.ts",
  "lib/friday/model-routing-contract.ts",
  "lib/friday/voice-library.ts",
  "lib/friday/voice-stt.ts",
  "lib/friday/voice-session.ts",
  "lib/friday/self/autonomous-core.ts",
  "lib/friday/self/task-graph.ts",
  "lib/friday/flow-chart.ts",
  "lib/friday/flow-adapters.ts",
  "lib/friday/wiring.ts",
  "lib/friday/brain/self-diagnosis.ts",
  "lib/friday/library-engine.ts",
  "lib/friday/project-workspace-engine.ts",
  "lib/friday/character/link.ts",
] as const;

/** Source bytes (TypeScript and CSS, no images) the first screen may statically reach. A raise needs a reason. 1345: the voice mode and per-stage choice state (assistant-mode, preferences, the desktop bridge) is read by the first screen; the pickers and the test plan stay lazy. +10 for memory upkeep: the engine's elapsed decay, the forgotten-content check, the purge funnel and the state-scrub bridge sit in the modules the first screen already reads. +25 for the memory write path: the cue reader, the extractor, the write gate, the vault client and the post-turn capture are imported by the brain and the settings intents that the first screen already reads, because a plain "yaad rakhna" must be written before the reply, not after a lazy load; config/memory-cues.json is data and is not counted. +10 for governed recall: the one recall path (brain/memory-recall.ts) and the Roman/Devanagari script variants in the ranker are called by the brain, the runtime and the learning engine that the first screen already reads; the FTS client and the vector index load on demand. +5 for the nightly memory tidy-up: the engine's two write doors (applyPatches, restoreRows), the undo-journal rows and the voice undo sit in the engine, the conduct module and the voice mode the first screen already reads; the consolidator, its files client and the dreaming hand-off load on demand (dynamic import). +1 for the unhandled-rejection pass: the first-screen desktop bridge, the defer helper and the live metric and health hooks now catch a rejected bridge call instead of leaving it unhandled (the failure path stays quiet; no feature added). +30 for the stored voice settings: the preferences store the first screen reads now cleans the manual engine picks, the per-engine voice map (voice-engine/identity-prefs.ts, import-free), the listening-plan pins (audio-pins.ts), the measured-tuning record (audio-tuning-record.ts) and the push-to-talk key (push-to-talk-key.ts); the identity, the plan, the tuner and every engine stay lazy, and the heavy-engine test above is unchanged. Raised to 1410 (measured 1404) for the 2026-12-20 round: the FPS chip's reading (frame-budget.ts, perf-governor.ts, TitleStrip.tsx), the readable circuit layout and wire pieces and the voice error chip owner (chat-level.ts), the bridge types for the governor, the GPU state and the root index (desktop.ts, types only at run time), the update verdict (github-updates.ts) and the matching styles.css rules, about 25 KB in modules the first screen already reads; no new module joined the first screen and the heavy-engine test above is unchanged. Raised to 1425 (measured 1416) for the HUD round of the same day, the owner's request: the measured card metrics, the even card rows, the settled stage size and the mark and caption geometry (chat-level.ts), the run flag and the quick return after a freeze (perf-governor.ts) and the panel's refresh rate for the FPS chip (frame-budget.ts), about 14 KB in modules the first screen already reads; no new module joined the first screen. Raised to 1435 (measured 1430) for the voice round of 2026-12-21, the owner's request for a correct voice mode with named labels: the stored Hinglish script, brain-for-voice mode, cloud voice per provider and Live switch with their sanitizers (preferences.ts), the ear's named-facts and Retry on GPU bridge types (desktop.ts, types only at run time) and the Auto cloud fill and default voices (voice-engine/voice-mode.ts), about 5 KB in modules the first screen already reads; no new module joined the first screen. Lowered to 1355 (measured 1345) with the Tools completion of 2026-12-25: asking a model to explain an alert (ask.ts with the sandbox reader behind it, about 90 KB) loads on the first Explain, and the two hand-overs of the root route (a workflow a Windows task started, the desk calls of a toolkit) load after the first paint. Raised to 1370 for the app-wide page kit of 2026-12-25 (about 14 KB): the host of the owner's questions, the key of the Ctrl+K palette, the notification filters and the tone table are read by the shell; the palette, the dialogs and the registries they search stay behind import(). */
const EAGER_SOURCE_BUDGET_KB = 1370;

describe("the first screen's static imports", () => {
  const { files } = eagerGraph();

  it("reach none of the heavy engines that load after the first paint", () => {
    const reached = LAZY_ONLY.filter((rel) => files.has(path.join(SRC, rel)));
    expect(reached.map((rel) => chain(files, path.join(SRC, rel)))).toEqual([]);
  });

  it("stay inside the recorded source budget", () => {
    let bytes = 0;
    for (const file of files.keys()) {
      if (/\.(tsx?|css)$/.test(file)) bytes += statSync(file).size;
    }
    expect(Math.round(bytes / 1024)).toBeLessThanOrEqual(EAGER_SOURCE_BUDGET_KB);
  });

  it("load the lazy engines through import() from the shell", () => {
    const read = (rel: string) => readFileSync(path.join(SRC, rel), "utf8");
    expect(read("components/friday/AppShell.tsx")).toContain(
      'import("@/lib/friday/shell-services")',
    );
    expect(read("components/friday/AppShell.tsx")).toContain("whenBootDone");
    expect(read("components/friday/TitleStrip.tsx")).toContain("TitleModeSwitch");
    expect(read("components/friday/WiringVisualizerLazy.tsx")).toContain("lazy(");
    expect(read("components/friday/NotificationCenter.tsx")).toContain(
      'import("@/lib/friday/notification-wiring")',
    );
  });
});
