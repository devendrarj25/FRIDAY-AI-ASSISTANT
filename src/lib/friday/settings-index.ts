/**
 * What is in Settings, tab by tab, in words: the search on the page and the palette (Ctrl+K) find a setting by the name
 * it carries there, or by what it means. A setting that moves takes its line along (core/__tests__/settings-page.test.ts
 * reads every tab and compares).
 */
import { paletteScore, type PaletteEntry } from "./palette-search";
import {
  SETTINGS_SECTIONS,
  settingId,
  tabsOf,
  type SettingsPlace,
  type SettingsSection,
} from "./settings-sections";

/** A setting: the name on the page, then other words for it. */
type Named = string | readonly [label: string, ...also: string[]];
type Shelf = { section: SettingsSection; tab?: string; holds: readonly Named[] };

/** Other words for a whole section, in Hinglish and Hindi too. */
const ALSO: Record<SettingsSection, readonly string[]> = {
  general: ["autostart", "bhasha", "भाषा"],
  appearance: ["daylight", "dark", "light", "colour", "rang", "रंग"],
  text: ["bada text", "akshar", "अक्षर"],
  notifications: ["bell", "alerts", "suchna", "सूचना"],
  ai: ["personality", "tone", "how she talks", "custom instructions"],
  brain: ["engine", "learning", "seekhna", "सीखना"],
  voice: ["microphone", "speaker", "volume", "awaz", "bolna", "sunna", "आवाज़", "माइक"],
  companion: ["character", "avatar"],
  memory: ["forget", "yaad", "याद"],
  autonomy: ["ask every time", "balanced", "full autonomy", "permission dial"],
  permissions: ["allow", "deny", "ijazat", "अनुमति"],
  security: ["lock", "privacy", "folder access"],
  performance: ["gpu", "battery", "slow"],
  updates: ["upgrade", "new version", "rollback", "uninstall"],
  backup: ["export", "import settings", "copy of my data"],
  advanced: ["diagnostics", "developer", "reset"],
};

