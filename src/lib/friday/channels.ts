/**
 * FRIDAY · channels (window side): talking with FRIDAY from Telegram, Slack or Discord.
 *
 * Who may write, the codes, the limits and what may leave the PC are decided in the main process
 * (electron/channels.cjs). This file asks it and shows its state; channels-host.ts, loaded with the first message, is
 * what answers one. Nothing here opens a connection.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { deferEffect } from "./defer-effect";
import { desktopApi, isDesktopApp } from "./desktop";

export type ChannelId = "telegram" | "slack" | "discord";
export type ChannelState = "off" | "stopped" | "connecting" | "live" | "waiting" | "error";

export type ChannelPerson = {
  id: string;
  name: string;
  /** `me`: the owner's own phone. A guest only asks questions. */
  role: "me" | "guest";
  /** The chat FRIDAY answers in. */
  chat: string;
  pairedAt: number;
  lastAt: number;
  paused: boolean;
  approvals: boolean;
  reminders: boolean;
  orders: boolean;
};

export type ChannelRow = {
  id: ChannelId;
  name: string;
  /** The steps to set it up, in order. */
  how: string[];
  connected: boolean;
  account: string;
  /** Secret fields it still needs under Services. */
  missing: string[];
  on: boolean;
  state: ChannelState;
  detail: string;
  since: number;
  people: ChannelPerson[];
  /** Messages of people who are not paired; they are not kept and not answered. */
  ignored: number;
};

export type ChannelPairing = {
  channel: ChannelId;
  code: string;
  role: "me" | "guest";
  name: string;
  expiresAt: number;
};

/** An answer with private details, or an order, that waits for the owner's yes. */
export type ChannelWaiting = {
  code: string;
  kind: "answer" | "order";
  channel: ChannelId;
  name: string;
  text: string;
  expiresAt: number;
};

export type ChannelsStatus = {
  ok: boolean;
  error?: string;
  halted: boolean;
  channels: ChannelRow[];
  impossible: { id: string; name: string; reason: string }[];
  pairing: ChannelPairing | null;
  waiting: ChannelWaiting[];
};

/** What main tells the window. */
export type ChannelEvent =
  | {
      type: "message" | "order";
      key: string;
      channel: ChannelId;
      service: string;
      name: string;
      role: "me" | "guest";
      text: string;
    }
  | { type: "decide"; ref: string; allow: boolean; channel: ChannelId; person: string }
  | { type: "stop" | "paired" | "held"; channel: ChannelId; name: string };

export type ChannelsAnswer = { ok: boolean; error?: string } & Record<string, unknown>;

type Bridge = {
  channels?: (payload: Record<string, unknown>) => Promise<unknown>;
  onChannelEvent?: (cb: (event: ChannelEvent) => void) => () => void;
  onConnectorsChanged?: (cb: (info: unknown) => void) => () => void;
};

const bridge = () => desktopApi() as unknown as Bridge | null;

export const channelsSupported = () => isDesktopApp() && Boolean(bridge()?.channels);

const NO_ANSWER = "The desktop app did not answer.";

/** One request to main. Never throws: a failure is an answer with its reason. */
export async function askChannels(payload: Record<string, unknown>): Promise<ChannelsAnswer> {
  try {
    const answer = (await bridge()?.channels?.(payload)) as ChannelsAnswer | undefined;
    return answer ?? { ok: false, error: NO_ANSWER };
  } catch (error) {
    return { ok: false, error: (error as Error)?.message || NO_ANSWER };
  }
}

/** The last state read, for what cannot wait: self-knowledge and the backup file. */
let last: ChannelsStatus | null = null;
export const knownChannels = (): ChannelsStatus | null => last;

export const readChannels = async (): Promise<ChannelsStatus> => {
  const answer = await askChannels({ action: "status" });
  if (!answer.ok) throw new Error(answer.error || NO_ANSWER);
  last = answer as unknown as ChannelsStatus;
  return last;
};

/** Who is paired and which channels are on, for the backup file. Never a key. */
export const savedChannels = () =>
  Object.fromEntries(
    (last?.channels ?? [])
      .filter((row) => row.people.length)
      .map((row) => [row.id, { on: row.on, people: row.people }]),
  );

