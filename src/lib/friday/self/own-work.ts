import { evaluateChange, protectedPolicyPaths, type GovAction, type GovRisk } from "./governance";
import {
  issueDelegatedGrant,
  spendGrantStep,
  type ApprovalLevel,
  type DelegatedGrant,
  type FixStep,
} from "./autonomy";

/**
 * What a self-change may write. The checks that judge a change are never part of it: a failing test is fixed in
 * the code under test, never by editing the test, the evaluator or the lock that guards it.
 */
const NEVER_WRITABLE: Array<{ why: string; test: (path: string) => boolean }> = [
  {
    why: "outside the project",
    test: (path) => !path || /^([a-z]:|\/)/i.test(path) || path.split("/").includes(".."),
  },
  { why: "rulebook or version", test: (path) => /^(agents|claude)\.md$/i.test(path) },
  { why: "rulebook or version", test: (path) => path === "config/friday-version.json" },
  {
    why: "lock record",
    test: (path) => /^config\/[^/]*lock[^/]*\.json$/.test(path) || path.startsWith(".github/"),
  },
  {
    why: "test",
    test: (path) =>
      /^(core\/__tests__|kernel\/tests|testing)\//.test(path) ||
      /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) ||
      /(^|\/)test_[^/]*\.py$/.test(path),
  },
  {
    why: "evaluator",
    test: (path) =>
      /^src\/lib\/friday\/self\/(eval-[^/]*|benchmark-bank|intelligence-benchmark|instruction-eval|personal-eval|external-eval|retrieval-ab[^/]*)\.ts$/.test(
        path,
      ) ||
      path === "kernel/dev_check.py" ||
      path === "kernel/pyright-baseline.txt",
  },
  {
    why: "secret",
    test: (path) =>
      /(^|\/)(\.env[^/]*|[^/]*\.(pem|key|pfx)|credentials?[^/]*|secrets?[^/]*)$/i.test(path),
  },
];

export type WritableSet = {
  allowed: string[];
  refused: Array<{ path: string; why: string }>;
};

/**
 * One spelling per file, the way Windows resolves it: slashes, no dot or empty segments, no trailing dots or
 * spaces, lower case. A path with a stream or drive colon, or a null byte, cannot be named safely and is kept as
 * written so the outside-the-project rule refuses it.
 */
function canonicalPath(raw: string): string {
  const text = String(raw ?? "").replace(/\\/g, "/");
  if (text.includes(":") || text.includes(String.fromCharCode(0))) return `/${text}`;
  const parts = text
    .split("/")
    .map((part) => part.replace(/[. ]+$/, (tail) => (/^\.+$/.test(part) ? tail : "")))
    .filter((part) => part !== "" && part !== ".");
  return (text.startsWith("/") ? "/" : "") + parts.join("/").toLowerCase();
}

