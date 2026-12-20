/** Small shared pieces of the Updates section: types, time and the plain names of the pipeline states. */
import {
  effectiveConnectionTest,
  repoSlug,
  sessionOffline,
  type GithubCheck,
  type GithubConfig,
  type GithubConnection,
  type GithubTest,
  type UpdateDownloadProgress,
} from "@/lib/friday/github-updates";
import type { RootStatus } from "@/lib/friday/root-update";
import type { UpdatePhase } from "@/lib/friday/update-store";

export type PipelineState =
  "idle" | "checking" | "downloading" | "installing" | "ready-to-restart" | "failed";

/** Where a list of the page is: nothing asked yet, on its way, read, or failed (with the reason). */
export type ListLoad = "idle" | "loading" | "ready" | "error";

export type ConfigPatch = Partial<GithubConfig> & {
  token?: string | null;
  updateToken?: string | null;
};

export type Tone = "muted" | "accent" | "primary" | "warning";

/**
 * A save that changes nothing main has not already confirmed: no token in it, and every field equal to the saved one
 * (the repository compared as owner/name, so a pasted URL of the same repository is the same). Such a save is not
 * sent: each real change of the source re-tests the connection against GitHub's anonymous budget.
 */
export function unchangedPatch(patch: ConfigPatch, saved: GithubConfig): boolean {
  if (patch.token !== undefined || patch.updateToken !== undefined) return false;
  const keys = Object.keys(patch) as (keyof GithubConfig)[];
  if (!keys.length) return true;
  return keys.every((key) => {
    const next = patch[key];
    const was = saved[key];
    if (key === "repo") return repoSlug(next as string) === repoSlug(was as string);
    if (key === "branch") return String(next ?? "").trim() === String(was ?? "").trim();
    return next === was;
  });
}

/**
 * The commit this FRIDAY folder is really on: Git HEAD of a checkout, else the commit `npm run update:root` or the
 * in-app folder update recorded (with the build id the EXE was built as), else the installed release ref. appliedRef
 * alone is shared with the release channel (a tag after an installer update), so it is the last resort.
 */
export function installedSourceRef(input: {
  config: Pick<GithubConfig, "appliedRef">;
  check?: Pick<GithubCheck, "folder"> | null;
  rootStatus?: Pick<RootStatus, "head" | "record"> | null;
}): string {
  const record = input.rootStatus?.record;
  const commit =
    input.rootStatus?.head ||
    record?.sourceCommit ||
    input.check?.folder?.folderCommit ||
    input.config.appliedRef ||
    "";
  if (!commit) return "";
  const build = record?.buildId && record.builtCommit === commit ? ` · build ${record.buildId}` : "";
  return `${commit.slice(0, 12)}${build}`;
}

/** GitHub's API limit is still used up (the github.com pages answer meanwhile). */
export const rateLimitActive = (until: number | null | undefined, now = Date.now()): boolean =>
  Boolean(until && until > now);

/** The official repository is the one set: the saved owner/name equals it (an empty field follows it by default). */
export const isOfficialRepo = (repo: string | null | undefined, official: string): boolean =>
  repoSlug(repo) === repoSlug(official);

export const when = (ms?: number | null) =>
  ms
    ? new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    : "never";

/** "3 min ago", "in 2 h": the same moment the absolute time names, for the summary. */
export const relativeTime = (ms?: number | null, now = Date.now()): string => {
  if (!ms) return "never";
  const diff = Math.round((ms - now) / 1000);
  const abs = Math.abs(diff);
  const unit = abs < 90 ? `${abs} s` : abs < 5400 ? `${Math.round(abs / 60)} min` : abs < 129600 ? `${Math.round(abs / 3600)} h` : `${Math.round(abs / 86400)} d`;
  return diff >= 0 ? `in ${unit}` : `${unit} ago`;
};

/** A readable name for the pipeline state (the raw word was shown before). */
export const pipelineLabel = (state: PipelineState): string =>
  ({
    idle: "Ready",
    checking: "Checking",
    downloading: "Downloading",
    installing: "Installing",
    "ready-to-restart": "Restart to finish",
    failed: "Needs attention",
  })[state];

