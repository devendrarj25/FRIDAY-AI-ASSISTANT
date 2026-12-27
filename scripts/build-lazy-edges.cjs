/**
 * Renderer modules that are imported both ways on purpose.
 *
 * The bundler reports INEFFECTIVE_DYNAMIC_IMPORT when a module is loaded with
 * `import()` somewhere and statically imported elsewhere: the dynamic edge
 * cannot split a chunk. For the modules below the dynamic edge is kept anyway
 * (it breaks an import cycle, or defers a store whose constructor touches the
 * window, or is a lazy registry entry), so the build folds those warnings
 * into one summary line. Any other module with the same warning, and every
 * other warning code, still prints in full.
 *
 * Owner document: ARCHITECTURE.md, section "Both-ways imports". The test
 * core/__tests__/lazy-edges.test.ts fails when a module appears that is not
 * listed here, or when a listed module no longer needs its entry.
 */
const { countText } = require("./console-table.cjs");

const LAZY_EDGE_MODULES = [
  "src/lib/friday/assistant-mode.ts",
  "src/lib/friday/brain-engine.ts",
  "src/lib/friday/brain/self-diagnosis.ts",
  "src/lib/friday/brain/tool-router.ts",
  "src/lib/friday/brain/vector-index.ts",
  "src/lib/friday/brain/workflow-forge.ts",
  "src/lib/friday/capabilities.ts",
  "src/lib/friday/desktop.ts",
  "src/lib/friday/doctor-engine.ts",
  "src/lib/friday/flow-adapters.ts",
  "src/lib/friday/installer-engine.ts",
  "src/lib/friday/kernel-api.ts",
  "src/lib/friday/model-modes.ts",
  "src/lib/friday/models-engine.ts",
  "src/lib/friday/notifications.ts",
  "src/lib/friday/self/autonomy.ts",
  "src/lib/friday/self/governance.ts",
  "src/lib/friday/self/memory-controls.ts",
  "src/lib/friday/self/task-runners.ts",
  "src/lib/friday/terminal.ts",
  "src/lib/friday/voice-engine/voice-tasks.ts",
  "src/lib/friday/voice-stt.ts",
  "src/lib/friday/wiring.ts",
  "src/renderer/App.tsx",
];

/**
 * Also imported both ways, but the bundler prints nothing today because every
 * static importer sits in a lazily loaded route chunk. They stay listed so the
 * source scan in the test knows them; they are not filtered from the build log.
 */
const QUIET_BOTH_WAYS_MODULES = [
  "src/components/friday/PermissionsPanel.tsx",
  "src/components/friday/settings/VoiceAudioPickers.tsx",
  "src/components/friday/settings/VoiceModePicker.tsx",
  "src/components/friday/settings/voice/TurnTestCard.tsx",
  "src/lib/friday/ask.ts",
  "src/lib/friday/automations-awareness.ts",
  "src/lib/friday/automations-host.ts",
  "src/lib/friday/brain/agent-router.ts",
  "src/lib/friday/brain/capability-results.ts",
  "src/lib/friday/brain/cognitive-baseline.ts",
  "src/lib/friday/brain/collection-evidence.ts",
  "src/lib/friday/brain/core-brain.ts",
  "src/lib/friday/brain/module-router.ts",
  "src/lib/friday/brain/rule-book.ts",
  "src/lib/friday/brain/rule-match.ts",
  "src/lib/friday/brain/skill-router.ts",
  "src/lib/friday/brain/tool-forge-engine.ts",
  "src/lib/friday/brain/tool-forge.ts",
  "src/lib/friday/brain/tool-manager.ts",
  "src/lib/friday/brain/tool-proposals.ts",
  "src/lib/friday/brain/tool-turn.ts",
  "src/lib/friday/brain/workflow-engine.ts",
  "src/lib/friday/brain/workflow-router.ts",
  "src/lib/friday/brain/workflow-tools.ts",
  "src/lib/friday/capability-packs.ts",
  "src/lib/friday/collections.ts",
  "src/lib/friday/flow-diagram.ts",
  "src/lib/friday/flow-workflow.ts",
  "src/lib/friday/folder-health.ts",
  "src/lib/friday/github-updates.ts",
  "src/lib/friday/hub-engine.ts",
  "src/lib/friday/installer-awareness.ts",
  "src/lib/friday/learn-from-me.ts",
  "src/lib/friday/page-addresses.ts",
  "src/lib/friday/personal-desk.ts",
  "src/lib/friday/prompt-library.ts",
  "src/lib/friday/self/agent-run-store.ts",
  "src/lib/friday/self/bank-history.ts",
  "src/lib/friday/self/workflow-schedule.ts",
  "src/lib/friday/update-store.ts",
  "src/lib/friday/voice-library.ts",
  "src/lib/friday/voice-tone.ts",
];

const WARNING_CODE = "INEFFECTIVE_DYNAMIC_IMPORT";

/** The module a warning is about: the text starts with "<path> is dynamically imported by". */
function warnedModule(log) {
  const text = String((log && (log.message || log.text)) || "");
  const match = /(?:^|\s)(src\/\S+?) is dynamically imported by /.exec(text);
  return match ? match[1] : null;
}

/** Splits warnings into the documented ones and the new ones. */
function classify(modules) {
  const known = new Set(LAZY_EDGE_MODULES);
  return {
    expected: modules.filter((m) => known.has(m)),
    unexpected: modules.filter((m) => !known.has(m)),
  };
}

/**
 * Bundler plugin: swallows the documented warnings and prints one line at the
 * end of the build. Everything else goes through the default handler.
 */
function lazyEdgeLogPlugin() {
  const seen = new Set();
  return {
    name: "friday-lazy-edge-log",
    onLog(level, log) {
      if (level !== "warn" || !log || log.code !== WARNING_CODE) return undefined;
      const module = warnedModule(log);
      if (!module || !LAZY_EDGE_MODULES.includes(module)) return undefined;
      seen.add(module);
      return false;
    },
    closeBundle() {
      if (seen.size === 0) return;
      console.log(
        `${countText(seen.size, "module")} ${seen.size === 1 ? "is" : "are"} imported both ways on purpose (cycle-safe lazy edges); see ARCHITECTURE.md, Both-ways imports.`,
      );
    },
  };
}

module.exports = {
  LAZY_EDGE_MODULES,
  QUIET_BOTH_WAYS_MODULES,
  WARNING_CODE,
  warnedModule,
  classify,
  lazyEdgeLogPlugin,
};
