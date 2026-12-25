/**
 * "No feature removed" guard for the UI redesign. Every control label that
 * existed in src/routes and src/components/friday before the upgrade must
 * still exist somewhere in that source (it may move between files, into a
 * shared primitive or a More menu). The only exception is a reviewed rename
 * listed below with the same meaning. Icon-only buttons must carry a name.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import baseline from "../fixtures/ui-control-baseline.json";
import {
  collectLabels,
  controlFiles,
  controlLabels,
  deadControls,
  iconOnlyWithoutName,
} from "./helpers/ui-controls";

const ROOT = process.cwd();

/** Reviewed renames: old label → new label with the same meaning. */
export const RENAMES: Record<string, string> = {
  // The import run chips were a bare "· v ·" text artefact of the
  // "{name} · v{version} · {status}" label; they are now FilterTabs whose
  // label is built from the same three fields, above the Pipeline panel.
  "· v ·": "Pipeline",
  // The Models import panel became a real picker with drop, retry and a test
  // answer; it is the same control under a plainer name, with a neutral example path.
  "Import a local model": "Add your own model",
  "C:\\FRIDAY\\models\\my-model.gguf": "C:\\Models\\my-model.gguf",
  // The first-run folder example follows the default root name (owner's message, 2026-12-13).
  "D:\\FRIDAY": "D:\\FRIDAY-AI-ASSISTANT",
  // The search box now also searches online on Enter.
  "Search models…": "Search models… (Enter searches online)",
  // Settings → Updates takes a read-only fine-grained token (Contents: Read-only),
  // so its example is a fine-grained one instead of a classic "ghp_" token.
  "ghp_…": "github_pat_… (Contents: Read-only)",
  // The speaker stub (a status toast and a delete button) became real voice enrolment (Settings → Voice → My voice):
  // recording, a built profile, a test, and "Forget my voice".
  "Enrol voiceprint": "Build my voice profile",
  "Forget voiceprint": "Forget my voice",
  // Mute also closes the microphone, so the title says so; the wake word in the idle hands-free label is the stored
  // one, and the literal now reads as a fallback when none is set.
  "Mute FRIDAY": "Mute: stops her voice and the microphone",
  "Unmute FRIDAY": "Unmute: brings her voice and the microphone back",
  "say “FRIDAY …”": "Hands-free off",
  // Settings → Voice: the row on the tray pause is "Pause listening"; "Mute voice and microphone" is its own row on the mute store.
  "Mute microphone": "Pause listening",
  "Speaker match threshold":
    "Speaker match bar (0.30 to 0.99; 0.75 is what your saved voice was measured at)",
  // Voice diagnostics: the actions are the shared ghost Button with sentence-case labels (they were small
  // upper-cased text), same meaning.
  "copy diagnostics": "Copy diagnostics",
  "fix voice": "Fix voice",
  "listening…": "Listening…",
  "mic test": "Mic test",
  "probing…": "Probing…",
  "reset microphone": "Reset microphone",
  "speak test": "Speak test",
  "speaking…": "Speaking…",
  // The cosmetic GPU toggle became the real Graphics acceleration choice (Auto, On, Off) beside a Compute choice
  // (Settings > Performance and Appearance); the owner asked for it.
  "GPU-accelerated rendering": "Graphics acceleration",
  "GPU-accelerated rendering (recommended)": "Graphics acceleration",
  // The Models page moved from 3 sections and 9 tabs to five tabs (Chat, Voice, Local, Cloud, Limits) with Daily
  // panels and Manage accordions (owner's request, upgrade/models-chat-voice-local-cloud). The retired tab labels
  // below name panels that kept their controls: each points at the panel that took the tab's place.
  Activity: "Model activity log",
  Benchmarks: "Benchmarks & comparison",
  "Import & Connect": "Connect a cloud provider",
  Providers: "All cloud providers",
  "Cloud providers": "All cloud providers",
  // The Cloud allowlist is the shared model row with its own checkbox (it no longer draws a switch per model), the
  // key field's example follows the plain-ASCII form, and the paid confirmation is the "Confirm paid" button itself.
  "Cloud models": "Cloud models allowlist",
  "Confirm paid before this model is used": "Confirm paid models",
  paid: "Select all paid",
  "sk-…": "sk-...",
  // The Install Manager's header and Maintenance both re-read every package (the same call); the duplicate went
  // with the page's arrangement (owner's request, upgrade/install-manager), and "Update all" carries its count as
  // a chip instead of "(n)" in its label, like the Models page.
  "Verify Config": "Verify All",
  "Update all ()": "Update all",
  // The Auto strip's hands-free button says its own state; how to talk now moved into its tooltip, and the Voice
  // diagnostics "route" row is the speaking route (it was read as the hearing language). The owner asked for named
  // voice labels (upgrade/tools-section, voice round 9).
  "hands-free · just talk": "Hands-free on",
  "awake · go ahead": "Hands-free off",
  "Hands-free: speak without repeating the wake word": "Hands-free on",
  route: "speaking route",
};

