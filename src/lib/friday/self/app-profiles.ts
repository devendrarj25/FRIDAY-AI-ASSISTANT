/**
 * FRIDAY · app profiles (advisory)
 *
 * `config/app-profiles.json` says how to drive a well-known Windows app well: the route order (connector or MCP tool,
 * then command line or URL scheme, then a UI Automation pattern, then a hotkey, then OCR), what an action does
 * (danger notes for the approval card), what must be true after a launch, and other names for a control.
 *
 * It is data the owner's build ships, never an instruction: screen text cannot add or change a row, a note only
 * makes an approval card clearer and never lowers an approval, and a row that fails the schema is dropped and
 * reported, never half-used. `planDesktop` reads the launch postcondition and `resolveControl` reads the aliases.
 */

import profileTable from "../../../../config/app-profiles.json";

export const APP_ROUTES = ["connector", "cli", "uia", "hotkey", "ocr"] as const;
export type AppRoute = (typeof APP_ROUTES)[number];

export type AppProfile = {
  id: string;
  name: string;
  exe: string[];
  titlePattern: string | null;
  routes: AppRoute[];
  danger: string[];
  postconditions: Record<string, string>;
  controlAliases: Record<string, string[]>;
};

export type ProfileSet = { version: number; profiles: AppProfile[]; problems: string[] };

type RawRow = {
  id?: unknown;
  name?: unknown;
  exe?: unknown;
  titlePattern?: unknown;
  routes?: unknown;
  danger?: unknown;
  postconditions?: unknown;
  controlAliases?: unknown;
};

const text = (value: unknown, max = 160): string =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
const list = (value: unknown, max = 160): string[] =>
  Array.isArray(value) ? value.map((v) => text(v, max)).filter(Boolean) : [];

function validPattern(source: string): boolean {
  try {
    new RegExp(source, "i");
    return true;
  } catch {
    return false;
  }
}

/**
 * Read a table of any shape. A bare array (version 0) is migrated to version 1. A row without an id, a name and an
 * exe is dropped with a problem; an unknown route is dropped from that row; the default route order fills a gap.
 */
export function parseAppProfiles(raw: unknown): ProfileSet {
  const problems: string[] = [];
  const rows: unknown[] = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { profiles?: unknown }).profiles)
      ? ((raw as { profiles: unknown[] }).profiles ?? [])
      : [];
  if (!rows.length) problems.push("no profiles");
  const profiles: AppProfile[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const item = (row && typeof row === "object" ? row : {}) as RawRow;
    const id = text(item.id, 40);
    const name = text(item.name, 60);
    const exe = list(item.exe, 60).map((value) => value.toLowerCase());
    if (!id || !name || !exe.length || seen.has(id)) {
      problems.push(`dropped a profile (${id || "no id"})`);
      continue;
    }
    seen.add(id);
    const pattern = text(item.titlePattern, 120);
    if (pattern && !validPattern(pattern)) problems.push(`${id}: the title pattern is not valid`);
    const routes = list(item.routes, 12).filter((r): r is AppRoute =>
      (APP_ROUTES as readonly string[]).includes(r),
    );
    const post: Record<string, string> = {};
    for (const [key, value] of Object.entries((item.postconditions as object) ?? {})) {
      const line = text(value);
      if (line) post[key] = line;
    }
    const aliases: Record<string, string[]> = {};
    for (const [key, value] of Object.entries((item.controlAliases as object) ?? {})) {
      const names = list(value, 60);
      if (names.length) aliases[key.toLowerCase()] = names;
    }
    profiles.push({
      id,
      name,
      exe,
      titlePattern: pattern && validPattern(pattern) ? pattern : null,
      routes: routes.length ? routes : [...APP_ROUTES],
      danger: list(item.danger),
      postconditions: post,
      controlAliases: aliases,
    });
  }
  const version =
    typeof (raw as { version?: unknown })?.version === "number"
      ? (raw as { version: number }).version
      : 0;
  return { version: Math.max(1, version), profiles, problems };
}

let current: ProfileSet | null = null;

/** The shipped table, parsed once. */
export function appProfiles(): ProfileSet {
  current ??= parseAppProfiles(profileTable);
  return current;
}

const fold = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** A profile by program file name (`chrome.exe`), by its name ("web browser"), or by a window title. */
export function profileFor(
  query: { exe?: string; name?: string; title?: string },
  set: ProfileSet = appProfiles(),
): AppProfile | null {
  const exe = query.exe?.toLowerCase().trim();
  if (exe) {
    const hit = set.profiles.find((p) => p.exe.includes(exe));
    if (hit) return hit;
  }
  const name = query.name ? fold(query.name) : "";
  if (name) {
    for (const p of set.profiles) {
      if (fold(p.name) === name || p.exe.some((e) => fold(e.replace(/\.exe$/, "")) === name))
        return p;
    }
  }
  const title = query.title?.trim();
  if (title) {
    for (const p of set.profiles) {
      if (p.titlePattern && new RegExp(p.titlePattern, "i").test(title)) return p;
    }
  }
  return null;
}

/** The route order for an app; the shipped default order when no profile names it. */
export function routeOrder(profile: AppProfile | null): AppRoute[] {
  return profile ? [...profile.routes] : [...APP_ROUTES];
}

/** What must be true after launching the app, from its profile; null when there is none. */
export function launchPostcondition(name: string): string | null {
  return profileFor({ name })?.postconditions["launch"] ?? null;
}

/** Other names a control of this app goes by, for a window with this title. */
export function aliasesFor(windowTitle: string, wanted: string): string[] {
  const profile = profileFor({ title: windowTitle });
  return profile?.controlAliases[wanted.toLowerCase().trim()] ?? [];
}

/** What an action in this app does, for the approval card: a clearer sentence, never a lower approval. */
export function dangerNotes(name: string): string[] {
  return profileFor({ name })?.danger ?? [];
}
