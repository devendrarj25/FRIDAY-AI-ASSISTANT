/**
 * What the home route (the window that opens first) loads with its first bundle.
 *
 * The renderer entry, the root route and the home route reach, through static imports, every module that is parsed
 * and evaluated before the first interaction. Auto mode, the import strip and the starter kit (capability-seed and
 * the marketplace catalog behind it) are fetched on first use through import(): this test walks the static graph and
 * fails with the chain that put one of them back in front of the first screen, and holds a byte ceiling that may
 * only shrink. Route files other than the root and home routes are lazy chunks and are not followed.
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

/** Every file reachable through static import/export-from edges, with the file that first reached it. */
function homeGraph(): Map<string, string | null> {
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
      const home = path.join(SRC, "routes", "index.tsx");
      if (
        /[\\/]src[\\/]routes[\\/]/.test(target) &&
        !/__root\.tsx$/.test(target) &&
        target !== home
      )
        continue;
      visit(target, file);
    }
  };
  visit(path.join(SRC, "renderer", "main.tsx"), null);
  visit(path.join(SRC, "routes", "__root.tsx"), "root");
  visit(path.join(SRC, "routes", "index.tsx"), "home");
  return files;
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

/** Loaded on first use, never with the home route. */
const ON_DEMAND = [
  "components/friday/AutoMode.tsx",
  // The voice session, the ear, the microphone and the voices start right after the first frame (assistant-live.ts); what
  // Doctor says about them comes with its first scan (doctor-voice.ts).
  "lib/friday/assistant-mode.ts",
  "lib/friday/voice-stt.ts",
  "lib/friday/voice-audio.ts",
  "lib/friday/voice-library.ts",
  "lib/friday/voice-doctor.ts",
  "lib/friday/doctor-voice.ts",
  "lib/friday/speech-core.ts",
  "lib/friday/voice-engine/stream-session.ts",
  "lib/friday/voice-engine/live-conversation.ts",
  // What the menus of the chat toolbar show: the first menu that opens, or the first idle moment, loads it.
  "components/friday/ChatMenus.tsx",
  "components/friday/ImportBar.tsx",
  // The one manager of tools, skills, plugins, agents, workflows and modules, what it needs, and the marketplace behind
  // it: only a line that names one of them needs it.
  "lib/friday/brain/tool-manager.ts",
  "lib/friday/brain/capability-hosts.ts",
  "lib/friday/brain/capability-choice.ts",
  "lib/friday/brain/capability-results.ts",
  "lib/friday/brain/tool-forge-packs.ts",
  "lib/friday/brain/approval-gate.ts",
  "lib/friday/marketplace.ts",
  "lib/friday/brain/tool-forge-engine.ts",
  // A change a model asked for, and the desk calls of a toolkit: loaded when one arrives.
  "lib/friday/brain/tool-proposals.ts",
  "lib/friday/desk-services.ts",
  // The tool router (scoring, argument reading, the live-fact lane): the chat turn imports it when it routes tools.
  "lib/friday/brain/tool-router.ts",
  "lib/friday/capability-seed.ts",
  "lib/friday/use-imports.ts",
  // Workflows on the canvas, and the step and trigger model behind them: a drawing that becomes one, and their page.
  "lib/friday/flow-workflow.ts",
  "lib/friday/brain/workflow-model.ts",
  "lib/friday/self/workflow-triggers.ts",
  // The tabs of every page, the word table of every language, the stores of the sections and what searches them: a
  // question about a page, a section's own line or its page loads them.
  // Her picture of herself, and the answers about her folder: the first question about them loads them.
  "lib/friday/brain/self-model.ts",
  "lib/friday/folder-health.ts",
  "lib/friday/page-addresses.ts",
  "lib/friday/brain/tool-phrases.ts",
  "lib/friday/brain/task-manager.ts",
  "lib/friday/task-view.ts",
  "lib/friday/collections.ts",
  "lib/friday/capability-packs.ts",
  "lib/friday/prompt-library.ts",
  // The Hub's store comes after the first capability scan, the training rails when the night schedule opens.
  "lib/friday/hub-engine.ts",
  "lib/friday/learn-from-me.ts",
] as const;

