/**
 * The owner in his chat: the whole chat brain on the desktop without its window (owner-desktop.ts), with one call per
 * turn, his yes or no in Self-management, and what FRIDAY says by herself. No model can be reached, so every answer is
 * one she gives alone. A test file that uses it needs the jsdom environment.
 */
import fs from "node:fs";
import path from "node:path";
import { expect, vi } from "vitest";
import { openDesktop, type OwnerDesktop } from "./owner-desktop";
import { removeReleased } from "./released";
import { makeTemp } from "./temp-dir";

type Message = { role: string; text: string; runId?: string };
export type ChatOffer = { key: string; label: string; state: string; agentRun?: string };
type Brain = {
  send: (line: string, options: { promptOrigin: "typed" }) => { accepted: boolean };
  subscribe: (fn: () => void) => () => void;
  stop: (what: "all") => unknown;
  runOffer: (runId: string, key: string) => Promise<void>;
  state: {
    messages: Message[];
    activeRunId: string | null;
    turnExtras: Record<string, { offers?: ChatOffer[] }>;
  };
};
type Governance = {
  getSnapshot: () => { items: { id: string; title: string; stage: string; error?: string }[] };
  approve: (id: string) => unknown;
  reject: (id: string) => unknown;
};

const WAIT = { timeout: 90_000, interval: 20 };

export async function openChat(name: string) {
  const workspace = makeTemp(name);
  const file = (...parts: string[]) => path.join(workspace, ...parts);
  fs.mkdirSync(file("data"));
  fs.writeFileSync(file("data", "sales.csv"), "city,amount\nPune,120\n");
  vi.restoreAllMocks();
  vi.resetModules();
  const desk: OwnerDesktop = openDesktop(workspace);
  (window as unknown as { friday: unknown }).friday = desk.friday;
  const brain = (await import("../../../src/lib/friday/brain-engine")).brain as unknown as Brain;
  const { modelRegistry } = await import("../../../src/lib/friday/model-registry");
  vi.spyOn(modelRegistry, "getSnapshot").mockImplementation(
    () =>
      ({
        models: [],
        routeMode: "auto",
        selected: [],
        policy: "free-only",
        loading: false,
      }) as never,
  );
  const governance = (await import("../../../src/lib/friday/self/governance"))
    .governance as unknown as Governance;
  brain.subscribe(() => undefined);
  // The window answers the toolkits that ask for his tasks and books, as src/routes/__root.tsx does.
  const { attachDeskServices } = await import("../../../src/lib/friday/desk-bridge");
  const detach = attachDeskServices(desk.friday);
  await vi.waitFor(() => expect(brain.state.messages.length).toBeGreaterThan(0), WAIT);

  const last = () => brain.state.messages[brain.state.messages.length - 1]!;
  const items = async () =>
    (await desk.friday.listCapabilities()).items as {
      id: string;
      tree: string;
      name: string;
      enabled: boolean;
      origin: string;
      version: string;
    }[];
  return {
    desk,
    brain,
    file,
    last,
    items,
    find: async (wanted: string) => (await items()).find((item) => item.name === wanted),
    /** One turn, and what the owner reads. */
    async say(line: string, yes = true): Promise<string> {
      desk.answer = () => (yes ? 0 : 1);
      expect(brain.send(line, { promptOrigin: "typed" }).accepted, line).toBe(true);
      await vi.waitFor(() => expect(brain.state.activeRunId, line).toBeNull(), WAIT);
      expect(last().role, line).toBe("friday");
      return last().text;
    },
    /** What waits for his yes in Self-management. */
    waiting: () =>
      governance
        .getSnapshot()
        .items.filter((i) => i.stage === "waiting-approval")
        .map((i) => i.title),
    /** His answer to the request with this title in Self-management. */
    async settle(title: RegExp, yes = true): Promise<void> {
      const waiting = () =>
        governance
          .getSnapshot()
          .items.find((i) => title.test(i.title) && i.stage === "waiting-approval");
      await vi.waitFor(() => expect(waiting(), String(title)).toBeTruthy(), WAIT);
      const { id } = waiting()!;
      void (yes ? governance.approve(id) : governance.reject(id));
      await vi.waitFor(() => {
        const item = governance.getSnapshot().items.find((i) => i.id === id);
        expect(item?.stage, item?.error).toBe(yes ? "completed" : "rejected");
      }, WAIT);
    },
    /** What FRIDAY says by herself once it is done. */
    told: (text: RegExp) => vi.waitFor(() => expect(last().text).toMatch(text), WAIT),
    /** The buttons under her last line. */
    offers: () => brain.state.turnExtras[last().runId ?? ""]?.offers ?? [],
    until: (check: () => void | Promise<void>) => vi.waitFor(check, WAIT),
    async close() {
      brain.stop("all");
      detach();
      await desk.close();
      vi.restoreAllMocks();
      await removeReleased(workspace);
    },
  };
}
export type OwnerChat = Awaited<ReturnType<typeof openChat>>;
