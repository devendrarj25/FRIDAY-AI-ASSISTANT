/**
 * The sections of Settings, the tabs inside the long ones, and their address:
 * `/settings?section=voice&tab=hearing&find=wake-word`. `find` names one setting, which the page scrolls to and marks.
 */
import { sectionLink, withOwn, type SectionDef } from "./section-link";

export const SETTINGS_GROUPS = [
  { key: "you", label: "You" },
  { key: "friday", label: "FRIDAY" },
  { key: "safety", label: "Safety" },
  { key: "system", label: "System" },
] as const;
export type SettingsGroup = (typeof SETTINGS_GROUPS)[number]["key"];

export const SETTINGS_SECTIONS = [
  { key: "general", label: "General", group: "you" },
  { key: "appearance", label: "Appearance", group: "you" },
  { key: "text", label: "Fonts & Text", group: "you" },
  { key: "notifications", label: "Notifications", group: "you" },
  { key: "ai", label: "AI Settings", group: "friday" },
  { key: "brain", label: "Brain & learning", group: "friday" },
  { key: "voice", label: "Voice", group: "friday" },
  { key: "companion", label: "Companion", group: "friday" },
  { key: "memory", label: "Memory", group: "friday" },
  { key: "autonomy", label: "Autonomy", group: "safety" },
  { key: "permissions", label: "Permissions", group: "safety" },
  { key: "security", label: "Security", group: "safety" },
  { key: "performance", label: "Performance", group: "system" },
  { key: "updates", label: "Updates", group: "system" },
  { key: "backup", label: "Backup & Restore", group: "system" },
  { key: "advanced", label: "Advanced", group: "system" },
] as const satisfies readonly (SectionDef & { group: SettingsGroup })[];
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]["key"];

/** The sections that are too long for one page, each in tabs with one job per tab. The first tab is shown first. */
export const SETTINGS_TABS = {
  ai: [
    { key: "you", label: "You" },
    { key: "personality", label: "Personality" },
    { key: "answers", label: "Answers" },
    { key: "routing", label: "Routing" },
  ],
  voice: [
    { key: "overview", label: "Overview" },
    { key: "hearing", label: "Hearing" },
    { key: "speaking", label: "Speaking" },
    { key: "library", label: "Voices & words" },
    { key: "microphone", label: "Microphone" },
    { key: "cleanup", label: "Clean-up" },
    { key: "turns", label: "Turn taking" },
    { key: "engines", label: "Engines" },
    { key: "cloud", label: "Cloud voice" },
    { key: "privacy", label: "Privacy" },
  ],
  permissions: [
    { key: "tools", label: "Tools & approvals" },
    { key: "watching", label: "Watching & control" },
    { key: "windows", label: "Windows" },
  ],
  updates: [
    { key: "overview", label: "Overview" },
    { key: "check", label: "Check" },
    { key: "install", label: "Download and install" },
    { key: "root", label: "Update the folder" },
    { key: "repository", label: "Repository and token" },
    { key: "history", label: "History and safety" },
  ],
} as const satisfies Partial<Record<SettingsSection, readonly SectionDef[]>>;

export type TabbedSection = keyof typeof SETTINGS_TABS;
export type SettingsTab<S extends TabbedSection> = (typeof SETTINGS_TABS)[S][number]["key"];
export type AiTab = SettingsTab<"ai">;
export type VoiceTab = SettingsTab<"voice">;
export type PermissionsTab = SettingsTab<"permissions">;

export const tabsOf = (section: string): readonly SectionDef[] =>
  section in SETTINGS_TABS ? SETTINGS_TABS[section as TabbedSection] : [];

const base = withOwn(sectionLink({ path: "/settings", sections: SETTINGS_SECTIONS }), [
  "tab",
  "find",
]);

export type SettingsPlace = {
  section?: SettingsSection | undefined;
  tab?: string | undefined;
  /** The id of one setting (`settingId`). */
  find?: string | undefined;
};

export const SETTINGS_ADDRESS = {
  ...base,
  /** A tab the section does not have is dropped, so a wrong address opens the section's first tab. */
  parse(raw: Record<string, unknown>): SettingsPlace {
    const { section, tab, find } = base.parse(raw);
    return {
      section,
      tab: section && tabsOf(section).some((t) => t.key === tab) ? tab : undefined,
      find: section ? find : undefined,
    };
  },
  link(to: SettingsPlace): { to: "/settings"; search: SettingsPlace } {
    return { to: "/settings", search: SETTINGS_ADDRESS.parse(to) };
  },
};

/** The name of a setting as an address carries it: "Quiet hours start (HH:MM)" is `quiet-hours-start-hh-mm`. */
export const settingId = (label: string): string =>
  label
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