/**
 * Source bytes (TypeScript and CSS, no images) the home route may statically reach. It may only shrink; a raise
 * needs a reason. Measured at 6845 KB when Auto mode, the import strip and the starter kit moved behind import().
 * Raised to 7200 KB for one reason: the voice end-to-end work (the listening plan, the ear ladder, the one voice
 * identity, the health lines, about 270 KB of source) is read by the shell's voice state and is reached statically.
 * Moving it behind import() is a start-up task recorded in FRIDAY_STATE.md.
 * Raised to 7220 KB (measured 7210) for the voice pipeline wiring of 2026-12-18: the managed microphone layer, the one
 * voice inventory and the voice flow fixes (about 10 KB) are read by the same voice state. Same start-up task.
 * Raised to 7240 KB (measured 7228) for the Models selection layer of 2026-12-18: the jobs registry that the catalog's
 * task list now derives from, the Manual fallback policy in the registry and the contract, and the transfer
 * pause/resume/cancel methods of the models engine (about 18 KB). The selection-mode resolver (about 40 KB) is loaded
 * on first use through import() and stays out of the first bundle.
 * Raised to 7260 KB (measured 7241) for the listening wiring of 2026-12-18: the echo mode word, the denoise engine
 * the plan sends, the PC class slack and the Bluetooth advice (about 13 KB) are read by the same voice state.
 * Raised to 7320 KB (measured 7307) for the Install Manager rebuild of 2026-12-19, the owner's request: the installer
 * store the shell reads (the Needs OK consent step, one update verdict, the model-file filter) and the section helpers
 * it imports grew by about 45 KB. Moving the installer store behind import() belongs to the same start-up task.
 * Raised to 7430 KB (measured 7417) for the install-manager round of 2026-12-20: the root index read and its answers
 * (installer-awareness.ts, installer-answers.ts, about 24 KB), the governor's runtime commands in models-command.ts
 * (evict, relieve, idle policy, about 16 KB), the GPU use answer and fleet placement (pc-awareness.ts, runner-status.ts,
 * fleet-snapshot.ts), the voice repair and readiness lines, the FPS reading and the circuit layout (about 70 KB in all)
 * sit in modules the brain, the voice state and the shell already read statically. No new module joined the graph;
 * moving the brain's command parsers behind import() belongs to the same start-up task.
 * Raised to 7490 KB (measured 7471) for the HUD round of 2026-12-20, the owner's request (bigger logo, no card overlap,
 * a HUD that never freezes, an honest FPS chip): the measured card metrics, the even card rows, the settled stage size
 * and the mark and caption geometry in chat-level.ts, the run flag and quick return in perf-governor.ts and the panel
 * rate in frame-budget.ts (about 14 KB), plus the voice changes of the same day in modules already read. No new module
 * joined the graph.
 * Raised to 7550 KB (measured 7535) for the Tools rebuild of 2026-12-20, the owner's request (20 toolkits with
 * per-action switches, FRIDAY using and managing them in chat and voice): the per-action router with argument
 * extraction in tool-router.ts (about 27 KB), the raise-only risk check and v2 manifests in tool-forge.ts (about 20 KB)
 * and the bulk switch bridge in capability-trees.ts (about 9 KB) sit in modules the brain already read statically. The
 * new chat tool manager (about 40 KB) loads on first use through import() and is pinned out of the first bundle above.
 *
 * Raised to 7600 KB (measured 7595) for the voice round of 2026-12-21, the owner's request (a live, correct voice mode
 * in Local, Cloud, Hybrid and Auto with named speech-to-text and voice labels): the ear-readiness verdicts and the
 * spoken cap in assistant-mode.ts and voice-heal.ts, the named ear and speaker lines in ear-lines.ts, the hearing rows
 * in voice-diagnostics-rows.ts and the Auto cloud fill in voice-mode.ts, all in modules the home route already read
 * statically. The Live conversation glue loads on first use through import() from the shell's voice host.
 *
 * Lowered to 7560 KB (measured 7542) with the Tools completion of 2026-12-25: the late-tool lane, the live tool picture
 * and the offered changes added about 30 KB to modules this route already reads, and the skill and plugin managers with
 * the marketplace behind them (about 110 KB) moved behind import(), pinned above.
 *
 * Lowered to 7510 KB (measured 7471) with the one manager of all six kinds of 2026-12-25: the workflow canvas with the
 * step and trigger model (about 90 KB), which a new import had put in front of the first screen, loads on first use.
 *
 * Held at 7510 KB (measured 7482) with the sections of 2026-12-26 (automations, prompts, packs, tasks, channels,
 * collections, rules): they had brought 7749 KB in front of the first screen, and the modules pinned above moved behind
 * import() instead of a higher number. Measured 7503 after the review of those sections: what follows a talk ("usko band
 * karo", "the second one") reads every line and came in, the first-run permissions and the steps of a turn moved out.
 *
 * Lowered to 5950 KB (measured 5863; it had grown to 7799) on 2026-12-26: the start-up task named above is done. The
 * voice session registers itself with a small stand-in the screen reads (assistant-live.ts), Doctor's voice rows and
 * the speech self-test load with the first scan, and the remembered speech status no longer brings the recogniser.
 */
const HOME_SOURCE_BUDGET_KB = 5950;

describe("the home route's static imports", () => {
  const files = homeGraph();

  it("reach none of the modules that load on first use", () => {
    const reached = ON_DEMAND.filter((rel) => files.has(path.join(SRC, rel)));
    expect(reached.map((rel) => chain(files, path.join(SRC, rel)))).toEqual([]);
  });

  it("stay inside the recorded source budget", () => {
    let bytes = 0;
    for (const file of files.keys()) {
      if (/\.(tsx?|css)$/.test(file)) bytes += statSync(file).size;
    }
    expect(Math.round(bytes / 1024)).toBeLessThanOrEqual(HOME_SOURCE_BUDGET_KB);
  });

  it("load Auto mode, the import strip and the starter kit through import()", () => {
    const read = (rel: string) => readFileSync(path.join(SRC, rel), "utf8");
    expect(read("components/friday/MainWindow.tsx")).toContain(
      'import("@/components/friday/AutoMode")',
    );
    expect(read("components/friday/AppShell.tsx")).toContain(
      'import("@/components/friday/ImportBar")',
    );
    expect(read("lib/friday/runtime.ts")).toContain('import("./capability-seed")');
  });
});
