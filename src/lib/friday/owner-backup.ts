/**
 * What the owner made in a section and "Export everything" (Settings > Backup) must carry beside settings and memory:
 * his rules, and any other section that keeps such things in a store of its own. A section is one line here. The store
 * stays the only owner: `save` gives what belongs in the file, `restore` reads it back by the store's own checks and
 * says how many arrived.
 */
import { restoreAutomations, savedAutomations } from "./automations-backup";
import { exportRules, importRules } from "./brain/rule-book";
import { packs } from "./capability-packs";
import { restoreChannels, savedChannels } from "./channels";
import { collections } from "./collections";
import { n8nSettings, restoreN8nSettings } from "./n8n-settings";
import { personalDesk } from "./personal-desk";
import { promptLibrary } from "./prompt-library";
import { restoreTerminalCommands, savedTerminalCommands } from "./terminal-commands";
import { backupSetups, restoreSetups } from "./work-setups";

export type OwnerBackupPart = {
  key: string;
  /** "rule", for "3 rules". */
  one: string;
  save: () => unknown;
  /** Never throws on a strange value: what cannot be read is left out. */
  restore: (value: unknown) => number;
};

export const OWNER_BACKUP_PARTS: readonly OwnerBackupPart[] = [
  {
    key: "rules",
    one: "rule",
    save: exportRules,
    restore: importRules,
  },
  {
    key: "channels",
    one: "paired phone",
    save: savedChannels,
    restore: restoreChannels,
  },
  {
    key: "collections",
    one: "collection",
    save: () => collections.exportNow(),
    restore: (value) => collections.importNow(value),
  },
  {
    key: "automations",
    one: "automation setting",
    save: savedAutomations,
    restore: restoreAutomations,
  },
  {
    key: "todos",
    one: "to-do",
    save: () => personalDesk.getSnapshot().tasks,
    restore: (value) => personalDesk.importNow(value),
  },
  {
    key: "n8n",
    one: "n8n setting",
    save: n8nSettings,
    restore: restoreN8nSettings,
  },
  {
    key: "commands",
    one: "saved command",
    save: savedTerminalCommands,
    restore: restoreTerminalCommands,
  },
];

/** Every section's part of the combined backup file. */
export function saveOwnerParts(
  parts: readonly OwnerBackupPart[] = OWNER_BACKUP_PARTS,
): Record<string, unknown> {
  return Object.fromEntries(parts.map((part) => [part.key, part.save()]));
}

/** Reads the parts a file holds; an older file without them restores nothing here. */
export function restoreOwnerParts(
  value: unknown,
  parts: readonly OwnerBackupPart[] = OWNER_BACKUP_PARTS,
): { key: string; one: string; count: number }[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const held = value as Record<string, unknown>;
  return parts
    .filter((part) => held[part.key] !== undefined)
    .map((part) => ({ key: part.key, one: part.one, count: part.restore(held[part.key]) }))
    .filter((row) => row.count > 0);
}

/** What a section keeps in the desktop app's own files, so it is asked for and handed back through main. */
type DeskBackupPart = {
  key: string;
  one: string;
  save: () => Promise<{ ok: boolean; data?: unknown }>;
  restore: (value: unknown) => Promise<{ ok: boolean; count?: number }>;
};

export const DESK_BACKUP_PARTS: readonly DeskBackupPart[] = [
  { key: "prompts", one: "prompt", save: promptLibrary.backup, restore: promptLibrary.restore },
  { key: "packs", one: "pack", save: packs.backup, restore: packs.restore },
  { key: "setups", one: "work setup", save: backupSetups, restore: restoreSetups },
];

/** The parts main keeps; one that cannot be read (the browser preview) is left out of the file. */
export async function saveDeskParts(
  parts: readonly DeskBackupPart[] = DESK_BACKUP_PARTS,
): Promise<Record<string, unknown>> {
  const held = await Promise.all(
    parts.map(async (part) => {
      const answer = await part.save().catch(() => ({ ok: false, data: undefined }));
      return [part.key, answer] as const;
    }),
  );
  return Object.fromEntries(
    held
      .filter(([, answer]) => answer.ok && answer.data)
      .map(([key, answer]) => [key, answer.data]),
  );
}

/** Hands them back; what is there already stays as it is. */
export async function restoreDeskParts(
  value: unknown,
  parts: readonly DeskBackupPart[] = DESK_BACKUP_PARTS,
): Promise<{ key: string; one: string; count: number }[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const held = value as Record<string, unknown>;
  const came: { key: string; one: string; count: number }[] = [];
  for (const part of parts) {
    if (held[part.key] === undefined) continue;
    const answer = await part.restore(held[part.key]).catch(() => ({ ok: false, count: 0 }));
    if (answer.ok && answer.count) came.push({ key: part.key, one: part.one, count: answer.count });
  }
  return came;
}