const SHELVES: readonly Shelf[] = [
  {
    section: "general",
    holds: [
      ["Start Friday on system startup", "autostart", "sign-in"],
      "Launch minimized to the tray",
      "Minimize to system tray",
      "Run background services",
      "Confirm before closing while tasks run",
      ["Write extra diagnostic breadcrumbs locally", "telemetry", "logs"],
      ["Language", "bhasha"],
      ["Timezone", "samay", "clock"],
      "Date Format",
      "Time Format",
      ["Default landing page", "start page", "home"],
      "Auto-scan imported folders and index them",
      "Watch workspace files and rescan on change",
      "Rebuild EXE + ZIP after a successful self-update",
      "Default import target",
      "Build output",
      "Archive format",
      ["GitHub token", "hub key", "write token"],
    ],
  },
  {
    section: "appearance",
    holds: [
      ["Color mode", "theme", "dark", "daylight"],
      "Accent color",
      "Color combinations",
      "Interface style",
      "Glass depth",
      "Corner style",
      "Ambient light",
      "Ambient motion",
      "Blur effect",
      "Neon glow on panels and text",
      "Scanlines overlay",
      "Live circuit graphic on the main window",
      "Graphic intensity",
      ["Panel opacity", "transparent"],
      "Animations",
      "Reduce motion",
      ["Interface density", "compact"],
      ["Sidebar default", "side bar"],
      "Button labels",
      "Reset appearance",
    ],
  },
  {
    section: "text",
    holds: [
      "UI / heading font",
      "Body / chat font",
      "Code font",
      ["Text size", "bada text", "big letters"],
      "Chat text size",
      "Small text size",
      "Line spacing",
      "Letter spacing",
      ["Text weight", "bold"],
      "Heading weight",
      "Fine text size",
      "High contrast text",
      "Show timestamps on chat messages",
      "Chat bubble style",
      "Reset text settings",
    ],
  },
  {
    section: "notifications",
    holds: [
      "Record notifications from FRIDAY's subsystems",
      ["Desktop notifications (Windows toasts)", "alerts", "pop up"],
      ["Sound on alerts", "sound effects", "beep"],
      "Speak critical alerts out loud",
      ["Do not disturb (mute toasts, sounds and spoken alerts)", "dnd", "chup"],
      ["Quiet hours", "night", "raat"],
      "Quiet hours start (HH:MM)",
      "Quiet hours end (HH:MM)",
      "Alert when a task finishes",
      "Alert when a task fails or needs approval",
      "Alert on updates, downloads and installs",
      "Alert on health / doctor warnings",
      "Send test alert",
      "Allow desktop toasts",
      "Recent Alerts",
    ],
  },
  {
    section: "ai",
    tab: "you",
    holds: [
      ["Preferred name (optional)", "my name", "mera naam"],
      ["Address me as", "sir", "boss"],
      "Work / role",
      ["Location", "city", "sheher"],
      "Languages you speak",
      "About you",
      "Standing notes",
      "Use my name when addressing me",
      "Project identity (fixed)",
    ],
  },
  {
    section: "ai",
    tab: "personality",
    holds: [
      "Personality",
      "Reset personality notes",
      "Tone",
      ["Humour", "jokes", "mazaak"],
      "Emoji",
      ["Reply language", "hinglish", "hindi", "jawab ki bhasha"],
    ],
  },
  {
    section: "ai",
    tab: "answers",
    holds: [
      ["Answer style", "short", "long", "chhota jawab"],
      "Answer format",
      "When uncertain",
      "Show her reasoning steps in replies",
      "Custom instructions",
      "Use FRIDAY's knowledge base for context",
      "Use project memory (workspace context)",
      "Confirm before consequential actions",
    ],
  },
  {
    section: "ai",
    tab: "routing",
    holds: [
      ["Routing mode", "local first", "cloud"],
      ["Quality target", "fast", "private"],
      "Answer with multiple models and reconcile",
      "Multi strategy",
      ["Free API connections", "paid", "cost"],
    ],
  },
  {
    section: "brain",
    holds: [
      "FRIDAY Core (local brain engine)",
      "Chat engine",
      ["Main model runner", "llama.cpp", "ollama", "runner"],
      "Learn from finished tasks",
      "Propose self-improvements in the background",
      "Learn from my verified tasks (on-device adapter)",
      "Base model to learn on",
      "Training backend",
      "Providers that may teach her",
      "Use the tuned memory finder",
      ["Learn the words I correct", "spelling", "glossary"],
    ],
  },
  {
    section: "voice",
    tab: "overview",
    holds: [
      ["Voice health", "voice not working", "fix voice"],
      ["Speak FRIDAY's replies out loud in auto mode", "speak replies in Auto mode", "silent"],
      "Hands-free (talk without the wake word)",
      ["Mute voice and microphone", "chup"],
      "Pause listening",
      ["Test", "voice test", "how fast", "latency", "slow voice"],
      "Test voice",
      "Reset voice defaults",
      "When FRIDAY answers",
      ["How Auto mode listens", "push to talk"],
      "How often she asks yes or no",
      [
        "Voice runs on",
        "voice mode",
        "listening mode",
        "speaking mode",
        "brain for voice mode",
        "local",
        "cloud",
        "hybrid",
        "custom",
      ],
      ["Local voice", "awaz", "FRIDAY voice", "her voice"],
      ["Make a voice", "new voice", "nayi awaz"],
      ["Upload a voice", "clone", "my recording"],
      ["How she sounds (mood)", "delivery", "playful", "cheerful", "gentle", "calm"],
      ["Speaking rate", "speed", "fast", "dheere"],
      "Pitch",
      ["Volume", "loud", "awaz badhao"],
      ["Spoken answers", "short answers", "long answers", "reply length"],
      ["Reset to the best voice", "default voice"],
    ],
  },
  {
    section: "voice",
    tab: "hearing",
    holds: [
      ["Wake word", "hey friday", "bulana"],
      "Wake sensitivity",
      "Try the wake word (what the ear might write)",
      "Listen for the wake word live (needs a wake model)",
      ["Recognition language", "hindi", "hinglish"],
      ["Hinglish script", "devanagari", "roman"],
      ["Caption letters", "subtitles", "roman", "devanagari", "hinglish"],
      "Open voice language packs",
      "Check the language on every phrase (experimental)",
      "Tidy the words shown for what I say",
      "Write spoken numbers, times and money as digits",
      "Show words while I speak (experimental)",
      "FRIDAY's own streaming ear (experimental)",
      ["Which speech model hears you best", "whisper", "accuracy"],
    ],
  },
  {
    section: "voice",
    tab: "speaking",
    holds: [
      ["Talkativeness", "chatty", "quiet"],
      "Warmth",
      "Address name",
      "Reply in natural Hindi–English mix (Hinglish)",
      ["Quiet voice", "whisper", "softly"],
      "Expressive speech",
      "Speech Prep for Hindi and Hinglish",
      "Use FRIDAY Voice Lite for Hindi (optional download)",
      "Reply language",
      "Loudness trim",
    ],
  },
  {
    section: "voice",
    tab: "library",
    holds: [
      "Voices that come with FRIDAY",
      "Voice Library",
      "Installed system voices",
      ["Import voice file", "own voice"],
      "Voice of each engine",
      "Voice",
      ["How words are said", "pronunciation", "uchcharan"],
    ],
  },
  {
    section: "voice",
    tab: "microphone",
    holds: [
      ["Microphone", "mic", "input", "माइक"],
      ["Speaker", "headset", "output"],
      "Refresh devices",
      ["Noise suppression on the microphone", "noise", "shor"],
      "Cancel her own voice from the microphone (experimental)",
      "Echo handling",
      "Noise suppression",
      "Measured tuning",
      ["Windows microphone privacy", "permission"],
      "Sound input settings",
    ],
  },
  {
    section: "voice",
    tab: "cleanup",
    holds: [
      "Cut rumble and hum below 85 Hz",
      "Warn when the microphone is clipping",
      "Use the PC's own playback as the echo reference",
      "Duck, then stop, when you talk over FRIDAY",
      "Volume levelling",
      "Noise clean-up copy",
      "Speech detector",
      "Room score",
      "Other voices",
      "Speech starts at",
      "Speech ends below",
      "Shortest sound that counts",
      "Sound kept before speech",
      "Reset listening settings",
    ],
  },
  {
    section: "voice",
    tab: "turns",
    holds: [
      "Follow-up window after she answers",
      ["How long she waits after you stop", "pause", "turn taking"],
      "Spoken yes lasts",
      "Push-to-talk tail",
      "End Auto mode when nothing happens",
      ["Lower other audio while FRIDAY speaks", "music", "duck"],
      "Fix a restarted phrase",
      "Quick lane for short commands",
      "Correct heard words from my lexicon",
      "Let her use what she overheard in a cloud prompt",
      ["Attention window after wake", "voice attention window"],
      ["Ignore nods while she talks", "interrupt", "barge in"],
      "Start thinking before I finish speaking (experimental)",
      "Say a short acknowledgement while I work",
      "Remember only what I heard when I cut her off",
      "Fast first clause (experimental)",
      "Warm up the voice when Auto mode starts",
      "Play the local voice as raw samples (experimental)",
      ["Pause listening during calls", "teams", "zoom", "meeting"],
      "How much she says about a task",
      "Progress lines per minute",
      "Say a short line when a task is done",
      "After a restart",
      "Answer a quick question while a task runs",
    ],
  },
  {
    section: "voice",
    tab: "engines",
    holds: [
      ["Engines (manual)", "ear engine", "pin", "voice engine", "speech model size"],
      "Set all engines to Auto",
      "Use the large Hinglish ear",
      "Realtime voice (experimental)",
      "Cloud realtime voice (paid, experimental)",
    ],
  },
  {
    section: "voice",
    tab: "cloud",
    holds: [
      "Enable local AI",
      "Enable cloud AI",
      "Allowed providers",
      "Requests per day",
      "Requests per month",
      "Audio minutes per month",
      ["Paid usage allowed", "money", "cost"],
      ["Cloud speech keys and a sample", "api key"],
      "Azure region",
      "Azure voice",
      "Sarvam voice",
      "Speak replies with",
      ["Cloud voice (Gemini speech)", "laomedeia"],
      ["Live conversation", "gemini live"],
      ["Hindi voice", "online voice", "swara"],
      ["English voice", "online voice", "neerja"],
    ],
  },
  {
    section: "voice",
    tab: "privacy",
    holds: [
      ["Keep speech on this PC", "private", "offline voice"],
      "Heard lines kept on this PC",
      "Heard rows kept on this PC",
      ["Delete voice data", "voiceprint"],
      ["My voice", "enrol", "record my voice"],
      "Keep my spoken clips for diagnostics",
      "Recognise my voice",
      "Only answer my voice",
      "Wake on my own recordings of the wake word",
      ["Words and names FRIDAY should expect (comma separated)", "vocabulary"],
      "Speaker match bar",
      "When somebody else talks",
      "Learn my voice from our talks",
      "Try with somebody else",
      "Voice notes and meeting notes",
    ],
  },
  {
    section: "companion",
    holds: [
      "Enable the 2D companion",
      "Start with FRIDAY",
      "Always on top",
      "Click-through when idle",
      "Eye + head gaze tracking",
      "Speech bubble",
      "Mini chat on the overlay",
      "Reduce motion",
      "Hide over fullscreen apps",
      "Hide when FRIDAY is idle",
      "Greet on start",
      "Placement",
      "Quality",
      "Size",
      "Opacity",
      "Follow speed",
      "Reset position",
      "Companion Assets & Health",
    ],
  },
  {
    section: "memory",
    holds: [
      "Memory optimization (compact and de-duplicate)",
      "Auto clear expired working memory",
      "Long term memory",
      ["Remember conversations automatically", "yaad rakhna"],
      "Snapshot memory before every self-update",
      "Clear unpinned working memory when FRIDAY quits",
      "Check memory health",
      "Rebuild index",
      ["What FRIDAY noticed", "goals", "habits"],
    ],
  },
  {
    section: "autonomy",
    holds: [
      ["Approval level", "ask every time", "balanced", "full autonomy", "ijazat"],
      "Background self-improvement worker",
      "Max concurrent tasks",
      "Idle cycle",
      "Allow FRIDAY to research online while idle",
      "Research depth per cycle",
      "Allowed sources",
      "Model preference",
      "Run parallel specialist models and reconcile",
      "Max parallel models",
      "Learn from finished work",
      "Promote only verified outcomes to long-term knowledge",
      "Memory retention",
      "Memory recall budget",
      "Require the sandbox for generated code",
      "Limit security work to local / owned targets",
      "Update policy",
      "Back up before applying an update",
      "Roll back automatically when verification fails",
    ],
  },
  {
    section: "permissions",
    tab: "tools",
    holds: [
      ["Tool Permissions", "allow", "deny"],
      "Auto-approve safe (read-only) tools",
      "Auto-approve file writes inside the workspace",
      "Always ask before shell execution",
      "Always ask before network installs and downloads",
      "Always ask before controlling the PC (mouse, keyboard, windows)",
      "Write lessons to memory after failures",
    ],
  },
  {
    section: "permissions",
    tab: "watching",
    holds: [
      ["What FRIDAY is watching", "screen", "clipboard", "senses", "nazar"],
      "Stop all watching",
      ["Owner control", "microphone", "camera"],
      ["Panic", "stop now", "sab band karo"],
    ],
  },
  {
    section: "permissions",
    tab: "windows",
    holds: [["Windows Security", "firewall", "antivirus"]],
  },
  {
    section: "security",
    holds: [
      "Refuse new secrets when OS encryption is unavailable",
      ["Windows Hello / biometric unlock", "fingerprint", "face"],
      ["Lock FRIDAY after the session timeout", "auto lock"],
      ["Mask API keys and tokens in the UI", "hide keys"],
      ["Block outbound requests to unapproved hosts", "firewall"],
      "Keep an audit log of every tool call",
      "Session timeout (minutes)",
      ["Lock now", "taala"],
      "Run security check",
      "Open audit logs",
      ["Folder access", "read", "write"],
      "FRIDAY may read",
      "FRIDAY may write",
      "Never write here",
    ],
  },
  {
    section: "performance",
    holds: [
      ["Live System", "cpu", "ram"],
      ["Graphics acceleration", "gpu", "graphics card"],
      ["Compute", "cpu or gpu"],
      ["Lighten effects on battery or when memory is low", "slow pc", "low memory"],
      "Skip heavy self-improvement when FRIDAY is unfocused or fullscreen",
      "Pause heavy autonomy work on battery",
      "Keep local models loaded between requests",
      ["Unload idle models to free VRAM", "video memory"],
      "CPU budget for background work",
      "Idle timeout before models unload",
      "Telemetry sample interval",
      "Unload loaded models",
      ["Storage", "disk", "free space"],
    ],
  },
  {
    section: "updates",
    tab: "overview",
    holds: ["Update status", ["Roll back my data", "rollback"], "Folder record"],
  },
  {
    section: "updates",
    tab: "check",
    holds: [
      ["Check for updates", "new version", "naya version"],
      ["Update channel", "stable", "test builds"],
      ["Check this repository automatically", "check for updates on startup"],
      "Download new versions in the background",
      ["Let FRIDAY apply updates herself", "auto-update"],
      "Check for model/app updates on start",
      "Check interval (hours)",
    ],
  },
  { section: "updates", tab: "install", holds: [] },
  { section: "updates", tab: "root", holds: [] },
  {
    section: "updates",
    tab: "repository",
    holds: ["Repository URL", "Branch", ["Read-only access token", "update token"]],
  },
  {
    section: "updates",
    tab: "history",
    holds: ["Update history", "Saved copies", ["Repair and remove", "uninstall", "hatana"]],
  },
  {
    section: "backup",
    holds: [
      "Snapshot automatically before updates and risky changes",
      ["Back up memory now", "snapshot"],
      "Restore memory snapshot",
      "Export memory",
      "Import memory",
      ["Export preferences", "export settings JSON"],
      "Import preferences",
      ["Export everything", "full backup"],
      "Import combined backup",
    ],
  },
  {
    section: "advanced",
    holds: [
      "Workspace root",
      ["Keep the main window always on top", "pin window"],
      "Restart kernel",
      "Open data folder",
      ["Export diagnostics", "report"],
      "Open developer tools",
      ["Reset all settings", "factory", "defaults"],
      ["Quit FRIDAY", "exit", "band karo"],
    ],
  },
];

