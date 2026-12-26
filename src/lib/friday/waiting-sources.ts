/**
 * The questions only the open window knows: a paused chat action, a terminal command, an install that needs an OK, a
 * package of the Hub, a workflow that stopped, a tool of an outside server, a memory to keep for good, a rule FRIDAY
 * proposed, a message from a paired phone, a spoken task.
 * Loaded with the Tasks page, so the rest of the app does not carry them.
 */
import { brain } from "./brain-engine";
import { identity, type IdentityRule } from "./brain/identity";
import { brainKnowledge } from "./brain/knowledge-base";
import {
  answerWorkflowRun,
  resumeWorkflowRun,
  stopWorkflowRun,
  workflowRunStore,
  type LiveRun,
} from "./brain/workflow-engine";
import {
  cancelPairing,
  channelsSupported,
  knownChannels,
  readChannels,
  releaseWaiting,
  type ChannelsStatus,
} from "./channels";
import {
  mcpPendingReason,
  mcpServersSupported,
  readMcpServers,
  type McpPendingTool,
} from "./connectors";
import { desktopApi } from "./desktop";
import { hub } from "./hub-engine";
import { installer } from "./installer-engine";
import { ops } from "./ops-engine";
import { registerWaitingSource, type WaitingItem } from "./waiting";
import { listVoiceTasks, subscribeVoiceTasks, voiceTaskActions } from "./voice-engine/voice-tasks";

const mustWork = async (answer: Promise<{ ok: boolean; error?: string }>) => {
  const done = await answer;
  if (!done.ok) throw new Error(done.error || "That did not work.");
};

/** A workflow that stopped for the owner; one that only waits for a time is not a question. */
export function waitingOfWorkflows(runs: readonly LiveRun[]): WaitingItem[] {
  return runs.flatMap((run): WaitingItem[] => {
    const place = run.waitingFor;
    if (!place || (place.kind !== "ask" && place.kind !== "approval")) return [];
    const form = place.kind === "ask" && Boolean(place.fields?.length);
    return [
      {
        id: `workflow:${run.runId}`,
        source: "workflow",
        who: `Workflow: ${run.name}`,
        title: place.question || `${run.name} waits for your answer.`,
        risk: "medium",
        at: place.since,
        ...(place.expiresAt ? { endsAt: place.expiresAt } : {}),
        ...(form
          ? {}
          : {
              approve: () =>
                place.kind === "ask"
                  ? mustWork(answerWorkflowRun(run.runId, { answer: true }))
                  : mustWork(resumeWorkflowRun(run.runId)),
            }),
        deny: () =>
          place.kind === "ask"
            ? answerWorkflowRun(run.runId, { declined: true })
            : stopWorkflowRun(run.runId),
        route: "/workflows?section=running",
        routeLabel: form ? "Answer it" : "Open the run",
      },
    ];
  });
}

/** The tools of outside servers: every word of a changed definition is read on its own page before a yes. */
export function waitingOfMcp(rows: readonly McpPendingTool[]): WaitingItem[] {
  return rows.map((row) => ({
    id: `mcp:${row.serverId}:${row.tool}`,
    source: "mcp",
    who: `Outside server: ${row.serverName}`,
    title: `Use the tool “${row.label}” as it is described now`,
    why: mcpPendingReason(row),
    risk: row.kind === "warned" ? "high" : "medium",
    at: null,
    route: "/connectors",
    routeLabel: "Read and decide",
  }));
}

/** Main says that a service, a server or a channel changed. */
const onServicesChanged = (tell: () => void): (() => void) | undefined =>
  (
    desktopApi() as unknown as { onConnectorsChanged?: (cb: () => void) => () => void } | null
  )?.onConnectorsChanged?.(tell);

/** What the main process last said about them; read when the list is watched and whenever a server changes. */
let mcpRows: readonly McpPendingTool[] = [];
function watchMcp(listener: () => void): () => void {
  if (!mcpServersSupported()) return () => undefined;
  let gone = false;
  const read = () =>
    void readMcpServers().then(
      ({ pending }) => {
        if (gone) return;
        mcpRows = pending;
        listener();
      },
      // A server that does not answer keeps what was known; the Connectors page says why.
      () => undefined,
    );
  read();
  const off = onServicesChanged(read);
  return () => {
    gone = true;
    off?.();
  };
}

