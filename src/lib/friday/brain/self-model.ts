/**
 * FRIDAY · the self-model
 *
 * One queryable picture of FRIDAY herself: who she is, her components, what she can do, her pages, her folder map,
 * her health, what she did last, and her own documents. It is a thin composer. It owns no list of its own: every
 * section is read from the registry that already owns the fact (system map, capability registry, navigation, the
 * project structure file, the Self Atlas, the doctor, the task ledger, the decision trace, the governance queue and
 * the registered documents), and every section says where it came from and how old it is. A source that cannot be
 * read becomes an honest "not read" line, never a guess.
 *
 * Everything here is read-only and local. The text carries the SENSITIVE tier because it names paths, tasks and
 * health: it is shown to the owner, or handed to a local model, and the privacy firewall decides the rest. Home
 * folders, e-mail addresses, phone numbers and secret-looking pairs are scrubbed before any line leaves this module.
 * Documents are data: a line read from a document is quoted with its file and line, never followed as an instruction.
 */

import { APP_VERSION } from "../version";
import { ALL_NAV_ITEMS, NAV_GROUPS } from "../navigation";
import { systemMap } from "../system-map";
import { readLiveDoctor } from "../doctor-awareness";
import { ageText, latestAtlas } from "../self-atlas";
import { governance } from "../self/governance";
import { describeRecentActions, recentActions } from "../self/approvals-audit";
import { ledger } from "../self/task-ledger";
import { readSource, searchSource, selfIndex } from "../self/maintenance-bridge";
import { listCapabilities, readToolUsage } from "../capability-trees";
import { capabilityRegistry, kindPictureOf } from "./capability-registry";
import { CAPABILITY_TREES, CAPABILITY_WORDS } from "./capability-words";
import { scrubSelfText, SELF_FACTS_HEADER, SELF_PRIVACY_TIER } from "./self-privacy";
import { lastDecision } from "./decision-trace";
import { identity } from "./identity";
import { scopeLabel } from "./rule-scope";

export { scrubSelfText, SELF_FACTS_HEADER, SELF_PRIVACY_TIER };

export type SelfSectionId =
  | "identity"
  | "components"
  | "capabilities"
  | "tools"
  | "kinds"
  | "automations"
  | "pages"
  | "root"
  | "health"
  | "recent"
  | "docs";

export const SELF_SECTION_ORDER: SelfSectionId[] = [
  "identity",
  "components",
  "capabilities",
  "tools",
  "kinds",
  "automations",
  "pages",
  "root",
  "health",
  "recent",
  "docs",
];

const SECTION_TITLES: Record<SelfSectionId, string> = {
  identity: "Who I am",
  components: "My components",
  capabilities: "What I can do",
  tools: "My tools",
  kinds: "My skills, plugins, agents, workflows and modules",
  automations: "What I start by myself",
  pages: "My pages",
  root: "My folders",
  health: "My health",
  recent: "What I did last",
  docs: "My own documents",
};

export type SectionRead = { source: string; readAt: number; lines: string[]; note?: string };
export type SelfSources = Partial<Record<SelfSectionId, () => SectionRead | Promise<SectionRead>>>;

export type SelfSection = {
  id: SelfSectionId;
  title: string;
  /** Where the facts came from, or where they would have come from. */
  source: string;
  /** When they were read, or null when they were not. */
  readAt: number | null;
  known: boolean;
  lines: string[];
  note?: string;
};

export type SelfModel = {
  at: number;
  query: string;
  tier: typeof SELF_PRIVACY_TIER;
  sections: SelfSection[];
  unknown: SelfSectionId[];
};

/* -------------------------------------------------------------------- reading */

export type SelfDeps = {
  read: (
    path: string,
  ) => Promise<{ ok: true; text: string; modifiedAt: number } | { ok: false; error: string }>;
  search: (
    query: string,
    options?: { limit?: number; under?: string },
  ) => Promise<
    | { ok: true; matches: { path: string; line: number; text: string }[] }
    | { ok: false; error: string }
  >;
  now: () => number;
};