const labelOf = (named: Named): string => (typeof named === "string" ? named : named[0]);
const wordsOf = (named: Named): string[] => (typeof named === "string" ? [] : named.slice(1));
const sectionLabel = (key: SettingsSection): string =>
  SETTINGS_SECTIONS.find((section) => section.key === key)!.label;

export type SettingsEntry = {
  section: SettingsSection;
  label: string;
  /** Settings inside, with the names they carry on the page. */
  holds: readonly string[];
  /** Other words for it, in Hinglish and Hindi too. */
  also: readonly string[];
};

/** One row for each section, in the order of the page. */
export const SETTINGS_INDEX: readonly SettingsEntry[] = SETTINGS_SECTIONS.map(({ key, label }) => {
  const named = SHELVES.filter((shelf) => shelf.section === key).flatMap((shelf) => shelf.holds);
  return {
    section: key,
    label: key === "memory" ? "Memory settings" : label,
    holds: named.map(labelOf),
    also: [...ALSO[key], ...named.flatMap(wordsOf)],
  };
});

export type FoundSetting = {
  id: string;
  label: string;
  /** "Voice, Hearing": the section and the tab it is in. */
  where: string;
  words: readonly string[];
  place: SettingsPlace;
};

/** Every section, every tab and every setting with the address that opens it. */
export const SETTINGS_PLACES: readonly FoundSetting[] = [
  ...SETTINGS_SECTIONS.map(({ key, label }) => ({
    id: key,
    label,
    where: "Section",
    words: ALSO[key],
    place: { section: key },
  })),
  ...SHELVES.flatMap(({ section, tab, holds }) => {
    const tabLabel = tabsOf(section).find((t) => t.key === tab)?.label;
    const where = [sectionLabel(section), tabLabel].filter(Boolean).join(", ");
    const at = { section, ...(tab ? { tab } : {}) };
    return [
      ...(tabLabel
        ? [
            {
              id: `${section}/${tab}`,
              label: tabLabel,
              where: `${sectionLabel(section)} tab`,
              words: [],
              place: at,
            },
          ]
        : []),
      ...holds.map((named) => ({
        id: `${section}/${tab ?? ""}/${settingId(labelOf(named))}`,
        label: labelOf(named),
        where,
        words: wordsOf(named),
        place: { ...at, find: settingId(labelOf(named)) },
      })),
    ];
  }),
];

const ENTRIES = new Map<PaletteEntry, FoundSetting>(
  SETTINGS_PLACES.map((row) => [
    { id: row.id, group: "Settings", label: row.label, kind: row.where, words: row.words },
    row,
  ]),
);

/** The settings a search names, best first, in English, Hinglish or Hindi. Pure. */
export function findSettings(query: string, most = 12): FoundSetting[] {
  if (!query.trim()) return [];
  const typed = query.trim().toLowerCase();
  return [...ENTRIES]
    .map(([entry, row], at) => ({
      row,
      at,
      // Another name for it, typed in full, is as good as its own first words.
      score: row.words.some((word) => word.toLowerCase() === typed)
        ? Math.max(90, paletteScore(entry, query))
        : paletteScore(entry, query),
    }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score || a.at - b.at)
    .slice(0, most)
    .map((hit) => hit.row);
}