export const pipelineTone = (state: PipelineState): Tone =>
  state === "failed"
    ? "warning"
    : state === "ready-to-restart" || state === "installing" || state === "downloading"
      ? "accent"
      : state === "checking"
        ? "primary"
        : "muted";

/** What the repository answered, in the words the Private repository tab uses (decided by status, never by wording). */
export type AccessKind =
  | "unknown"
  | "public-no-token"
  | "public-with-token"
  | "private-token-ok"
  | "private-no-token"
  | "token-rejected"
  | "token-expired"
  | "token-scope-insufficient"
  | "rate-limited";

export type AccessInput = {
  hasUpdateToken: boolean;
  testOk?: boolean | undefined;
  testStatus?: number | undefined;
  isPrivate?: boolean | undefined;
  authenticated?: boolean | undefined;
  tokenExpiresAt?: number | string | undefined;
  checkStatus?: number | undefined;
  rateLimitedUntil?: number | undefined;
  sessionState?: string | undefined;
  now?: number;
};

export function classifyAccess(input: AccessInput): AccessKind {
  const now = input.now ?? Date.now();
  if (input.hasUpdateToken && input.tokenExpiresAt) {
    const at = typeof input.tokenExpiresAt === "number" ? input.tokenExpiresAt : Date.parse(input.tokenExpiresAt);
    if (Number.isFinite(at) && at < now) return "token-expired";
  }
  if (input.testOk) {
    if (input.isPrivate) return input.authenticated ? "private-token-ok" : "private-no-token";
    return input.authenticated ? "public-with-token" : "public-no-token";
  }
  const status = input.testStatus ?? input.checkStatus;
  if (input.rateLimitedUntil && input.rateLimitedUntil > now) return "rate-limited";
  if (status === 401 || input.sessionState === "auth-failed" || input.sessionState === "reauth-required")
    return "token-rejected";
  if (status === 404) return input.hasUpdateToken ? "token-scope-insufficient" : "private-no-token";
  if (status === 429) return "rate-limited";
  if (status === 403) return input.hasUpdateToken ? "token-scope-insufficient" : "rate-limited";
  return "unknown";
}

/**
 * What the page shows about the connection, from one source: this page's newest test, else the test the session was
 * set from (startup, a save, another window), so the CONNECTED chip and the access pill never disagree. Offline is the
 * network only; a used-up API limit is "rate-limited" with the time it comes back.
 */
export function connectionView(input: {
  connection: GithubTest | null;
  session: GithubConnection;
  check: GithubCheck | null;
  hasUpdateToken: boolean;
  online: boolean;
}) {
  const { session, check } = input;
  const tested = effectiveConnectionTest(input.connection, session);
  const rateLimitedUntil =
    check?.rateLimitedUntil ?? tested?.rateLimitedUntil ?? session.rateLimitedUntil;
  const access = classifyAccess({
    hasUpdateToken: input.hasUpdateToken,
    testOk: tested?.ok,
    testStatus: tested?.status,
    isPrivate: tested?.private,
    authenticated: tested?.authenticated,
    tokenExpiresAt: tested?.tokenExpiresAt,
    checkStatus: check && !check.ok ? check.status : undefined,
    rateLimitedUntil,
    sessionState: session.state,
  });
  const sessionTone: Tone =
    session.state === "connected"
      ? "primary"
      : session.state === "auth-failed" || session.state === "reauth-required"
        ? "warning"
        : session.state === "offline" || session.state === "rate-limited"
          ? "accent"
          : "muted";
  return {
    offline: sessionOffline(session, input.online),
    tested,
    rateLimitedUntil,
    // The session's limit state ends at its reset time (no reconnect is needed to stop saying so).
    rateLimited:
      (session.state === "rate-limited" &&
        (!session.rateLimitedUntil || rateLimitActive(session.rateLimitedUntil))) ||
      access === "rate-limited",
    access,
    sessionTone,
  };
}

