/**
 * FRIDAY · failure recovery.
 *
 * Classifies a fault and says what the existing path should do. A spoken yes
 * still expires on its own clock. Offline work stays on chat, tasks, memory,
 * and a local model.
 */

import { revokeWatch, type WatchSession } from "./flow-graph";
import {
  PLUGIN_SENSE_IDS,
  PLUGIN_SENSE_TOGGLE,
  SENSE_IDS,
  SENSE_TOGGLE,
  stopAllPatch,
} from "./senses";

export const STARTUP_BUDGET_MS = 8_000;
export const IDLE_CPU_PERCENT = 1;

export type FailureKind =
  | "kernel-crash"
  | "provider-outage"
  | "network-down"
  | "timeout"
  | "auth"
  | "tls"
  | "context-length"
  | "disk-full"
  | "permission-denied"
  | "clock-jump"
  | "corrupt-state"
  | "interrupted-write"
  | "other";

export type Recovery = {
  action: "resume" | "retry" | "fallback" | "stop" | "expire" | "restore";
  reason: string;
  /** How long to wait before the retry, with jitter, when the action is "retry". */
  delayMs?: number;
};

const PROVIDER =
  /\b429\b|\b50[0234]\b|\b529\b|rate limit|too many requests|provider (?:outage|unavailable|error)|service unavailable|bad gateway|gateway timeout|overloaded|capacity/i;
const NETWORK =
  /econnrefused|enotfound|econnreset|enetunreach|eai_again|ehostunreach|enetdown|epipe|econnaborted|getaddrinfo|fetch failed|failed to fetch|network request failed|network is unreachable|socket hang up|other side closed|\boffline\b|no internet|dns/i;
const TIMEOUT = /etimedout|timed out|timeout|deadline exceeded|\b408\b/i;
const AUTH =
  /\b40[13]\b|unauthori[sz]ed|invalid[_ ]api[_ ]key|incorrect api key|api key (?:rejected|invalid)|forbidden|authentication failed|\b407\b|proxy authentication/i;
const TLS =
  /unable to verify the first certificate|self[- ]signed certificate|cert_has_expired|certificate has expired|certificate is not yet valid|unable_to_get_issuer_cert|err_cert|ssl routines|ssl_error|tlsv1 alert|altnames/i;
// Ollama: "the prompt is longer than the context length ..."; llama.cpp (FRIDAY Core): "request (N tokens) exceeds the
// available context size (M tokens)" and "input (N tokens) is larger than the max context size".
const CONTEXT =
  /context[_ ]length|context window|context size|maximum context|exceeds the available context|larger than the max context|prompt is longer than the context|too many tokens|\b413\b|payload too large|request entity too large/i;
const DISK = /enospc|disk full|no space left/i;
const DENIED = /eacces|eperm|permission denied|access is denied/i;
const CLOCK = /clock jump|time jump|clock skew/i;
const CORRUPT = /corrupt|malformed json|unexpected token/i;
const INTERRUPT = /interrupted write|partial write/i;
const CRASH = /kernel crash|kernel restart|process crash/i;

export function classifyFailure(message: string, code = ""): FailureKind {
  const text = `${code} ${message}`;
  // The more specific cause first: a certificate error also contains "network" words, a timeout can say "gateway".
  if (TLS.test(text)) return "tls";
  if (CONTEXT.test(text)) return "context-length";
  if (AUTH.test(text)) return "auth";
  if (TIMEOUT.test(text)) return "timeout";
  if (PROVIDER.test(text)) return "provider-outage";
  if (NETWORK.test(text)) return "network-down";
  if (DISK.test(text)) return "disk-full";
  if (DENIED.test(text)) return "permission-denied";
  if (CLOCK.test(text)) return "clock-jump";
  if (CORRUPT.test(text)) return "corrupt-state";
  if (INTERRUPT.test(text)) return "interrupted-write";
  if (CRASH.test(text)) return "kernel-crash";
  return "other";
}

export type FailureDomain =
  "model" | "tool" | "browser" | "device" | "network" | "task" | "artifact" | "other";

const DOMAIN_MODEL = /\b(model|provider|429|quota)\b/i;
const DOMAIN_BROWSER = /\b(browser|page|dom|redirect)\b/i;
const DOMAIN_DEVICE = /\b(microphone|camera|device|audio)\b/i;
const DOMAIN_NETWORK =
  /\b(network|offline|econnrefused|econnreset|enotfound|etimedout|eai_again|timeout|timed out|dns|socket hang up|fetch failed|certificate|tls|ssl)\b/i;
const DOMAIN_ARTIFACT = /\b(artifact|checksum|mime)\b/i;
const DOMAIN_TOOL = /\b(tool|runner)\b/i;
const DOMAIN_TASK = /\b(task|graph|checkpoint)\b/i;

