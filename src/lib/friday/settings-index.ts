/**
 * What is in Settings, section by section, in words: the palette (Ctrl+K) finds a setting by them, wherever it sits.
 * The section keys are the ones `/settings?section=` opens (core/__tests__/palette.test.ts holds the two together).
 */
export type SettingsEntry = {
  section: string;
  label: string;
  /** Settings inside, with the names they carry on the page. */
  holds: readonly string[];
  /** Other words for it, in Hinglish and Hindi too. */
  also?: readonly string[];
};

export const SETTINGS_INDEX: readonly SettingsEntry[] = [
  {
    section: "general",
    label: "General",
    holds: [
      "Start Friday on system startup",
      "Minimize to system tray",
      "Language",
      "Time Format",
      "Date Format",
      "Default landing page",
      "Update channel",
      "GitHub token",
    ],
    also: ["autostart", "bhasha", "भाषा"],
  },
  {
    section: "appearance",
    label: "Appearance",
    holds: [
      "Theme",
      "Color mode",
      "Interface style",
      "Interface density",
      "Glass depth",
      "Reduce motion",
      "Animations",
      "Sidebar default",
    ],
    also: ["daylight", "dark", "light", "colour", "rang", "रंग"],
  },
  {
    section: "text",
    label: "Fonts & Text",
    holds: [
      "Text size",
      "Small text size",
      "Body / chat font",
      "Line spacing",
      "High contrast text",
      "Chat bubble style",
    ],
    also: ["bada text", "akshar", "अक्षर"],
  },
  {
    section: "ai",
    label: "AI Settings",
    holds: [
      "Address me as",
      "Reply language",
      "Answer format",
      "Humour",
      "Languages you speak",
      "Show her reasoning steps in replies",
    ],
    also: ["personality", "tone", "how she talks", "custom instructions"],
  },
  {
    section: "autonomy",
    label: "Autonomy",
    holds: [
      "Approval level",
      "Idle cycle",
      "Require the sandbox for generated code",
      "Background self-improvement worker",
      "Max concurrent tasks",
    ],
    also: ["ask every time", "balanced", "full autonomy", "permission dial"],
  },
  {
    section: "voice",
    label: "Voice",
    holds: [
      "Voice & Wake Word",
      "Voice Library",
      "Listening and timing",
      "FRIDAY voice",
      "Engines (manual)",
    ],
    also: ["microphone", "speaker", "volume", "awaz", "bolna", "sunna", "आवाज़", "माइक"],
  },
  {
    section: "companion",
    label: "Companion",
    holds: [
      "Desktop Companion",
      "Enable the 2D companion",
      "Follow active window",
      "Mini chat on the overlay",
    ],
    also: ["character", "avatar"],
  },
  {
    section: "memory",
    label: "Memory settings",
    holds: [
      "Remember conversations automatically",
      "Long term memory",
      "Memory Tiers",
      "Snapshot & Transfer",
    ],
    also: ["forget", "yaad", "याद"],
  },
  {
    section: "permissions",
    label: "Permissions",
    holds: [
      "Tool Permissions",
      "Approval Behaviour",
      "Auto-approve safe (read-only) tools",
      "Always ask before shell execution",
    ],
    also: ["allow", "deny", "ijazat", "अनुमति"],
  },
  {
    section: "security",
    label: "Security",
    holds: [
      "Friday Security",
      "Session timeout (minutes)",
      "Mask API keys and tokens in the UI",
      "Block outbound requests to unapproved hosts",
      "Data directory",
    ],
    also: ["lock", "privacy", "folder access"],
  },
  {
    section: "performance",
    label: "Performance",
    holds: [
      "Graphics acceleration",
      "Compute",
      "Storage",
      "Live System",
      "Idle timeout before models unload",
      "Owner control",
    ],
    also: ["gpu", "battery", "slow"],
  },
  {
    section: "notifications",
    label: "Notifications",
    holds: [
      "Quiet hours",
      "Sound on alerts",
      "Speak critical alerts out loud",
      "Alert when a task finishes",
      "Notification test",
    ],
    also: ["bell", "alerts", "suchna"],
  },
  {
    section: "updates",
    label: "Updates",
    holds: ["Repair and remove"],
    also: ["upgrade", "new version", "rollback", "uninstall"],
  },
  {
    section: "backup",
    label: "Backup & Restore",
    holds: [],
    also: ["export", "import settings", "copy of my data"],
  },
  {
    section: "advanced",
    label: "Advanced",
    holds: ["Keep the main window always on top"],
    also: ["diagnostics", "developer", "reset"],
  },
];