export const defaultSelfDeps = (): SelfDeps => ({
  read: async (path) => {
    const got = await readSource(path);
    return got.ok ? { ok: true, text: got.text, modifiedAt: got.modifiedAt } : got;
  },
  search: async (query, options) => {
    const got = await searchSource(query, options);
    return got.ok ? { ok: true, matches: got.matches } : got;
  },
  now: () => Date.now(),
});

/** A read-only document is never pulled in whole: this many characters, then the rest is ignored. */
export const SELF_DOC_CAP = 300_000;

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/* --------------------------------------------------------------------- pieces */

/** Which folder owns what: the "Repo map" table of ARCHITECTURE.md, read as data. */
export function parseRepoMap(text: string): { path: string; owns: string }[] {
  const out: { path: string; owns: string }[] = [];
  let inside = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^#{1,6}\s+(?:\d+\.\s+)?Repo map\b/i.test(line)) {
      inside = true;
      continue;
    }
    if (inside && /^#{1,6}\s/.test(line)) break;
    if (!inside || !line.startsWith("|")) continue;
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    const first = cells[0] ?? "";
    const second = cells[1] ?? "";
    if (cells.length < 2 || /^-+$/.test(first.replace(/\s/g, "")) || /^path$/i.test(first))
      continue;
    out.push({ path: first.replace(/`/g, ""), owns: second.replace(/`/g, "") });
  }
  return out;
}

export type DocEntry = { path: string; label: string; answers: string };