/** Brings paired people back from a backup file, each paused until the owner looked at the list. How many are read. */
export function restoreChannels(value: unknown): number {
  if (!value || typeof value !== "object") return 0;
  const here = new Set(
    (last?.channels ?? []).flatMap((row) => row.people.map((person) => `${row.id}:${person.id}`)),
  );
  const fresh = Object.entries(value as Record<string, { people?: unknown }>).flatMap(
    ([id, row]) =>
      (last?.channels ?? []).some((channel) => channel.id === id) && Array.isArray(row?.people)
        ? (row.people as Partial<ChannelPerson & { chat: string }>[]).filter(
            (person) => person?.id && person.chat && !here.has(`${id}:${person.id}`),
          )
        : [],
  );
  if (fresh.length)
    void askChannels({ action: "restore", channels: value }).then((answer) => {
      if (answer.ok) void readChannels().catch(() => undefined);
    });
  return fresh.length;
}

export const setChannel = (channel: ChannelId, on: boolean) =>
  askChannels({ action: on ? "on" : "off", channel });
export const pairPhone = (channel: ChannelId, role: "me" | "guest", name = "") =>
  askChannels({ action: "pair", channel, role, name }) as Promise<
    ChannelsAnswer & { pairing?: ChannelPairing }
  >;
export const cancelPairing = () => askChannels({ action: "cancel-pair" });
export const setChannelPerson = (
  channel: ChannelId,
  person: string,
  set: Partial<Pick<ChannelPerson, "name" | "paused" | "approvals" | "reminders" | "orders">>,
) => askChannels({ action: "person", channel, person, set });
export const removeChannelPerson = (channel: ChannelId, person: string) =>
  askChannels({ action: "remove", channel, person });
export const releaseWaiting = (code: string, allow: boolean) =>
  askChannels({ action: "release", code, allow });
/** One message of the owner to a paired person. */
export const sayOnChannel = (channel: ChannelId, person: string, text: string) =>
  askChannels({ action: "say", channel, person, text });
export const testChannel = (channel: ChannelId) => askChannels({ action: "test", channel });

/** What the state of a channel is called on the page and in an answer. */
export function channelStateWords(row: Pick<ChannelRow, "state" | "on">): string {
  return {
    off: "Off",
    stopped: "Stopped",
    connecting: "Connecting",
    live: "On",
    waiting: "Reconnecting",
    error: "Needs you",
  }[row.state];
}

const START_AFTER_MS = 4_000;

/** The window can answer now: main opens the channels that are on. Called once per window, a little after its start. */
export function bootChannels(): void {
  if (typeof window === "undefined" || !channelsSupported()) return;
  bridge()?.onChannelEvent?.((event) => {
    void import("./channels-host").then((host) => host.onChannelEvent(event));
  });
  let timer: number | null = null;
  bridge()?.onConnectorsChanged?.((info) => {
    if (!(info as { channels?: boolean } | null)?.channels || timer !== null) return;
    timer = window.setTimeout(() => {
      timer = null;
      void readChannels().catch(() => undefined);
    }, 500);
  });
  window.setTimeout(() => {
    void askChannels({ action: "start" }).then((answer) => {
      if (!answer.ok) return;
      last = answer as unknown as ChannelsStatus;
      if ((last.channels ?? []).some((row) => row.on || row.people.length))
        void import("./channels-host").then((host) => host.watchForPhones());
    });
  }, START_AFTER_MS);
}

/** The channels as they are now, read again whenever main says something changed. */
export function useChannels() {
  const supported = channelsSupported();
  const [data, setData] = useState<ChannelsStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    if (!channelsSupported()) return;
    const turn = (latest.current += 1);
    try {
      const next = await readChannels();
      if (turn !== latest.current) return;
      setData(next);
      setError(null);
    } catch (problem) {
      if (turn === latest.current) setError((problem as Error).message);
    }
  }, []);

  useEffect(() => {
    const stop = deferEffect(() => void refresh());
    const off = bridge()?.onConnectorsChanged?.(() => void refresh());
    return () => {
      stop();
      off?.();
    };
  }, [refresh]);

  return { supported, data, error, refresh };
}