export const ACCESS_TEXT: Record<AccessKind, { title: string; hint: string; tone: Tone }> = {
  unknown: {
    title: "Not tested yet",
    hint: "Press Test connection. A public repository needs no token at all.",
    tone: "muted",
  },
  "public-no-token": {
    title: "Public repository - no token needed",
    hint: "FRIDAY reads releases and files anonymously. If GitHub's anonymous limit is used up she reads the github.com pages instead.",
    tone: "primary",
  },
  "public-with-token": {
    title: "Public repository - a token is saved but not needed",
    hint: "The token only raises GitHub's request limit. You can clear it; updates keep working without it.",
    tone: "primary",
  },
  "private-token-ok": {
    title: "Private repository - your read-only token works",
    hint: "The token stays encrypted on this PC (Electron safeStorage) and is sent only to api.github.com.",
    tone: "primary",
  },
  "private-no-token": {
    title: "A private repository answers 404 without a token",
    hint: "Check the name. If it is private, add a read-only token (fine-grained, Contents: Read-only), then test again.",
    tone: "warning",
  },
  "token-rejected": {
    title: "GitHub rejected the token (401)",
    hint: "The token is wrong, revoked or expired. Create a new read-only token and use Change token.",
    tone: "warning",
  },
  "token-expired": {
    title: "The saved token has expired",
    hint: "Create a new read-only token on GitHub and use Change token.",
    tone: "warning",
  },
  "token-scope-insufficient": {
    title: "The token cannot read this repository",
    hint: "Give the fine-grained token access to this repository with Contents: Read-only, then test again.",
    tone: "warning",
  },
  "rate-limited": {
    title: "GitHub's request limit is used up",
    hint: "This is not a token problem on a public repository. FRIDAY reads the github.com pages instead and the limit comes back by itself.",
    tone: "accent",
  },
};

const clock = (ms?: number) =>
  ms ? new Date(ms).toLocaleTimeString(undefined, { timeStyle: "short" }) : "";

/** Which road answered the last check, in words. `at` is the moment of that check (a limit is judged against it). */
export function foundBy(
  check: { source?: string; viaWeb?: boolean; rateLimitedUntil?: number; at?: number } | null,
) {
  if (!check) return "not checked yet";
  if (check.viaWeb || check.source === "github-web") {
    return check.rateLimitedUntil && check.rateLimitedUntil > (check.at ?? 0)
      ? `github.com pages (the API limit is used up until ${clock(check.rateLimitedUntil)})`
      : "github.com pages (the API did not answer)";
  }
  return "GitHub API";
}

/** The folders the update never changes (the engine's protected areas), in the owner's words. */
export const KEPT_FOLDERS = [
  "chats (conversations)",
  "memory and brain data",
  "database",
  "projects and workspace",
  "preferences and settings (config, .env)",
  "your skills, agents, plugins, modules and workflows",
  "models, voices, installations, downloads",
] as const;

export const UPDATE_STAGES = [
  "Download",
  "Verify SHA-256",
  "Back up data",
  "Install",
  "Relaunch and health check",
] as const;

/** Which stage the store's phase is in (-1 = none yet). */
export function stageOf(phase: UpdatePhase): number {
  switch (phase) {
    case "downloading":
      return 0;
    case "verifying":
      return 1;
    case "backing-up":
      return 2;
    case "handing-over":
    case "closing":
    case "extracting":
    case "swapping":
    case "journaling":
      return 3;
    default:
      return -1;
  }
}

export function sourceLine(progress: UpdateDownloadProgress): string {
  const parts: string[] = [];
  if (progress.source) parts.push(`from ${progress.source}`);
  if (progress.switchedFrom) parts.push(`switched from ${progress.switchedFrom}`);
  if (progress.segments && progress.segments > 1)
    parts.push(`${progress.connections ?? progress.segments} of ${progress.segments} pieces at once`);
  if (progress.attempt && progress.attempts && progress.attempts > 1)
    parts.push(`attempt ${progress.attempt} of ${progress.attempts}`);
  return parts.join(" · ");
}