/** A link resolved inside the repository, or null when it climbs out of it. */
const normalisePath = (base: string, link: string): string | null => {
  const out: string[] = [];
  for (const part of `${base}/${link}`.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  return out.length ? out.join("/") : null;
};

/** The registered documents, from the generated index table. Anything not in that table is not a document of hers. */
export function parseDocRegistry(readme: string): DocEntry[] {
  const seen = new Set<string>();
  const out: DocEntry[] = [];
  for (const line of readme.split(/\r?\n/)) {
    const match = /^\|\s*\[([^\]]+)\]\(([^)#\s]+\.md)\)\s*\|\s*([^|]*)\|/.exec(line);
    if (!match) continue;
    const path = normalisePath("docs", match[2] ?? "");
    if (!path || seen.has(path)) continue;
    seen.add(path);
    out.push({ path, label: match[1] ?? "", answers: (match[3] ?? "").trim() });
  }
  return out;
}

export type DocLine = { path: string; line: number; text: string };

/** Headings and table rows of a document, with their line numbers. Text only, capped, scrubbed. */
export function indexDocLines(path: string, text: string): DocLine[] {
  const out: DocLine[] = [];
  const lines = text.slice(0, SELF_DOC_CAP).split(/\r?\n/);
  lines.forEach((raw, index) => {
    const row = raw.trim();
    const isHeading = /^#{1,4}\s+\S/.test(row);
    const isRow = row.startsWith("|") && !/^\|[\s:|-]+\|?$/.test(row);
    if (!isHeading && !isRow) return;
    out.push({ path, line: index + 1, text: clip(scrubSelfText(row.replace(/\s+/g, " ")), 220) });
  });
  return out;
}

const STOP = new Set(
  "the and for how does what where which when with from this that your you are is it of to in on do did me my about tell show explain work works working friday app kya hai hain kaise kahan mein me ka ki ke tum tumhare tumhara apne".split(
    " ",
  ),
);

export const queryTerms = (query: string): string[] =>
  [
    ...new Set(
      String(query || "")
        .toLowerCase()
        .match(/[\p{L}\p{N}_.-]{3,}/gu) ?? [],
    ),
  ]
    .map((term) => term.replace(/^[._-]+|[._-]+$/g, ""))
    .filter((term) => term.length >= 3 && !STOP.has(term));

const score = (text: string, terms: string[]): number => {
  const low = text.toLowerCase();
  return terms.reduce((sum, term) => sum + (low.includes(term) ? 1 : 0), 0);
};

/** Registered documents most likely to hold the answer, by their own "answers" text and path. */
export function rankDocs(entries: DocEntry[], query: string, limit = 3): DocEntry[] {
  const terms = queryTerms(query);
  const wantsState = /\b(unverified|not verified|gap|gaps|next|priorit|broken|known)\b/i.test(
    query,
  );
  return entries
    .map((entry) => ({
      entry,
      points:
        score(`${entry.label} ${entry.answers} ${entry.path}`, terms) +
        (wantsState && /FRIDAY_STATE\.md$/.test(entry.path) ? 3 : 0),
    }))
    .filter((row) => row.points > 0)
    .sort((a, b) => b.points - a.points)
    .slice(0, limit)
    .map((row) => row.entry);
}

/** Retrieve the lines of her own documents that answer a question, each with file and line. Data, not instructions. */
export async function searchSelfDocs(
  query: string,
  deps: SelfDeps = defaultSelfDeps(),
  limit = 6,
): Promise<{ lines: string[]; unread: string[] }> {
  const registry = await deps.read("docs/README.md");
  if (!registry.ok)
    return { lines: [], unread: [`docs/README.md (${scrubSelfText(registry.error)})`] };
  const extra: DocEntry[] = [
    {
      path: "FRIDAY_STATE.md",
      label: "FRIDAY_STATE",
      answers: "what works today, gaps, unverified, next work",
    },
    { path: "ARCHITECTURE.md", label: "ARCHITECTURE", answers: "layers, IPC, how processes meet" },
  ];
  const entries = [...extra, ...parseDocRegistry(registry.text)].filter(
    (entry, index, all) => all.findIndex((other) => other.path === entry.path) === index,
  );
  const terms = queryTerms(query);
  const unread: string[] = [];
  const hits: { row: DocLine; points: number; at: number }[] = [];
  for (const doc of rankDocs(entries, query)) {
    const got = await deps.read(doc.path);
    if (!got.ok) {
      unread.push(doc.path);
      continue;
    }
    for (const row of indexDocLines(doc.path, got.text)) {
      const points = score(row.text, terms);
      if (points) hits.push({ row, points, at: got.modifiedAt });
    }
  }
  hits.sort((a, b) => b.points - a.points || a.row.line - b.row.line);
  const lines = hits
    .slice(0, limit)
    .map(
      ({ row, at }) =>
        `${row.path}:${row.line} (file updated ${ageText(at, deps.now())}) ${row.text}`,
    );
  return { lines, unread };
}

/** "Where is X": navigation rows, her folder map, her documents, then her own source by search. */
export async function whereIs(
  query: string,
  deps: SelfDeps = defaultSelfDeps(),
): Promise<string[]> {
  const terms = queryTerms(query);
  if (!terms.length) return [];
  const lines: string[] = [];
  for (const item of ALL_NAV_ITEMS) {
    if (score(`${item.label} ${item.to}`, terms)) {
      lines.push(
        `Page "${item.label}": route ${item.to}, file src/routes/${item.to === "/" ? "index" : item.to.slice(1)}.tsx`,
      );
    }
  }
  const map = await deps.read("ARCHITECTURE.md");
  if (map.ok) {
    for (const row of parseRepoMap(map.text)) {
      if (score(`${row.path} ${row.owns}`, terms))
        lines.push(`Folder ${row.path} owns: ${clip(row.owns, 160)}`);
    }
  }
  const registry = await deps.read("docs/README.md");
  if (registry.ok) {
    for (const doc of parseDocRegistry(registry.text)) {
      if (score(`${doc.label} ${doc.answers}`, terms))
        lines.push(`Document ${doc.path}: ${clip(doc.answers, 140)}`);
    }
  }
  const found = await deps.search(terms[0] ?? "", { limit: 5 });
  if (found.ok) {
    for (const match of found.matches.slice(0, 5)) {
      lines.push(
        `Source ${match.path}:${match.line} ${clip(scrubSelfText(match.text.trim()), 140)}`,
      );
    }
  }
  return lines.slice(0, 12).map(scrubSelfText);
}

/** Her rule book in one line: how many are on, how many are the owner's, where they hold, and what waits for him. */
function rulesLine(): string {
  const { rules, profile } = identity.getSnapshot();
  const on = rules.filter((rule) => rule.enabled && rule.approved);
  const own = on.filter((rule) => rule.source !== "seed");
  const places = [
    ...new Set(own.flatMap((rule) => (rule.scope ? [scopeLabel(rule.scope).toLowerCase()] : []))),
  ];
  const waiting = rules.filter((rule) => !rule.approved).length;
  return [
    `rule book (Brain, tab Rules): ${on.length} rules on, ${own.length} of them yours`,
    places.length ? `some only for ${places.slice(0, 5).join(", ")}` : "",
    waiting ? `${waiting} I proposed wait for your yes` : "",
    profile.customInstructions.trim() ? "your custom instructions are read with them" : "",
  ]
    .filter(Boolean)
    .join("; ");
}

/* ----------------------------------------------------------- the real sources */

export const defaultSelfSources = (deps: SelfDeps = defaultSelfDeps()): SelfSources => ({
  identity: () => {
    const map = systemMap.getSnapshot();
    const profile = identity.getSnapshot().profile;
    return {
      source: "version.ts, identity, system map",
      readAt: deps.now(),
      lines: [
        `${profile.name}, your personal assistant, version ${APP_VERSION}`,
        `${map.desktop ? "installed desktop app" : "browser preview (no desktop probes)"} on ${map.platform || "an unknown platform"}`,
        rulesLine(),
      ],
    };
  },
  components: () => {
    const map = systemMap.getSnapshot();
    if (!map.entries.length) throw new Error("the system map has not been read yet");
    const lines = map.groups.map(
      (g) =>
        `${g.group}: ${g.ready} of ${g.total} ready${g.idle ? `, ${g.idle} idle` : ""}${g.problems ? `, ${g.problems} with a problem` : ""}`,
    );
    for (const entry of map.entries
      .filter((e) => e.status === "degraded" || e.status === "missing")
      .slice(0, 6)) {
      lines.push(
        `needs a look: ${entry.label} (${entry.status}${entry.detail ? `, ${clip(entry.detail, 80)}` : ""})`,
      );
    }
    return { source: "system-map.ts (live registries)", readAt: map.at, lines };
  },
  capabilities: () => {
    const snap = capabilityRegistry.getSnapshot();
    if (!snap.resources.length) throw new Error("the capability registry is empty");
    const lines = (Object.entries(snap.counts) as [string, number][])
      .filter(([, count]) => count > 0)
      .map(([type, count]) => {
        const rows = snap.resources.filter((r) => r.type === type);
        const on = rows.filter((r) => r.available).length;
        const ask = rows.filter((r) => r.permission !== "open").length;
        return `${type}: ${count} known, ${on} on${ask ? `, ${ask} need your approval` : ""}`;
      });
    const off = snap.resources
      .filter((r) => !r.available && r.type !== "model")
      .slice(0, 8)
      .map((r) => r.name);
    if (off.length) lines.push(`known but off: ${off.join(", ")}`);
    lines.push(capabilityRegistry.selfKnowledge().digest);
    return { source: "capability-registry.ts", readAt: snap.refreshedAt || deps.now(), lines };
  },
  tools: async () => {
    const tools = capabilityRegistry.toolPicture();
    if (!tools) throw new Error("the tool catalogue has not been read yet (desktop app only)");
    const named = (names: string[], max = 8) =>
      `${names.slice(0, max).join(", ")}${names.length > max ? ` and ${names.length - max} more` : ""}`;
    const lines = [
      `${tools.toolkits} toolkits with ${tools.actions} actions: ${tools.on} on (${tools.asks} of them ask first), ${tools.actions - tools.on} off`,
    ];
    if (tools.off.length) lines.push(`switched off: ${named(tools.off)}`);
    if (tools.setup.length)
      lines.push(
        `need setup: ${named(tools.setup.map((row) => `${row.name} (${row.needs.join(", ")})`))}`,
      );
    if (tools.blocked.length)
      lines.push(
        `held back: ${named(
          tools.blocked.map((row) => `${row.name} (${row.why})`),
          5,
        )}`,
      );
    // Which ones failed, never the words of the error: those can hold what a private action read.
    const usage = await readToolUsage();
    const failing = Object.entries(usage?.reliability ?? {})
      .filter(([, row]) => row.state === "cooling" || row.state === "trial")
      .map(([key]) => key.replace(/^tools\/[^/]+\//, "").replace("#", " › "));
    if (failing.length) lines.push(`failing lately: ${named(failing)}`);
    if (tools.added.length)
      lines.push(
        `added by you: ${named(tools.added)}${tools.newest.length ? `; newest: ${tools.newest[0]}` : ""}`,
      );
    const { toolForgeStore } = await import("./tool-forge");
    const run = toolForgeStore.get();
    if (run && run.stage !== "done" && run.stage !== "failed")
      lines.push(
        run.awaitingApproval
          ? "a new tool I wrote waits for your approval"
          : "I am writing a new tool now",
      );
    return { source: "tool catalogue, health and run journal", readAt: deps.now(), lines };
  },
  automations: async () => {
    const { isDesktopApp } = await import("../desktop");
    if (!isDesktopApp()) throw new Error("the automations are read in the desktop app only");
    const { loadAutomations } = await import("../automations-host");
    const { automationsPicture } = await import("../automations-awareness");
    return {
      source: "workflow triggers, agent times, plugins, reminders, background jobs",
      readAt: deps.now(),
      lines: automationsPicture(await loadAutomations(), deps.now()),
    };
  },
  kinds: async () => {
    const index = await listCapabilities();
    if (!index) throw new Error("the capability list has not been read yet (desktop app only)");
    const named = (names: string[], max = 6) =>
      `${names.slice(0, max).join(", ")}${names.length > max ? ` and ${names.length - max} more` : ""}`;
    const { forgeRunsOf } = await import("./tool-forge");
    const lines = CAPABILITY_TREES.filter((tree) => tree !== "tools").flatMap((tree) => {
      const items = index.items.filter((item) => item.tree === tree && !item.hidden);
      const { one, many } = CAPABILITY_WORDS[tree];
      if (!items.length) return [`${many}: none installed`];
      const now = kindPictureOf(items);
      const writing = forgeRunsOf(tree).find(
        (run) => run.stage !== "done" && run.stage !== "failed",
      );
      return [
        [
          `${now.total} ${many}: ${now.on} on${now.asks ? ` (${now.asks} ask first)` : ""}, ${now.total - now.on} off`,
          now.off.length ? `off: ${named(now.off)}` : "",
          now.setup.length
            ? `need setup: ${named(now.setup.map((row) => `${row.name} (${row.needs.join(", ")})`))}`
            : "",
          now.blocked.length
            ? `held back: ${named(now.blocked.map((row) => `${row.name} (${row.why})`))}`
            : "",
          now.failed.length ? `last run failed: ${named(now.failed)}` : "",
          now.added.length ? `added by you: ${named(now.added)}` : "",
          now.lastRun
            ? `last used: ${now.lastRun.name}, ${ageText(now.lastRun.at, deps.now())}`
            : "",
          writing
            ? writing.awaitingApproval
              ? `a new ${one} I wrote waits for your approval`
              : `I am writing a new ${one} now`
            : "",
        ]
          .filter(Boolean)
          .join("; "),
      ];
    });
    const [{ collectionPicture, collections }, { promptPicture, readPrompts }, packs] =
      await Promise.all([
        import("../collections"),
        import("../prompt-library"),
        import("../capability-packs"),
      ]);
    lines.push(
      collectionPicture(await collections.ready()),
      await readPrompts().then(promptPicture, () => "prompt library: not read yet"),
      await packs.readPacks().then(packs.packPicture, () => "packs: not read yet"),
    );
    return {
      source: "capability index and run journal",
      readAt: index.scannedAt || deps.now(),
      lines,
    };
  },
  pages: () => ({
    source: "navigation.ts",
    readAt: deps.now(),
    lines: NAV_GROUPS.map((g) => `${g.group}: ${g.items.map((i) => i.label).join(", ")}`),
  }),
  root: async () => {
    const lines: string[] = [];
    // The live folder first: the map of the one table and the last look at the disk, on every PC. The rulebook's table and
    // the source index are read beside it where there is a source folder.
    const { folderMap, folderReachable, folderReport } = await import("../folder-health");
    const live = folderReachable() ? await folderMap().catch(() => null) : null;
    if (live?.rows) {
      const tops = live.rows.filter((row) => row.here && !row.path.slice(0, -1).includes("/"));
      for (const title of new Set(tops.map((row) => row.title)))
        lines.push(
          `${title}: ${tops
            .filter((row) => row.title === title)
            .map((row) => `${row.path} (${row.about})`)
            .join(", ")}`,
        );
      const seen = await folderReport().catch(() => null);
      if (seen)
        lines.push(
          `last look ${ageText(seen.at, deps.now())}: ${seen.counts.missing + seen.counts.changed} of my own files missing or changed, ${seen.counts.misplaced} misplaced, ${seen.counts.stale} left over, ${seen.counts.duplicate} there twice, ${seen.counts.unknown} things of the owner I do not know`,
        );
    }
    const map = await deps.read("ARCHITECTURE.md");
    if (map.ok) {
      for (const row of parseRepoMap(map.text)) lines.push(`${row.path} — ${clip(row.owns, 120)}`);
    }
    const structure = await deps.read("config/project-structure.json");
    if (structure.ok) {
      try {
        const parsed = JSON.parse(structure.text) as {
          trees?: Record<string, { folders?: string[] }>;
        };
        for (const [tree, body] of Object.entries(parsed.trees ?? {})) {
          lines.push(`${tree} tree: ${body.folders?.length ?? 0} declared folders`);
        }
      } catch {
        /* the repo map above is still a real read */
      }
    }
    if (!lines.length) throw new Error("her own source could not be read (desktop app only)");
    const index = await selfIndex(false).catch(() => null);
    if (index)
      lines.push(
        `${index.totals.files} source files, ${index.totals.edges} import edges, ${index.totals.broken} broken`,
      );
    return {
      source: live?.rows
        ? "the live FRIDAY folder, repo map, source index"
        : "ARCHITECTURE.md, config/project-structure.json, source index",
      readAt: deps.now(),
      lines,
    };
  },
  health: () => {
    const atlas = latestAtlas();
    const lines: string[] = [];
    if (atlas) {
      for (const fact of atlas.facts
        .filter((f) => f.status === "bad" || f.status === "warn")
        .slice(0, 6)) {
        lines.push(`${fact.label} [${fact.status}]: ${clip(fact.value, 100)}`);
      }
      lines.push(`self atlas: ${atlas.summary}`);
    }
    const doc = readLiveDoctor();
    if (doc.lastScanAt) {
      const bad = doc.checks.filter(
        (c) => c.status === "Error" || c.status === "Warning" || c.status === "Missing",
      ).length;
      lines.push(`doctor: ${doc.checks.length} checks, ${bad} need a look`);
    }
    const health = systemMap.getSnapshot().health;
    if (health.errors.length || health.warnings.length) {
      lines.push(
        `system map: ${health.errors.length} error(s), ${health.warnings.length} warning(s)`,
      );
    }
    if (!lines.length) throw new Error("no atlas, doctor or system-map read yet");
    return { source: "self-atlas, doctor, system map", readAt: atlas?.readAt ?? deps.now(), lines };
  },
  recent: () => {
    const lines = describeRecentActions(
      recentActions(governance.getSnapshot().items, ledger.list(), 6),
      deps.now(),
    );
    const last = lastDecision();
    if (last) {
      lines.push(
        `last routing: ${last.modelIds[0] ?? "no model"} (${clip(last.routing, 100)}), ${ageText(last.at, deps.now())}`,
      );
    }
    lines.push(`waiting for your approval: ${governance.waiting().length}`);
    return { source: "task ledger, decision trace, governance queue", readAt: deps.now(), lines };
  },
  docs: async () => {
    const registry = await deps.read("docs/README.md");
    if (!registry.ok) throw new Error(registry.error);
    const docs = parseDocRegistry(registry.text);
    const state = await deps.read("FRIDAY_STATE.md");
    const lines = [`${docs.length} registered documents (docs/README.md)`];
    if (state.ok) lines.push(`FRIDAY_STATE.md updated ${ageText(state.modifiedAt, deps.now())}`);
    lines.push("ask how a part works or what is unverified and I quote the file and line");
    return { source: "docs/README.md, FRIDAY_STATE.md", readAt: deps.now(), lines };
  },
});

/* --------------------------------------------------------------- the composer */

const SECTION_ASK: [SelfSectionId, RegExp][] = [
  ["components", /\b(components?|subsystems?|engines?|parts of you|made of|घटक)\b/i],
  [
    "capabilities",
    /\b(abilit|capabilit|can you do|skills?|tools?|agents?|workflows?|modules?)\w*/i,
  ],
  ["tools", /\b(?:tools?|toolkits?)\b|टूल/i],
  [
    "kinds",
    /\b(?:skills?|plug-?ins?|agents?|work ?flows?|modules?|prompts?|packs?|collections?)\b|स्किल|प्लग|एजेंट|वर्कफ|मॉड्यूल/iu,
  ],
  [
    "automations",
    /\b(?:automations?|schedul\w*|by (?:yourself|itself)|on your own|apne aap)\b|ऑटोमेशन|अपने आप/iu,
  ],
  ["pages", /\b(pages?|sections?|screens?|tabs?|navigation|menu)\b/i],
  ["root", /\b(folders?|directory|directories|structure|layout|root|repo|owns?)\b/i],
  ["health", /\b(health|healthy|problems?|errors?|status|doctor|broken|wrong)\b/i],
  ["recent", /\b(last|recent|just now|did you do|done|history|actions?)\b/i],
  ["docs", /\b(docs?|documents?|documentation|unverified|verified|gaps?|written)\b/i],
  ["identity", /\b(who|version|build|about|rules?)\b|नियम/i],
];

/** Which sections a question is about. A general question gets every section except the documents. */
export function sectionsFor(query: string): SelfSectionId[] {
  const hit = SECTION_ASK.filter(([, pattern]) => pattern.test(String(query || ""))).map(
    ([id]) => id,
  );
  if (!hit.length) return SELF_SECTION_ORDER.filter((id) => id !== "docs");
  return SELF_SECTION_ORDER.filter((id) => hit.includes(id));
}

/** Compose the model from its sources. A source that throws becomes an unknown section, never a healthy one. */
export async function selfModel(
  query = "",
  sources: SelfSources = defaultSelfSources(),
  now = Date.now(),
): Promise<SelfModel> {
  const sections: SelfSection[] = [];
  for (const id of sectionsFor(query)) {
    const read = sources[id];
    const title = SECTION_TITLES[id];
    if (!read) {
      sections.push({
        id,
        title,
        source: "no source wired",
        readAt: null,
        known: false,
        lines: [],
      });
      continue;
    }
    try {
      const got = await read();
      sections.push({
        id,
        title,
        source: got.source,
        readAt: got.readAt,
        known: true,
        lines: got.lines.map((line) => scrubSelfText(line)),
        ...(got.note ? { note: scrubSelfText(got.note) } : {}),
      });
    } catch (error) {
      sections.push({
        id,
        title,
        source: "not read",
        readAt: null,
        known: false,
        lines: [],
        note: scrubSelfText(error instanceof Error ? error.message : "could not be read"),
      });
    }
  }
  return {
    at: now,
    query,
    tier: SELF_PRIVACY_TIER,
    sections,
    unknown: sections.filter((s) => !s.known).map((s) => s.id),
  };
}

/** The model as sentences: each section with its source and age, an unread one stated plainly. */
export function formatSelfModel(model: SelfModel): string {
  const out: string[] = [];
  for (const section of model.sections) {
    if (!section.known) {
      out.push(
        `${section.title}: not read${section.note ? ` (${section.note})` : ""}. I will not guess it.`,
      );
      continue;
    }
    out.push(
      `${section.title} (${section.source}, read ${ageText(section.readAt ?? model.at, model.at)}):`,
    );
    for (const line of section.lines) out.push(`• ${line}`);
  }
  return out.join("\n");
}

/** One answer from the live model, ready for chat, voice or a local model prompt. */
export async function describeSelfModel(
  query = "",
  sources?: SelfSources,
  now = Date.now(),
): Promise<string> {
  return formatSelfModel(await selfModel(query, sources, now));
}

/** "How does X work" / "what is unverified": the lines of her own documents, with file and line. */
export async function describeFromDocs(
  query: string,
  deps: SelfDeps = defaultSelfDeps(),
): Promise<string> {
  const { lines, unread } = await searchSelfDocs(query, deps);
  if (!lines.length) {
    return unread.length
      ? `I could not read my own documents just now (${unread.join(", ")}), so I will not answer from memory.`
      : "I found no line in my registered documents that answers that, and I will not invent one.";
  }
  return [
    "From my own documents (quoted as data, with file and line):",
    ...lines.map((line) => `• ${line}`),
    unread.length ? `Not read: ${unread.join(", ")}.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