/** One domain for model, tool, browser, device, network, task, and artifact faults. */
export function failureDomain(message: string, code = ""): FailureDomain {
  const text = `${code} ${message}`;
  if (DOMAIN_BROWSER.test(text)) return "browser";
  if (DOMAIN_DEVICE.test(text)) return "device";
  if (DOMAIN_NETWORK.test(text)) return "network";
  if (DOMAIN_ARTIFACT.test(text)) return "artifact";
  if (DOMAIN_MODEL.test(text)) return "model";
  if (DOMAIN_TOOL.test(text)) return "tool";
  if (DOMAIN_TASK.test(text)) return "task";
  return "other";
}

/**
 * How long to wait before retry number `attempt` (0 first): one second doubling to fifteen, then up to a fifth more or
 * less so many retries do not land together. `random` is injectable so a test can pin it.
 */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(15_000, 1_000 * 2 ** Math.max(0, Math.floor(attempt)));
  return Math.round(base * (0.8 + random() * 0.4));
}

/** What to do next. A provider fault retries with a wait and falls back after; a fault no retry can fix does not loop. */
export function recoverFailure(
  kind: FailureKind,
  attempts = 0,
  random: () => number = Math.random,
): Recovery {
  if (kind === "network-down") {
    if (attempts < 3)
      return {
        action: "retry",
        reason: "the connection dropped — retry with a short wait",
        delayMs: backoffMs(attempts, random),
      };
    return {
      action: "fallback",
      reason: "still no connection — use a local model and the offline flows until it returns",
    };
  }
  if (kind === "timeout") {
    if (attempts < 1)
      return {
        action: "retry",
        reason: "no answer in time — one retry",
        delayMs: backoffMs(attempts, random),
      };
    return {
      action: "fallback",
      reason: "timed out twice — try a faster model instead of waiting",
    };
  }
  if (kind === "auth") {
    return {
      action: "fallback",
      reason:
        "the key was rejected, and a retry cannot fix it — another provider is tried; fix the key in Models",
    };
  }
  if (kind === "tls") {
    return {
      action: "stop",
      reason:
        "the secure connection could not be verified — check the PC clock and any HTTPS-inspecting proxy; local models still work",
    };
  }
  if (kind === "context-length") {
    return {
      action: "fallback",
      reason: "too much for this model — a shorter context is tried first",
    };
  }
  if (kind === "kernel-crash") {
    return { action: "resume", reason: "the checkpoint stays interrupted until the run continues" };
  }
  if (kind === "provider-outage") {
    if (attempts < 2)
      return {
        action: "retry",
        reason: "transient provider failure — a bounded retry after a wait",
        delayMs: backoffMs(attempts, random),
      };
    return { action: "fallback", reason: "already retried — fall back instead of looping" };
  }
  if (kind === "disk-full" || kind === "permission-denied") {
    return { action: "stop", reason: "the write did not land and the previous file stays" };
  }
  if (kind === "clock-jump") {
    return { action: "expire", reason: "a jumped clock does not extend a spoken yes" };
  }
  if (kind === "corrupt-state" || kind === "interrupted-write") {
    return { action: "restore", reason: "the backup written before the change is copied back" };
  }
  return { action: "fallback", reason: "use the existing safer path" };
}

/** Elapsed time from an injected clock. A backward jump is not inside the budget. */
export function startupWithin(
  start: number,
  ready: number,
  budget = STARTUP_BUDGET_MS,
): { ok: boolean; elapsed: number } {
  const elapsed = ready - start;
  return { ok: elapsed >= 0 && elapsed <= budget, elapsed };
}

/** Peak of injected samples. The live process was not measured. */
export function idleWithin(
  samples: number[],
  budget = IDLE_CPU_PERCENT,
): { ok: boolean; peak: number } {
  const peak = samples.reduce((max, sample) => Math.max(max, sample), 0);
  return { ok: samples.length > 0 && samples.every((sample) => sample <= budget), peak };
}

/**
 * Chat, tasks, and memory stay available without a network.
 * A cloud call stays closed while offline. A local model is used only when one is present.
 */
export function offlineFlows(input: {
  online: boolean;
  hasLocalModel: boolean;
  localStt?: boolean;
  offlineTts?: boolean;
}): {
  chat: true;
  tasks: true;
  memory: true;
  localModel: boolean;
  localStt: boolean;
  offlineTts: boolean;
  cloud: boolean;
  status: string;
} {
  const localStt = input.localStt !== false;
  const offlineTts = input.offlineTts !== false;
  const status = input.online
    ? "online"
    : localStt && offlineTts
      ? "offline — local chat, memory, tasks, and on-device voice stay available"
      : "offline — a local speech piece is missing";
  return {
    chat: true,
    tasks: true,
    memory: true,
    localModel: input.hasLocalModel,
    localStt,
    offlineTts,
    cloud: input.online,
    status,
  };
}

export function voiceBudgets(input: {
  listenMs: number;
  audioMs: number;
  idleCpu: number[];
  memoryMb: number[];
}): { id: string; ok: boolean }[] {
  const newest = input.memoryMb[input.memoryMb.length - 1];
  const oldest = input.memoryMb[0];
  const growth =
    input.memoryMb.length > 1 && newest !== undefined && oldest !== undefined ? newest - oldest : 0;
  const idle = input.idleCpu.length ? Math.max(...input.idleCpu) : 0;
  return [
    { id: "first-listen", ok: input.listenMs <= 45000 },
    { id: "first-audio", ok: input.audioMs <= 1500 },
    { id: "idle-cpu", ok: idle <= 2 },
    { id: "memory", ok: growth <= 64 },
  ];
}