const SERVICES = { telegram: "Telegram", slack: "Slack", discord: "Discord" } as const;

/** What came from a phone and waits: an answer with private details, an order, and a phone that is being paired. */
export function waitingOfChannels(status: ChannelsStatus | null): WaitingItem[] {
  if (!status) return [];
  const route = "/connectors?section=channels";
  const pairing = status.pairing;
  return [
    ...status.waiting.map((row): WaitingItem => ({
      id: `channels:${row.code}`,
      source: "channels",
      who: `${SERVICES[row.channel]}: ${row.name}`,
      title: row.kind === "order" ? `Do what ${row.name} wrote` : `Send this answer to ${row.name}`,
      why:
        row.kind === "order"
          ? "An order from a phone runs only after your yes to its exact words."
          : "It holds private details, so it was not sent.",
      changes: [row.text],
      risk: "medium",
      at: null,
      endsAt: row.expiresAt,
      approve: () => mustWork(releaseWaiting(row.code, true)),
      deny: () => mustWork(releaseWaiting(row.code, false)),
      route,
      routeLabel: "Channels",
    })),
    // The code is typed on the phone itself, so there is no yes to press here.
    ...(pairing
      ? [
          {
            id: `channels:pairing:${pairing.channel}`,
            source: "channels",
            who: SERVICES[pairing.channel],
            title: `Pair a phone with ${SERVICES[pairing.channel]}`,
            why: `Send the code ${pairing.code} to FRIDAY from that phone${pairing.role === "guest" ? ". It joins as a guest" : ""}.`,
            risk: "low" as const,
            at: null,
            endsAt: pairing.expiresAt,
            deny: () => mustWork(cancelPairing()),
            route,
            routeLabel: "Channels",
          },
        ]
      : []),
  ];
}

function watchChannels(listener: () => void): () => void {
  if (!channelsSupported()) return () => undefined;
  let gone = false;
  const read = () =>
    void readChannels().then(
      () => {
        if (!gone) listener();
      },
      // Main did not answer: what was known stays, and the Channels tab says why.
      () => undefined,
    );
  read();
  const off = onServicesChanged(read);
  return () => {
    gone = true;
    off?.();
  };
}

/** Rules FRIDAY proposed after a correction. None of them counts before the owner's yes. */
export function waitingOfRules(rules: readonly IdentityRule[]): WaitingItem[] {
  return rules
    .filter((rule) => !rule.approved)
    .map((rule) => ({
      id: `rule:${rule.id}`,
      source: "rules",
      who: "Rule book",
      title: `New rule: ${rule.text.length > 90 ? `${rule.text.slice(0, 89)}…` : rule.text}`,
      why: "FRIDAY proposed it after you corrected her.",
      changes: [rule.text],
      risk: "low",
      at: rule.createdAt,
      approve: () => identity.approveRule(rule.id),
      deny: () => identity.removeRule(rule.id),
      route: `/brain?section=rules&item=${encodeURIComponent(rule.id)}`,
      routeLabel: "Rules",
    }));
}

const APPROVAL_TOOL = /^([\w-]+)[./]/;