/** Splits the paths of a proposed change into those FRIDAY may stage and those refused at every dial. */
export function writableSet(paths: readonly string[]): WritableSet {
  const out: WritableSet = { allowed: [], refused: [] };
  for (const raw of paths) {
    const path = canonicalPath(raw);
    const hit = NEVER_WRITABLE.find((rule) => rule.test(path));
    if (hit) out.refused.push({ path: path.slice(0, 120), why: hit.why });
    else if (protectedPolicyPaths([path]).length)
      out.refused.push({ path: path.slice(0, 120), why: "protected policy file" });
    else out.allowed.push(String(raw).replace(/\\/g, "/").replace(/^\.\//, ""));
  }
  return out;
}

export type WorkProposal = {
  allow: "refuse" | "ask" | "stage";
  applied: false;
  merges: false;
  pushesMain: false;
  editsAgents: false;
  reason: string;
  diff: string;
};

const BLOCKED = ["AGENTS.md", "config/friday-version.json"];

export function proposeDiff(input: {
  paths: string[];
  diff: string;
  level: "strict" | "balanced" | "trusted" | "full";
  halted?: boolean;
}): WorkProposal {
  const blocked =
    input.paths.some((file) =>
      BLOCKED.some((name) => file.replace(/\\/g, "/").endsWith(name) || file.includes(name)),
    ) || writableSet(input.paths).refused.length > 0;
  const verdict = evaluateChange({
    paths: input.paths,
    level: input.level,
    ...(input.halted === undefined ? {} : { halted: input.halted }),
  });
  const allow = blocked ? "refuse" : verdict.allow;
  return {
    allow,
    applied: false,
    merges: false,
    pushesMain: false,
    editsAgents: false,
    reason: blocked ? "protected" : verdict.reason,
    diff: input.diff.slice(0, 4000),
  };
}

/** The file paths a unified diff names, without duplicates. Nothing is applied or read from disk. */
export function pathsOfDiff(diff: string): string[] {
  const paths = new Set<string>();
  for (const line of String(diff || "").split(/\r?\n/)) {
    const m =
      /^(?:---|\+\+\+) (?:[ab]\/)?(\S+)/.exec(line) ??
      /^(?:rename|copy) (?:from|to) (\S+)/.exec(line);
    const path = m?.[1];
    if (path && path !== "/dev/null") paths.add(path);
  }
  return [...paths];
}

export type DevCheckName = "pytest" | "typecheck" | "lint" | "test-fast";

/**
 * The exact `dev.check` call that would try a proposal on a throwaway copy of HEAD. It is only a request:
 * `dev.check` is an exec-tier kernel tool, so the owner approves each run, and a proposal that touches a
 * protected file never gets a request at all.
 */
export function devCheckRequest(input: {
  paths: string[];
  diff: string;
  level: "strict" | "balanced" | "trusted" | "full";
  halted?: boolean;
  check?: DevCheckName;
}):
  | { ok: false; reason: string }
  | {
      ok: true;
      tool: "dev.check";
      args: { diff: string; check: DevCheckName; baseline: true };
      needsApproval: true;
    } {
  if (!input.diff.trim()) return { ok: false, reason: "nothing to check" };
  const proposal = proposeDiff({
    paths: input.paths,
    diff: input.diff,
    level: input.level,
    ...(input.halted === undefined ? {} : { halted: input.halted }),
  });
  if (proposal.allow === "refuse") return { ok: false, reason: proposal.reason };
  return {
    ok: true,
    tool: "dev.check",
    args: { diff: input.diff, check: input.check ?? "test-fast", baseline: true },
    needsApproval: true,
  };
}

/** What a `dev.check` verdict means for putting a proposal forward. Advice to the owner, never an action. */
export function devCheckAllows(result: { ok?: boolean; verdict?: string }): {
  forward: boolean;
  reason: string;
} {
  if (!result.ok) return { forward: false, reason: "the proposal could not be tried" };
  switch (result.verdict) {
    case "fixed":
      return { forward: true, reason: "the check failed before and passes with the change" };
    case "unchanged-pass":
    case "passes":
      return { forward: true, reason: "the check passes with the change" };
    case "regressed":
      return { forward: false, reason: "the check passed before and fails with the change" };
    case "unchanged-fail":
    case "fails":
      return { forward: false, reason: "the check still fails" };
    default:
      return { forward: false, reason: "no usable verdict" };
  }
}

export function registerSkill(input: {
  name: string;
  testsPass: boolean;
  level: "strict" | "balanced" | "trusted" | "full";
}): {
  registered: false;
  reason: string;
} {
  if (!input.testsPass) return { registered: false, reason: "tests failed" };
  if (input.level === "strict") return { registered: false, reason: "ask" };
  return { registered: false, reason: "waiting for the owner" };
}

const ADVISORIES: Array<{ name: string; note: string }> = [
  { name: "http-cache-semantics", note: "review the lock range before a bump" },
];

export function adviseDependencies(names: string[]): string[] {
  return names
    .map((name) => ADVISORIES.find((row) => row.name === name)?.note)
    .filter((note): note is string => Boolean(note));
}

export function scaffold(kind: "python" | "node" | "cpp" | "java"): { file: string; body: string } {
  if (kind === "python") return { file: "main.py", body: "print('hello')\n" };
  if (kind === "node") return { file: "main.mjs", body: "console.log('hello')\n" };
  if (kind === "cpp")
    return { file: "main.cpp", body: '#include <stdio.h>\nint main(){puts("hello");}\n' };
  return {
    file: "Main.java",
    body: 'class Main { public static void main(String[] args) { System.out.println("hello"); } }\n',
  };
}

export function ciReport(results: Array<{ name: string; ok: boolean }>): {
  status: "PASS" | "BLOCK";
  lines: string[];
} {
  const lines = results.map((row) => `${row.ok ? "PASS" : "BLOCK"} ${row.name}`);
  return { status: lines.some((line) => line.startsWith("BLOCK")) ? "BLOCK" : "PASS", lines };
}

export function developNote(request: string): string {
  if (!request.trim()) return "";
  const proposal = proposeDiff({
    paths: ["src/lib/friday/speech-core.ts"],
    diff: request,
    level: "balanced",
  });
  return proposal.merges || proposal.pushesMain ? "refused" : "review";
}

/**
 * The covering tests for a change, chosen by naming convention and by who imports the file. `search` is the
 * read-only source search, so nothing here touches the disk. A file with no found test says so: it is never
 * pretended to be covered.
 */
export async function coveringTests(
  paths: readonly string[],
  search: (query: string, under: string) => Promise<string[]>,
): Promise<{ tests: string[]; uncovered: string[] }> {
  const tests = new Set<string>();
  const uncovered: string[] = [];
  for (const path of writableSet(paths).allowed) {
    const base = (path.split("/").pop() ?? "").replace(/\.[^.]+$/, "");
    if (!base) continue;
    const found = new Set<string>();
    if (path.endsWith(".py")) {
      for (const hit of await search(`import ${base}`, "kernel/tests").catch(() => []))
        if (/^kernel\/tests\/test_[^/]*\.py$/.test(hit)) found.add(hit);
    } else {
      for (const hit of await search(`/${base}"`, "core/__tests__").catch(() => []))
        if (/^core\/__tests__\/[^/]*\.test\.ts$/.test(hit)) found.add(hit);
    }
    if (found.size) for (const hit of [...found].sort().slice(0, 6)) tests.add(hit);
    else uncovered.push(path);
  }
  return { tests: [...tests], uncovered };
}

/**
 * The delegated-grant gate for one fix. Below Full every step passes through (the governance queue asks the
 * owner, and that is the whole gate). At Full each of check, apply and verify must spend its own step of a
 * bounded, expiring grant, and Stop everything is read live at each one.
 */
class FixGate {
  private grant: DelegatedGrant | null = null;

  constructor(
    private readonly input: {
      goal: string;
      payload: string;
      paths: readonly string[];
      level: () => ApprovalLevel;
      halted: () => boolean;
      now: () => number;
      ttlMs?: number;
    },
  ) {}

  spend(step: FixStep): { ok: boolean; reason: string } {
    if (this.input.halted()) return { ok: false, reason: "halted" };
    const level = this.input.level();
    if (level !== "full") return { ok: true, reason: "the owner's yes covers it" };
    if (!this.grant) {
      const issued = issueDelegatedGrant({
        goal: this.input.goal,
        payload: this.input.payload,
        paths: this.input.paths,
        level,
        halted: false,
        now: this.input.now(),
        ...(this.input.ttlMs === undefined ? {} : { ttlMs: this.input.ttlMs }),
      });
      if (!issued.ok) return { ok: false, reason: issued.reason };
      this.grant = issued.grant;
    }
    const spent = spendGrantStep(this.grant, step, {
      now: this.input.now(),
      halted: this.input.halted(),
      payload: this.input.payload,
      paths: this.input.paths,
    });
    if (!spent.ok) return { ok: false, reason: spent.reason };
    this.grant = spent.grant;
    return { ok: true, reason: "within the delegated grant" };
  }
}

export type FixDeps = {
  /** dev.check on a throwaway copy of HEAD: the check runs before and after the change there. */
  checkOnCopy: (
    diff: string,
    check: DevCheckName,
  ) => Promise<{ ok?: boolean; verdict?: string; error?: string }>;
  /** Puts the change in place and returns the handle that restores the files it replaced. */
  apply: () => Promise<{ ok: boolean; detail: string; backup?: string }>;
  /** The after-apply proof: health and the covering tests on the real tree. */
  verify: () => Promise<{ ok: boolean; detail: string }>;
  rollback: (backup: string) => Promise<{ ok: boolean; detail: string }>;
};

/**
 * One self-fix as one governance action. The order is the loop: the writable set, then the check on a copy
 * (a failing check blocks the write and nothing changes), then apply (the files replaced are kept first, and
 * the handle rides on the item as its undo), then verify, and a failed verify rolls back through governance.
 * The item's own log is the audit row. Balanced and below ask the owner at the gate; Full spends a bounded grant.
 */
export function buildFixAction(
  input: {
    goal: string;
    title: string;
    rationale: string;
    risk: GovRisk;
    paths: readonly string[];
    diff: string;
    evidence?: string[];
    check?: DevCheckName;
    level: () => ApprovalLevel;
    halted: () => boolean;
    now: () => number;
    ttlMs?: number;
  },
  deps: FixDeps,
): GovAction {
  const gate = new FixGate({
    goal: input.goal,
    payload: input.diff,
    paths: input.paths,
    level: input.level,
    halted: input.halted,
    now: input.now,
    ...(input.ttlMs === undefined ? {} : { ttlMs: input.ttlMs }),
  });
  let backup: string | undefined;
  return {
    kind: "code-change",
    title: input.title,
    rationale: input.rationale,
    risk: input.risk,
    evidence: input.evidence ?? input.paths.map((path) => `file · ${path}`),
    dryRun: async () => {
      const set = writableSet(input.paths);
      if (set.refused.length) {
        const first = set.refused[0]!;
        return { ok: false, detail: `${first.path} is not writable (${first.why})` };
      }
      const spent = gate.spend("check");
      if (!spent.ok) return { ok: false, detail: spent.reason };
      const result = await deps.checkOnCopy(input.diff, input.check ?? "test-fast");
      const note = devCheckAllows(result);
      return { ok: note.forward, detail: result.error ?? note.reason };
    },
    apply: async () => {
      const spent = gate.spend("apply");
      if (!spent.ok) return { ok: false, detail: spent.reason };
      const done = await deps.apply();
      backup = done.backup;
      return {
        ok: done.ok,
        detail: done.detail,
        ...(done.backup ? { checkpoint: done.backup } : {}),
      };
    },
    verify: async () => {
      const spent = gate.spend("verify");
      if (!spent.ok) return { ok: false, detail: spent.reason };
      return deps.verify();
    },
    rollback: async (checkpoint) => {
      const handle = checkpoint ?? backup;
      if (!handle) return { ok: false, detail: "no backup reference to restore" };
      return deps.rollback(handle);
    },
  };
}

/* --------------------------------------------------- read access to one more folder */

const WINDOWS_DRIVE = /^[a-z]:[\\/]/i;
const NEVER_READ_ROOT =
  /(^|[\\/])(\.ssh|\.aws|\.gnupg|\.kube|\.azure|appdata|windows|program files(?: \(x86\))?|programdata|\$recycle\.bin|system volume information|keychains|\.gnome-keyring)([\\/]|$)/i;
const NEVER_READ_POSIX = /^\/(etc|root|proc|sys|dev|boot|var|run|usr|bin|sbin|lib\d*)(\/|$)/i;

/** Why a folder may not be offered as a read root, or null. The kernel checks that it exists and is not too broad. */
export function readRootProblem(folder: string): string | null {
  const path = String(folder ?? "").trim();
  if (!path) return "no folder named";
  if (!WINDOWS_DRIVE.test(path) && !path.startsWith("/")) return "it is not a full path";
  if (/^[\\/]{2}/.test(path)) return "a network share is not a local folder";
  if (NEVER_READ_POSIX.test(path)) return "it holds keys, system files or app secrets";
  if (path.split(/[\\/]/).includes("..")) return "it climbs out of its folder";
  if (/^([a-z]:)?[\\/]*$/i.test(path)) return "a whole drive is too broad";
  if (/^([a-z]:[\\/]users[\\/][^\\/]+|\/home\/[^/]+|\/users\/[^/]+)[\\/]*$/i.test(path))
    return "the whole home folder is too broad";
  if (NEVER_READ_ROOT.test(path)) return "it holds keys, system files or app secrets";
  return null;
}

/** "add the folder D:\Notes to your read roots" (English or Hinglish): the folder, or null when it is not that ask. */
export function parseReadRootAsk(text: string): { folder: string } | null {
  const value = String(text ?? "");
  if (value.length > 400) return null;
  if (
    !/\b(read[- ]?roots?|read access|allow(?:ed)? (?:to )?read|let you read|padh(?:ne)?|padh sakti|access do)\b/i.test(
      value,
    )
  )
    return null;
  if (!/\b(folder|directory|dir|path|read[- ]?roots?)\b/i.test(value)) return null;
  const quoted = /["'`]((?:[a-z]:[\\/]|\/)[^"'`]{2,200})["'`]/i.exec(value);
  const bare = /((?:[a-z]:[\\/]|\/(?:home|users|mnt|srv|opt|data)\/)[^\s"'`,;]{1,200})/i.exec(
    value,
  );
  const raw = (quoted?.[1] ?? bare?.[1] ?? "").replace(/[.)]+$/, "").trim();
  return raw ? { folder: raw } : null;
}

