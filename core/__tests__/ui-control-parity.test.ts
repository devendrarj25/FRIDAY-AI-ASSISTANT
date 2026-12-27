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
  // Setup & Doctor, Logs (2026-12): two pairs of buttons that did the same thing are one button each, the filters have
  // the shared search field, and the stream is the Live section.
  "Scan Now": "Quick Doctor",
  "Safe Auto Fix": "Fix All Safe Issues",
  "Install Manager →": "Open Install Manager",
  Stream: "Live log",
  // Settings: each switch has one home and the other places link to it (owner's request, 2026-12). The update switches
  // of General are the ones of Updates, the phone switches are on Devices, the snapshot and export buttons in Backup.
  "Allow phone companion on this WiFi network": "FRIDAY on your phone",
  "Auto-update": "Let FRIDAY apply updates herself",
  "Check for updates on startup": "Check this repository automatically",
  "Check for updates now": "Check for updates",
  "Desktop notifications": "Desktop notifications (Windows toasts)",
  "Sound effects": "Sound on alerts",
  "Export JSON": "Export memory",
  // Never words on the page: the raw keys of Windows Security are named rows now.
  boolean: "Windows Security",
  "Export settings JSON": "Export preferences",
  "Memory Tiers": "Memory tiers",
  "Restore snapshot": "Restore memory snapshot",
  "Snapshot & Transfer": "Backup & Restore",
  "Snapshot now": "Back up memory now",
  // Install Manager: the summary panel is the row of tiles every page has.
  "Environment Summary": "Install Manager at a glance",
  // Hardware says each fact once: the second list of the same numbers went into Machine and This PC.
  "Detailed Information": "Machine",
  Platform: "Architecture",
  "OS uptime": "Uptime",
  "Storage free": "Storage",
  Interfaces: "Network Interfaces",
  Graphics: "Graphics cards",
  Workers: "Worker threads",
  // Brain and Memory became pages with one job per tab (2026-12): one rule book, one list of memories out of the two
  // stores, and what another page owns is a link to it. Sentence case, and no arrow in a link.
  "Active — pause": "Pause",
  "Paused — activate": "Activate",
  "Add a standing rule for FRIDAY…": "New rule",
  "Identity & rule book": "Rule book",
  "Remove rule": "Remove this rule",
  "Agent system": "Brain roles",
  "Agents on this run": "Roles on this request",
  "Auto-sync memory to the durable index": "Auto-sync",
  "Avg run": "Brain core",
  "Brain knowledge": "What FRIDAY has learned",
  Entries: "Learned",
  Consent: "Awaiting your consent",
  Unfinished: "Unfinished work",
  "Memory overview": "Memory tiers",
  "Vector index": "Index",
  Synced: "Index",
  "Memory records": "Memories",
  "Six-tier store": "Kept in",
  "Edit in Teach": "Edit",
  "Edit memory": "Update memory",
  "Forget shown": "Select all shown",
  "Promote to a longer-lived tier": "Promote",
  Rebuild: "Rebuild index",
  forget: "Forget",
  pin: "Pin",
  unpin: "Unpin",
  "FRIDAY workspace": "Open Folders",
  Workspace: "Open Folders",
  "Open Agents →": "Open Agents",
  "Open Folders →": "Open Folders",
  "Open Self-Management →": "Open Self-Management",
  "Open Updates settings →": "Open Updates settings",
  // The skills of the forge panel (their switch, "native", run, roll back, remove) are on the Skills page.
  Enabled: "Open Skills",
  native: "Open Skills",
  // The second chat box of Brain is the shared Ask FRIDAY panel; the chat itself is cleared where it lives.
  "Clear session": "New chat",
  enabled: "Task scheduler",
  // The import run chips were a bare "· v ·" text artefact of the
  // "{name} · v{version} · {status}" label; they are now FilterTabs whose
  // label is built from the same three fields, above the Pipeline panel.
  "· v ·": "Pipeline",
  // Cloud: the cards of the connected keys and the list of every provider are one list now (owner's request, 2026-12).
  "Cloud keys": "All cloud providers",
  // The Models import panel became a real picker with drop, retry and a test
  // answer; it is the same control under a plainer name, with a neutral example path.
  "Import a local model": "Add your own model",
  "C:\\FRIDAY\\models\\my-model.gguf": "C:\\Models\\my-model.gguf",
  // The first-run folder example follows the default root name (owner's message, 2026-12-13).
  "D:\\FRIDAY": "Example: D:\\FRIDAY-AI-ASSISTANT",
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
  // The raw number is a three-step pick beside "Only answer my voice" (Relaxed, Normal, Strict).
  "Speaker match threshold": "Speaker match bar",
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
  // Agents and Modules moved to the shared capability page (owner's request, upgrade/capabilities-and-app-layout). A
  // run has a state of its own now, so "Active" and "Active Agents" are the working runs of the Work section, the share
  // of runs that went well stands under Runs today, the folder is picked in Add & create, and an agent is tested by
  // giving it a request.
  Active: "Working",
  "Active Agents": "Runs of your agents",
  "Add Agent": "Folder",
  Disabled: "Off",
  Efficiency: "Runs today",
  "Load from folder": "Folder",
  "Test input (text or JSON) for the selected agent…": "What it should do",
  // Plugins and Skills (same request). A plugin that is up says so in its Details, the git address is named by its field,
  // and a skill is tested by saying the request.
  Loaded: "On",
  "https://github.com/owner/repo.git": "Git repository URL",
  "Test input (text or JSON) for the selected skill…":
    "In English, Hinglish or Hindi, with the values in it",
  // Workflows and n8n (same request). The editor and the visual builder are one Builder that shows a step's own form, so
  // a typed step ref and the two catalogue filters are one searchable picker, and "Remove last step" is a step's own
  // Remove. The consent switch did nothing and is gone. The n8n key is typed in Connectors only; its switches are the
  // ones that are stored and honoured, and whether a run asks is the autonomy dial.
  "Edit flow": "Edit",
  "Visual Builder": "Diagram",
  "Visual Builder — FRIDAY Console": "Builder",
  "Open installed workflow": "Installed workflow",
  "Workflow name": "Name",
  "Schedule (on demand)": "Add a time or an event",
  "How it works": "About it",
  "Step label": "Name",
  "Step ref": "Search by name or by what it does…",
  "Filter step catalog by name or id…": "Search by name or by what it does…",
  "Filter installed skills, agents, tools, connectors…": "Search by name or by what it does…",
  "Remove last step": "Remove",
  Longest: "Length",
  "I consent": "Preview",
  "Stop watching": "Stop",
  save: "Save",
  "Automation settings": "Settings",
  "Setup checklist": "How to set it up",
  connecting: "Connect",
  inactive: "Off",
  Inactive: "Off",
  "Import workflows": "Your own files",
  Imported: "Imported sources",
  "Upload workflow JSON": "Files",
  "Upload folder": "Folder",
  "owner/repo · https://github.com/owner/repo": "owner/repo on GitHub",
  "Remove workflow": "Forget these names",
  "http://localhost:5678/webhook/friday": "Data for this run (JSON)",
  "n8n_api_…": "Set it up in Connectors",
  "Exposed to agents": "FRIDAY may use it",
  // The Tasks page: sentence case for the filter chips, "Pump" said nothing to the owner, one Approve for every question,
  // plain words for the queue, and the background jobs with their switches on the Automations page.
  Pump: "Run next",
  "Approve step": "Approve",
  "Filter the live graph and ledger": "Search the queue",
  "Queue a multi-step job on the live graph":
    "Queue a multi-step job for FRIDAY: check the backup, then list the large files",
  "Task status · interrupt · resume task · pause all":
    "Task status · kal ke kaam dikhao · pause all",
  "Background jobs": "FRIDAY's own upkeep",
  all: "All",
  Enable: "Turn on",
  Disable: "Turn off",
  // Connectors & MCP and the Browser were arranged into tabs, one toolbar and a More menu (owner's request, 2026-12). The
  // tile "Available" is the count of the Services tab, Go is Enter in the address field, and the star names what it does.
  "All connectors": "All services",
  Available: "All services",
  Connectors: "Connectors & MCP",
  "Connectors — FRIDAY Console": "Connectors & MCP — FRIDAY Console",
  "Search name, category, or summary…": "Search services",
  Bookmark: "Bookmark this page",
  Go: "Search or enter address",
  // Sandbox, Friday Hub and Import & Build got tabs, one repository choice in the header and a question in the app's own
  // dialog instead of a confirm box per form (owner's request, 2026-12). The tab and tile names come from their address
  // files; a repository and a change set are named by a row, and what a package may set is on its own Settings tab.
  "Development & repo control": "Source checkout",
  "Change sets from Import & Build": "Change sets",
  "Selected repo · Actions &amp; releases": "Actions",
  "FRIDAY · this repo": "Ask FRIDAY",
  "FRIDAY · this import": "Ask FRIDAY",
  "FRIDAY (this app)": "Repository to work on",
  "FRIDAY's own repo": "Repository to work on",
  "linked repo": "Repository to work on",
  self: "Repository to work on",
  source: "Source checkout",
  public: "private",
  "visibility: test": "Test connection",
  Load: "Edit a file of the checkout",
  "relative/path.txt": "Filter files",
  "Save file": "Save",
  Workbench: "Parts & files",
  Editor: "Files",
  "Save setting": "Settings",
  setting: "Settings",
  value: "Settings",
  "Package zip → push": "Package zip and push",
  "Package folder → push": "Package folder and push",
  "Proposed changes → FRIDAY source": "Proposed changes",
  "Build EXE": "Build EXE of this version",
  "ZIP this version": "ZIP archive",
  // Library, Folders and Projects became one list with a details sheet (owner's request, 2026-12): the side column and the
  // scan box are gone, what they said stands in the tiles, the list and How it works.
  "· archived": "archived",
  "} {item.handsOffAuto || item.preferences.handsOffAuto ?": "hands-off",
  "Ask about these files": "What is in my Library right now?",
  "Disk path": "Disk path or web address",
  URL: "Disk path or web address",
  Items: "All files",
  "Primary folder": "Folders",
  "Primary Folder — FRIDAY": "Folders — FRIDAY",
  "Scan status": "How detection works",
  "Scoped knowledge": "Fact for this project",
};