/**
 * Labels of the Tools page that the shared page kit writes from the page's own words (`wordsOf("tool", …)` in
 * src/routes/tools.tsx), so every kind of page has the same control under its own name. What is on screen is unchanged
 * (core/__tests__/tools-page.test.ts presses them by these words); here each one names the source that writes it.
 */
const KIT = "src/components/friday/capability";
const FROM_WORDS: Record<string, { file: string; writes: string }> = {
  "Category of the new tool": {
    file: `${KIT}/CreatePanel.tsx`,
    writes: "`Category of the new ${words.one}`",
  },
  "Risk of the new tool": {
    file: `${KIT}/CreatePanel.tsx`,
    writes: "`Risk of the new ${words.one}`",
  },
  "Create tool": { file: `${KIT}/CreatePanel.tsx`, writes: "Create {words.one}" },
  "Describe a new tool FRIDAY should write…": {
    file: `${KIT}/CreatePanel.tsx`,
    writes: "`Describe a new ${words.one} FRIDAY should write…`",
  },
  "Search tools": { file: `${KIT}/CapabilityPage.tsx`, writes: "`Search ${words.many}`" },
  "Tool permissions": { file: "src/routes/tools.tsx", writes: 'listTitle: "Tool permissions"' },
  "https://github.com/owner/tools-repo": {
    file: "src/routes/tools.tsx",
    writes: 'gitExample: "https://github.com/owner/tools-repo"',
  },
};

describe("UI control parity", () => {
  const now = collectLabels(ROOT);
  const written = (label: string) => {
    const from = FROM_WORDS[label];
    return Boolean(from && readFileSync(`${ROOT}/${from.file}`, "utf8").includes(from.writes));
  };

  it("keeps every baseline control label (or its reviewed rename)", () => {
    const missing = baseline.labels.filter((label) => {
      if (now[label] || written(label)) return false;
      const renamed = RENAMES[label];
      return !(renamed && now[renamed]);
    });
    expect(missing).toEqual([]);
  });

  it("has a real baseline", () => {
    expect(baseline.labels.length).toBeGreaterThan(1000);
    for (const label of [
      "Stop everything",
      "Chat does not use the microphone. Auto mode listens.",
      "Pause listening",
      "Reset microphone",
    ]) {
      expect(baseline.labels).toContain(label);
    }
  });

  it("gives every icon-only button an aria-label or title", () => {
    const offenders: string[] = [];
    for (const file of controlFiles(ROOT)) {
      for (const el of iconOnlyWithoutName(readFileSync(file, "utf8"))) {
        offenders.push(`${relative(ROOT, file)}:${el.line}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("has no button with an empty or missing handler", () => {
    const offenders: string[] = [];
    for (const file of controlFiles(ROOT)) {
      for (const el of deadControls(readFileSync(file, "utf8"))) {
        offenders.push(`${relative(ROOT, file)}:${el.line}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("flags a dead control and keeps a live one", () => {
    const src = `
      <button className="x">Nothing</button>
      <Button onClick={() => {}}>Empty</Button>
      <Button onClick={go}>Live</Button>
      <button type="submit">Send</button>
      <DropdownMenuTrigger asChild><Button>Menu</Button></DropdownMenuTrigger>`;
    expect(deadControls(src).map((el) => el.line)).toEqual([2, 3]);
  });

  it("reads labels the way the guard expects", () => {
    const src = `
      <Button title="Copy transcript"><Copy /></Button>
      <button aria-label="Close">{x}</button>
      <ToggleRow label="Neon glow" />
      <Button onClick={go}><Send className="size-3" /> Send</Button>
      const tools = [{ id: "a", label: "Voice flow" }];
      <button onClick={() => a > b}><X /></button>`;
    const labels = controlLabels(src);
    for (const label of ["Copy transcript", "Close", "Neon glow", "Send", "Voice flow"]) {
      expect(labels).toContain(label);
    }
    expect(iconOnlyWithoutName(src)).toHaveLength(1);
  });

  it("keeps the memory controls the owner asked for next to the old ones (additions only)", () => {
    const labels = controlLabels(
      readFileSync(`${ROOT}/src/components/friday/MemoryControls.tsx`, "utf8"),
    );
    for (const label of [
      "Off the record",
      "Pause remembering chats",
      "Keep the Markdown mirror",
      "Rebuild mirror",
      "Export Markdown",
      "Confirm reset",
    ]) {
      expect(labels, label).toContain(label);
    }
  });
});
