/**
 * FRIDAY · the desk's side of `ctx.services.tasks` and `ctx.services.ledger`
 *
 * The main process says that a toolkit asked for the desk; the page takes each request once, answers it from the
 * owner's own stores and sends the answer back. The services load only when one was really asked for.
 */
import type { DeskAnswer } from "./desk-services";

export type DeskRequest = { id: string; service: string; op: string; args: unknown[] };

export type DeskBridge = {
  /** The requests waiting for the page; each is handed over once. Only the main window gets any. */
  takeDeskRequests?: () => Promise<{ ok: boolean; requests?: DeskRequest[] }>;
  answerDeskRequest?: (id: string, answer: DeskAnswer) => Promise<unknown>;
  onDeskRequest?: (cb: (payload: unknown) => void) => () => void;
};

type Handler = (service: string, op: string, args: unknown[]) => Promise<DeskAnswer>;

const defaultHandler = async (): Promise<Handler> =>
  (await import("./desk-services")).createDeskServices().handle;

/** Answers what waits now and whatever is asked later, one at a time and in order. The answer unsubscribes. */
export function attachDeskServices(
  bridge: DeskBridge | null | undefined,
  loadHandler: () => Promise<Handler> = defaultHandler,
): () => void {
  if (!bridge?.takeDeskRequests || !bridge.answerDeskRequest) return () => undefined;
  let live = true;
  let chain: Promise<unknown> = Promise.resolve();
  const drain = () => {
    chain = chain
      .then(async () => {
        if (!live) return;
        const taken = await bridge.takeDeskRequests!();
        const requests = taken?.ok && Array.isArray(taken.requests) ? taken.requests : [];
        if (!requests.length) return;
        let handle: Handler;
        try {
          handle = await loadHandler();
        } catch (error) {
          handle = async () => ({ ok: false, error: `The desk did not open: ${String(error)}` });
        }
        for (const { id, service, op, args } of requests) {
          // Each request was handed over once: one that fails must not leave the rest without an answer.
          const answer = await Promise.resolve()
            .then(() => handle(service, op, args))
            .catch((error: unknown) => ({
              ok: false,
              error: `The desk could not do that: ${String(error)}`,
            }));
          await bridge.answerDeskRequest!(id, answer).catch(() => undefined);
        }
      })
      .catch(() => undefined);
  };
  const off = bridge.onDeskRequest?.(() => drain());
  drain();
  return () => {
    live = false;
    off?.();
  };
}