/**
 * Labels of the Tools page that the shared page kit writes from the page's own words (`wordsOf("tool", …)` in
 * src/routes/tools.tsx), so every kind of page has the same control under its own name. What is on screen is unchanged
 * (core/__tests__/tools-page.test.ts presses them by these words); here each one names the source that writes it.
 */
const KIT = "src/components/friday/capability";
const LANGS = "src/components/friday/settings/voice/recognition-langs.ts";
const DOCTOR = "src/components/friday/doctor";
const FROM_WORDS: Record<string, { file: string; writes: string }> = {
  // The word inside the Resume button of a background job: a job that was interrupted is one that can go on.
  interrupted: {
    file: "src/components/friday/tasks/GraphRow.tsx",
    writes: 'graph.state === "paused" || graph.state === "interrupted"',
  },
  owner: {
    file: "src/components/friday/imports/ImportHistory.tsx",
    writes: 'line.actor === "owner" ? "You" : "FRIDAY"',
  },
  "Self-upgrade": { file: "src/lib/friday/import-sections.ts", writes: 'label: "Self-upgrade"' },
  "Build & package": {
    file: "src/lib/friday/import-sections.ts",
    writes: 'label: "Build & package"',
  },
  "Approve &amp; install": {
    file: "src/components/friday/hub/ResourceDetails.tsx",
    writes: '"Approve & install"',
  },
  "Verify packs": {
    file: "src/components/friday/imports/SourcesSection.tsx",
    writes: "/> Verify packs",
  },
  "Remove import": {
    file: "src/components/friday/imports/SourcesSection.tsx",
    writes: "/> Remove import",
  },
  "Filter live checks by name, group, cause": {
    file: `${DOCTOR}/ChecksSection.tsx`,
    writes: 'placeholder: "Search by name, area or cause…"',
  },
  "Fix Selected ()": {
    file: `${DOCTOR}/ChecksSection.tsx`,
    writes: "`Fix Selected (${picked.length})`",
  },
  "Verify all packs": { file: `${DOCTOR}/DoctorPage.tsx`, writes: "Verify all packs" },
  "Filter the live buffer": {
    file: "src/components/friday/log-view/LiveSection.tsx",
    writes: 'placeholder: "Search the live log…"',
  },
  // A log file's size: it was the bare number of bytes with a "b".
  "· b": {
    file: "src/components/friday/log-view/FilesSection.tsx",
    writes: "{formatBytes(file.size)} ·",
  },
  "AI Settings": { file: "src/lib/friday/settings-sections.ts", writes: 'label: "AI Settings"' },
  Companion: { file: "src/lib/friday/settings-sections.ts", writes: 'label: "Companion"' },
  General: { file: "src/lib/friday/settings-sections.ts", writes: 'label: "General"' },
  Security: { file: "src/lib/friday/settings-sections.ts", writes: 'label: "Security"' },
  "English (India)": { file: LANGS, writes: 'label: "English (India)"' },
  "English (US)": { file: LANGS, writes: 'label: "English (US)"' },
  "Hindi (India)": { file: LANGS, writes: 'label: "Hindi (India)"' },
  "Create missing": {
    file: "src/components/friday/folders/FoldersPage.tsx",
    writes: "`Create ${missing.length} missing`",
  },
  "Search name, source, id": {
    file: "src/components/friday/library/FilesPanel.tsx",
    writes: 'placeholder: "Search name, source, id"',
  },
  newest: { file: "src/components/friday/library/library-view.ts", writes: 'label: "Newest"' },
  name: { file: "src/components/friday/library/library-view.ts", writes: 'label: "Name"' },
  size: { file: "src/components/friday/library/library-view.ts", writes: 'label: "Size"' },
  "Show archived": { file: "src/lib/friday/project-sections.ts", writes: 'label: "Archived"' },
  "Hiding archived off": {
    file: "src/lib/friday/project-sections.ts",
    writes: 'label: "Projects"',
  },
  "Select a project": {
    file: "src/components/friday/projects/ProjectsPage.tsx",
    writes: "aria-label={`Open ${row.name}`}",
  },
  Preferences: { file: "src/lib/friday/project-sections.ts", writes: 'preferences: "Preferences"' },
  Chat: { file: "src/lib/friday/project-sections.ts", writes: 'chat: "Chat"' },
  "All Plugins": { file: "src/routes/plugins.tsx", writes: 'listTitle: "All Plugins"' },
  "All Skills": { file: "src/routes/skills.tsx", writes: 'listTitle: "All Skills"' },
  "Describe a new plugin FRIDAY should write…": {
    file: `${KIT}/CreatePanel.tsx`,
    writes: "`Describe a new ${words.one} FRIDAY should write…`",
  },
  "Describe a new skill FRIDAY should write…": {
    file: `${KIT}/CreatePanel.tsx`,
    writes: "`Describe a new ${words.one} FRIDAY should write…`",
  },
  "All Agents": { file: "src/routes/agents.tsx", writes: 'listTitle: "All Agents"' },
  never: { file: "src/components/friday/tools/tool-model.ts", writes: 'if (!at) return "never"' },
  Idle: { file: "src/components/friday/agents/agent-list.ts", writes: "`Idle (${count" },
  "Describe a new agent FRIDAY should write…": {
    file: `${KIT}/CreatePanel.tsx`,
    writes: "`Describe a new ${words.one} FRIDAY should write…`",
  },
  "Describe a new module FRIDAY should write…": {
    file: `${KIT}/CreatePanel.tsx`,
    writes: "`Describe a new ${words.one} FRIDAY should write…`",
  },
  "Search name, category, schedule, or step…": {
    file: "src/components/friday/workflows/workflows-config.tsx",
    writes: 'searchPlaceholder: "Search workflows or steps…"',
  },
  forge: { file: `${KIT}/CreatePanel.tsx`, writes: "Create {words.one}" },
  Total: { file: `${KIT}/CapabilityPage.tsx`, writes: 'all: "All"' },
  "All Workflows": {
    file: "src/components/friday/workflows/workflows-config.tsx",
    writes: 'listTitle: "All Workflows"',
  },
  "Describe a new workflow FRIDAY should write…": {
    file: `${KIT}/CreatePanel.tsx`,
    writes: "`Describe a new ${words.one} FRIDAY should write…`",
  },
  "Expose workflows to FRIDAY agents as tools": {
    file: "src/lib/friday/n8n-settings.ts",
    writes: 'label: "Chat, agents and workflows may use n8n"',
  },
  "Allow agents to run workflows without approval": {
    file: "src/components/friday/n8n/SettingsPanel.tsx",
    writes: "Does a run ask me first?",
  },
  "Reconnect to n8n on startup": {
    file: "src/lib/friday/n8n-settings.ts",
    writes: 'label: "Check the connection when this page opens"',
  },
  "Log every run to Logs": {
    file: "src/lib/friday/n8n-settings.ts",
    writes: 'label: "Keep a list of the runs"',
  },
  "Retry failed runs once": {
    file: "src/lib/friday/n8n-settings.ts",
    writes: 'label: "Try a failed look again once"',
  },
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
  Knowledge: { file: "src/lib/friday/brain-sections.ts", writes: 'label: "Knowledge"' },
  Personality: { file: "src/lib/friday/brain-sections.ts", writes: 'label: "Personality"' },
  "Search files, chats, tasks, lessons and saved facts": {
    file: "src/components/friday/memory/MemoriesSection.tsx",
    writes: 'placeholder: "Search files, chats, tasks, lessons and saved facts"',
  },
  "Search and read the web…": {
    file: "src/components/friday/brain/WebResearchPanel.tsx",
    writes: '"Search and read the web…"',
  },
  all: { file: "src/components/friday/memory/MemoriesSection.tsx", writes: 'all: "All"' },
  "Search tools": { file: `${KIT}/CapabilityPage.tsx`, writes: "`Search ${words.many}`" },
  RAM: { file: "src/components/friday/hardware/gauges.ts", writes: 'label: "RAM"' },
  VRAM: { file: "src/components/friday/hardware/gauges.ts", writes: 'label: "VRAM"' },
  "Disk used": { file: "src/components/friday/hardware/gauges.ts", writes: 'label: "Disk"' },
  Processor: { file: "src/lib/friday/pc-status.ts", writes: 'label: "Processor"' },
  Cores: { file: "src/lib/friday/pc-status.ts", writes: 'label: "Cores"' },
  Battery: { file: "src/lib/friday/pc-status.ts", writes: 'label: "Battery"' },
  "Memory free": {
    file: "src/lib/friday/pc-status.ts",
    writes: 'label: "Memory (total · used · free)"',
  },
  "Problems only": {
    file: "src/components/friday/status/parts-model.ts",
    writes: 'key: "problems", label: "Needs attention"',
  },
  Degraded: {
    file: "src/components/friday/status/parts-model.ts",
    writes: 'degraded: "Degraded"',
  },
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
