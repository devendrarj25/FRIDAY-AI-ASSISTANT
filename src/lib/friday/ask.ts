/**
 * One-shot AI ask.
 *
 * FRIDAY's chat pipeline is streaming and session based; some surfaces (the
 * Hub workbench, analysis panels) just need a single answer with the models
 * that are already configured. This wraps the existing `chat:send` bridge —
 * it never opens a second pipeline or talks to a provider directly.
 */
import { sandboxToolPort } from "./sandbox-agent";
import { autonomy } from "./self/autonomy";
import type { ToolPort } from "./brain/tool-checks";
import { runVerified, type Rung, type VerifiedResult } from "./brain/verified-run";

const uid = () => `ask_${Math.random().toString(36).slice(2, 10)}`;

export type AskOptions = {
  system?: string;
  modelIds?: string[];
  /** Give up after this long so a stalled model can never hang the UI. */
  timeoutMs?: number;
  onDelta?: (text: string) => void;
  /**
   * A text-only turn that leaves nothing behind: the kernel stores no chat row, mirrors nothing to the phone and offers
   * no tool (the same flag a Brain draft sends). Only `true` counts.
   */
  ephemeral?: boolean;
  /**
   * The words are somebody else's (a guest of a channel): the kernel adds neither what it remembers of the owner nor
   * his rule book. Only `true` counts.
   */
  guest?: boolean;
  /**
   * A spoken ask: the routing surface and the voice lane of this one call. A quick line prefers the small fast model
   * when this PC has one next to a main model; the real turn takes the main one. Both firewalls still run first.
   */
  routingSurface?: "voice" | "chat";
  lane?: "quick" | "full";
  /** Upper bound on the reply length in tokens (a status line or a short spoken answer). */
  maxTokens?: number;
  /**
   * This one call's route mode, forwarded as is. "local-only" keeps the request on this PC even when the local engine
   * fails: the main process never adds a cloud candidate to a local-only turn.
   */
  routeMode?: "local-only";
};

export function canAsk(): boolean {
  return typeof window !== "undefined" && Boolean(window.friday?.sendChat);
}

export async function askFriday(prompt: string, options: AskOptions = {}): Promise<string> {
  const api = typeof window === "undefined" ? null : window.friday;
  const sendChat = api?.sendChat;
  const onDeltaEvent = api?.onChatDelta;
  const onDoneEvent = api?.onChatDone;
  const onErrorEvent = api?.onChatError;
  if (!api || !sendChat || !onDeltaEvent || !onDoneEvent || !onErrorEvent) {
    throw new Error("FRIDAY's models are available in the desktop app.");
  }

  const requestId = uid();
  const { system, modelIds, timeoutMs = 90_000, onDelta } = options;

  return new Promise<string>((resolve, reject) => {
    let text = "";
    let settled = false;
    const stops: (() => void)[] = [];
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stops.forEach((stop) => stop());
      fn();
    };

    const timer = setTimeout(() => {
      api.abortChat?.(requestId);
      finish(() =>
        text.trim() ? resolve(text) : reject(new Error("The model did not answer in time.")),
      );
    }, timeoutMs);

    stops.push(
      onDeltaEvent((event) => {
        if (event.requestId !== requestId) return;
        text += event.text;
        onDelta?.(event.text);
      }),
      onDoneEvent((event) => {
        if (event.requestId !== requestId) return;
        finish(() =>
          event.cancelled && !text.trim()
            ? reject(new Error("Cancelled."))
            : resolve(text.trim() || "No answer."),
        );
      }),
      onErrorEvent((event) => {
        if (event.requestId !== requestId) return;
        finish(() => reject(new Error(event.error || "The model failed.")));
      }),
    );

    try {
      sendChat({
        requestId,
        sessionId: `ask-${requestId}`,
        prompt,
        ...(system ? { system } : {}),
        ...(modelIds?.length ? { modelIds } : {}),
        ...(options.ephemeral === true ? { draft: true } : {}),
        ...(options.guest === true ? { guest: true } : {}),
        ...(options.routingSurface ? { routingSurface: options.routingSurface } : {}),
        ...(options.lane ? { lane: options.lane } : {}),
        ...(options.routeMode ? { routeMode: options.routeMode } : {}),
        ...(typeof options.maxTokens === "number" && options.maxTokens > 0
          ? { maxTokens: options.maxTokens }
          : {}),
      });
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error("Could not reach a model.")));
    }
  });
}

/**
 * Ask, and hold the answer to what the ask required. A requirement that can be checked without a model
 * (a word or line limit, a bullet count, JSON with named keys, a language, a calculation) is checked;
 * a failing answer is fixed by the same model once, then by the next rung. With nothing checkable this
 * is a single `askFriday`. `rungs` run in order, cheapest first.
 */
export async function askVerified(
  prompt: string,
  options: AskOptions & { rungs?: Rung[]; retriesPerRung?: number; tools?: ToolPort } = {},
): Promise<VerifiedResult> {
  const { rungs, retriesPerRung, tools, ...base } = options;
  const ladder: Rung[] = rungs?.length
    ? rungs
    : [{ id: "default", label: "configured models", modelIds: base.modelIds ?? [] }];
  return runVerified({
    prompt,
    rungs: ladder,
    ...(retriesPerRung !== undefined ? { retriesPerRung } : {}),
    ...((tools ??
    sandboxToolPort(autonomy.getSnapshot().approvalLevel, autonomy.getSnapshot().halted))
      ? {
          tools: (tools ??
            sandboxToolPort(
              autonomy.getSnapshot().approvalLevel,
              autonomy.getSnapshot().halted,
            )) as ToolPort,
        }
      : {}),
    ask: (text, rung) =>
      askFriday(text, { ...base, ...(rung.modelIds.length ? { modelIds: rung.modelIds } : {}) }),
  });
}