export type ReadRootDeps = {
  get: () => Promise<string[]>;
  set: (folders: string[]) => Promise<{ ok?: boolean; error?: string }>;
};

/**
 * Adding a folder to the read roots as one governance item of kind `system`: always asked at Ask every time and
 * Balanced, applied without a prompt only at the owner's Full dial. Undo puts the old list back.
 */
export function readRootAction(
  folder: string,
  deps: ReadRootDeps,
): GovAction | { refused: string } {
  const problem = readRootProblem(folder);
  if (problem) return { refused: problem };
  return {
    kind: "system",
    title: `Let me read the folder ${folder.slice(0, 80)}`,
    rationale:
      "Adds this folder to the places the read tools may open. Read only: nothing in it is written or sent anywhere.",
    risk: "review",
    evidence: [`read_roots += ${folder.slice(0, 120)}`],
    apply: async () => {
      const before = await deps.get();
      if (before.includes(folder)) return { ok: true, detail: "already readable" };
      const done = await deps.set([...before, folder]);
      return {
        ok: done.ok !== false && !done.error,
        detail: done.error ?? "added to the read roots",
        checkpoint: JSON.stringify(before),
      };
    },
    verify: async () => {
      const now = await deps.get();
      return {
        ok: now.includes(folder),
        detail: now.includes(folder) ? "the folder is listed" : "the folder is not listed",
      };
    },
    rollback: async (checkpoint) => {
      if (checkpoint === undefined) return { ok: false, detail: "no restore point to use" };
      let parsed: unknown;
      try {
        parsed = JSON.parse(checkpoint);
      } catch {
        return { ok: false, detail: "no usable restore point" };
      }
      if (!Array.isArray(parsed)) return { ok: false, detail: "no usable restore point" };
      const before = parsed.map(String);
      const done = await deps.set(before);
      return {
        ok: done.ok !== false && !done.error,
        detail: done.error ?? "previous list restored",
      };
    },
  };
}