export type WaveCheck = {
  id: string;
  label: string;
  group: string;
  status: "Ready" | "Missing" | "Warning";
  detail: string;
  fix: string;
  fixable: boolean;
  optional?: boolean;
};

export type WaveSnapshot = {
  toggles?: Record<string, boolean | undefined>;
  consent?: boolean;
  playbookEnabled?: boolean;
  speakerPresent?: boolean;
};

function senseIsOn(toggles: Record<string, boolean | undefined> | undefined): boolean {
  const flags = toggles ?? {};
  return (
    SENSE_IDS.some((id) => flags[SENSE_TOGGLE[id]] === true) ||
    PLUGIN_SENSE_IDS.some((id) => flags[PLUGIN_SENSE_TOGGLE[id]] === true)
  );
}

/** Rows for senses, watching, the page agent, playbooks, and the speaker file. */
export function waveCapabilityChecks(input: WaveSnapshot = {}): WaveCheck[] {
  const sensesOn = senseIsOn(input.toggles);
  const consent = input.consent === true;
  const playbookOn = input.playbookEnabled === true;
  const speaker = input.speakerPresent === true;
  return [
    {
      id: "sense:watching",
      label: "Owner senses",
      group: "Desktop",
      status: sensesOn ? "Warning" : "Ready",
      detail: sensesOn
        ? "One or more senses are on. Repair turns them all off. The live Windows hook was not read here."
        : "Every sense is off. The live Windows hook was not read here.",
      fix: "Turn every sense off.",
      fixable: sensesOn,
    },
    {
      id: "watch:learn",
      label: "Learn by watching",
      group: "Desktop",
      status: consent ? "Warning" : "Ready",
      detail: consent
        ? "A recording is open. Repair clears consent and drops the steps."
        : "No recording is open in this check. A password step is omitted.",
      fix: "Clear the recording consent.",
      fixable: consent,
    },
    {
      id: "browser:page",
      label: "Browser page agent",
      group: "Desktop",
      // Nothing is wrong: the agent waits for a task. Its limits are facts,
      // not a fault, so this row is not a standing warning.
      status: "Ready",
      detail:
        "Waits for a task; this scan did not drive a page. A host off the allow list, a login, a payment, and a captcha stay a handoff. Repair does not edit the allow list.",
      fix: "Keep the allow list as you set it.",
      fixable: false,
    },
    {
      id: "playbook:daily",
      label: "Daily desk playbooks",
      group: "Desktop",
      status: playbookOn ? "Warning" : "Ready",
      detail: playbookOn
        ? "The daily pack is enabled. Repair keeps it disabled. A send still waits, and nothing deletes."
        : "The daily pack stays disabled. A send still waits, and nothing deletes.",
      fix: "Leave the daily pack disabled.",
      fixable: playbookOn,
    },
    {
      id: "speaker:ecapa",
      label: "Speaker match file",
      group: "Voice",
      status: speaker ? "Ready" : "Missing",
      detail: speaker
        ? "A speaker file is present. A match still does not execute. This check did not score a voice."
        : "The WeSpeaker ECAPA-TDNN512-LM speaker model is CC-BY-4.0, not bundled, and was not downloaded here. A missing file is not a match.",
      fix: "Install the optional speaker model or place a speaker file on this PC when you choose to. FRIDAY does not fetch it on its own.",
      fixable: false,
      // Speaker match is an opt-in extra; a match never approves anything.
      optional: true,
    },
  ];
}

export type WaveRepair = {
  ok: boolean;
  kind: "auto-fixed" | "needs-owner";
  reason: string;
  patch: Record<string, boolean>;
  session: WatchSession | null;
  playbookEnabled: boolean | null;
};

/** Repair that stays on this PC. A speaker file and a page allow list stay with the owner. */
export function repairWaveCapability(id: string, session?: WatchSession): WaveRepair {
  if (id === "sense:watching") {
    return {
      ok: true,
      kind: "auto-fixed",
      reason: "every sense is off",
      patch: stopAllPatch(),
      session: null,
      playbookEnabled: null,
    };
  }
  if (id === "watch:learn") {
    const cleared = revokeWatch(session ?? { consent: true, steps: [] });
    return {
      ok: true,
      kind: "auto-fixed",
      reason: "consent cleared",
      patch: {},
      session: cleared,
      playbookEnabled: null,
    };
  }
  if (id === "playbook:daily") {
    return {
      ok: true,
      kind: "auto-fixed",
      reason: "the pack stays disabled",
      patch: {},
      session: null,
      playbookEnabled: false,
    };
  }
  return {
    ok: false,
    kind: "needs-owner",
    reason: "this check needs the owner",
    patch: {},
    session: null,
    playbookEnabled: null,
  };
}