/** Puts them all in the one list. The answer takes them out. */
export function registerWindowSources(): () => void {
  const offs = [
    registerWaitingSource({
      key: "chat",
      label: "Chat",
      read: () => {
        const ask = brain.getSnapshot().approval;
        return ask
          ? [
              {
                id: `chat:${ask.runId}`,
                source: "chat",
                who: "Chat",
                title: ask.reason,
                why: `Uses ${ask.tool.replace(APPROVAL_TOOL, "$1: ")}`,
                risk: ask.risk === "exec" ? "high" : "medium",
                at: ask.at ?? null,
                approve: () => brain.approve(true),
                deny: () => brain.approve(false),
                route: "/",
                routeLabel: "Open chat",
              },
            ]
          : [];
      },
      subscribe: brain.subscribe,
    }),
    registerWaitingSource({
      key: "terminal",
      label: "Terminal",
      read: () => {
        const ask = ops.getSnapshot().pendingCommand;
        return ask
          ? [
              {
                id: `terminal:${ask.id}`,
                source: "terminal",
                who: "Terminal",
                title: `Run ${ask.command}`,
                why: `In ${ask.cwd}`,
                risk: ask.risk === "exec" ? "high" : "medium",
                at: null,
                approve: () => ops.resolveCommand(true),
                deny: () => ops.resolveCommand(false),
                route: "/terminal",
                routeLabel: "Terminal",
              },
            ]
          : [];
      },
      subscribe: ops.subscribe,
    }),
    registerWaitingSource({
      key: "install",
      label: "Installs",
      read: () =>
        installer
          .getSnapshot()
          .jobs.filter((job) => job.phase === "Needs OK")
          .map((job) => ({
            id: `install:${job.id}`,
            source: "install",
            who: "Install Manager",
            title: `${job.action.charAt(0).toUpperCase()}${job.action.slice(1)} ${job.pkg}`,
            ...(job.reason || job.detail ? { why: job.reason || job.detail } : {}),
            risk: "medium" as const,
            at: job.startedAt ?? null,
            approve: () => installer.approve(job.id),
            deny: () => installer.decline(job.id),
            route: "/install-manager?section=queue",
            routeLabel: "Install Manager",
          })),
      subscribe: installer.subscribe,
    }),
    registerWaitingSource({
      key: "hub",
      label: "Hub",
      read: () =>
        hub
          .getSnapshot()
          .resources.filter((row) => row.status === "awaiting-approval")
          .map((row) => ({
            id: `hub:${row.id}`,
            source: "hub",
            who: "Friday Hub",
            title: `Install ${row.name}`,
            why: `From ${row.origin}`,
            changes: row.plan.map((part) => `${part.dir}: ${part.files} files`),
            risk: "medium" as const,
            at: row.at,
            approve: () => hub.approve(row.id),
            deny: () => hub.remove(row.id),
            route: "/hub",
            routeLabel: "Friday Hub",
          })),
      subscribe: hub.subscribe,
    }),
    registerWaitingSource({
      key: "workflow",
      label: "Workflows",
      read: () => waitingOfWorkflows(workflowRunStore.get().waiting),
      subscribe: workflowRunStore.subscribe,
    }),
    registerWaitingSource({
      key: "mcp",
      label: "Outside servers",
      read: () => waitingOfMcp(mcpRows),
      subscribe: watchMcp,
    }),
    registerWaitingSource({
      key: "memory",
      label: "Memory",
      read: () =>
        brainKnowledge.getSnapshot().consent.map((ask) => ({
          id: `memory:${ask.id}`,
          source: "memory",
          who: "Memory",
          title: `Remember for good: ${ask.title}`,
          why: ask.reason,
          changes: [ask.body],
          risk: "low" as const,
          at: ask.at,
          approve: () => brainKnowledge.decideConsent(ask.id, true),
          deny: () => brainKnowledge.decideConsent(ask.id, false),
          route: "/brain?section=knowledge",
          routeLabel: "Brain",
        })),
      subscribe: brainKnowledge.subscribe,
    }),
    registerWaitingSource({
      key: "rules",
      label: "Rules",
      read: () => waitingOfRules(identity.getSnapshot().rules),
      subscribe: identity.subscribe,
    }),
    registerWaitingSource({
      key: "channels",
      label: "Phones",
      read: () => waitingOfChannels(knownChannels()),
      subscribe: watchChannels,
    }),
    registerWaitingSource({
      key: "voice",
      label: "Voice",
      read: () =>
        listVoiceTasks()
          .filter((task) => task.state === "WAITING_FOR_APPROVAL")
          .map((task) => ({
            id: `voice:${task.id}`,
            source: "voice",
            who: "A spoken task",
            title: task.label,
            risk: "medium" as const,
            at: task.updatedAt,
            approve: () => voiceTaskActions.approve(task.id, true),
            deny: () => voiceTaskActions.approve(task.id, false),
          })),
      subscribe: subscribeVoiceTasks,
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}
