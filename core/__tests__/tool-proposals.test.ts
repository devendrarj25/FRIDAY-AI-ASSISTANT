// @vitest-environment jsdom
/**
 * A change a model asks for (src/lib/friday/brain/tool-proposals.ts): it is shown once with every argument, nothing
 * runs until the owner presses it, the press goes through the ordinary tool call, and the line that follows says what
 * that run answered. Also what a turn tells the kernel (toolProposals, toolHints), what a composed ("content") turn may
 * not do, and the links an answer carries. Fake desktop bridge, no model.
 */
import { createElement } from "react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, mount } from "./helpers/dom-mount";
import {
  MAX_OFFERS,
  offerOf,
  runOffer,
  withOffer,
  type OfferedAction,
} from "../../src/lib/friday/brain/tool-proposals";

const STAMPS = "tools/custom/stamp-box";
const FILES = "tools/filesystem/files";
const calls: [string, unknown][] = [];
const sent: Record<string, unknown>[] = [];
let answer: unknown = { ok: true, value: { message: "Saved the note." }, ms: 2 };
let proposed: ((event: unknown) => void) | null = null;

const action = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  summary: `${name} a stamp`,
  risk: "safe",
  effectiveRisk: "safe",
  default: "on",
  sensitive: false,
  enabled: true,
  keywords: [`${name} stamp`, `${name} stamps`],
  phrases: [`${name} my stamps`],
  ...extra,
});
const noop = () => () => undefined;
(window as unknown as { friday: unknown }).friday = {
  isDesktop: true,
  sendChat: (request: Record<string, unknown>) => {
    sent.push(request);
    return String(request["requestId"]);
  },
  abortChat: () => undefined,
  onChatDelta: noop,
  onChatTool: noop,
  onChatToolProposal: (cb: (event: unknown) => void) => {
    proposed = cb;
    return () => undefined;
  },
  onChatDone: noop,
  onChatError: noop,
  listToolPacks: async () => ({
    ok: true,
    tools: [
      {
        id: STAMPS,
        name: "Stamps",
        description: "stamps",
        category: "custom",
        permissions: [],
        risk: "safe",
        inputs: [],
        enabled: true,
        origin: "app",
        keywords: ["stamps"],
        actions: [
          action("search"),
          action("archive", { risk: "write", effectiveRisk: "write", enabled: true }),
          action("export", { risk: "write", effectiveRisk: "write", enabled: false }),
        ],
      },
    ],
  }),
  toolHealth: async () => ({ ok: true, health: {} }),
  invokeToolPack: async (id: string, input: unknown) => {
    calls.push([id, input]);
    if (answer instanceof Error) throw answer;
    return answer;
  },
};

const { brain } = await import("../../src/lib/friday/brain-engine");
const { ChatMessageRow } = await import("../../src/components/friday/ChatMessages");
const { modelRegistry } = await import("../../src/lib/friday/model-registry");
const { autonomy } = await import("../../src/lib/friday/self/autonomy");
const { coreBrain } = await import("../../src/lib/friday/brain/core-brain");

type Extras = { offers?: OfferedAction[]; links?: { route: string }[]; chips?: unknown[] };
const inner = brain as unknown as {
  state: {
    runs: unknown[];
    messages: { role: string; text: string; runId?: string }[];
    activeRunId: string | null;
    activeRequestId: string | null;
    approval: unknown;
    turnExtras: Record<string, Extras>;
  };
  activeRequestId: string | null;
  hydrate: () => void;
};

const proposal = (args: Record<string, unknown> = { text: "buy milk" }, extra = {}) => ({
  id: `${STAMPS}#archive`,
  wire: "tk__stamp_box__archive",
  name: "Stamps",
  action: "archive",
  summary: "Archive a stamp",
  risk: "write" as const,
  args,
  prompt: "Archive the stamp?",
  ...extra,
});

beforeEach(() => {
  calls.length = 0;
  sent.length = 0;
  answer = { ok: true, value: { message: "Saved the note." }, ms: 2 };
  autonomy.reset();
  inner.hydrate();
  Object.assign(inner.state, {
    runs: [],
    messages: [],
    activeRunId: null,
    approval: null,
    turnExtras: {},
  });
  vi.spyOn(modelRegistry, "getSnapshot").mockImplementation(
    () =>
      ({
        models: [],
        routeMode: "auto",
        selected: [],
        policy: "free-only",
        loading: true,
      }) as never,
  );
});
afterEach(() => {
  brain.stop("all");
  vi.restoreAllMocks();
  autonomy.reset();
});

/** Sends a line and waits until the model was asked. */
async function ask(line: string, options: Record<string, unknown> = { promptOrigin: "typed" }) {
  expect(brain.send(line, options).accepted).toBe(true);
  await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0), { timeout: 20_000, interval: 5 });
  return sent[sent.length - 1]!;
}

describe("reading a proposal", () => {
  it("takes a write of a toolkit action and nothing else", () => {
    expect(offerOf(proposal())).toMatchObject({
      id: `${STAMPS}#archive`,
      label: "Stamps › archive",
      prompt: "Archive the stamp?",
      args: { text: "buy milk" },
      state: "waiting",
    });
    expect(offerOf(null)).toBeNull();
    expect(offerOf(proposal({}, { risk: "exec" }))).toBeNull();
    expect(offerOf(proposal({}, { id: "tools/../x#y" }))).toBeNull();
    expect(offerOf(proposal({}, { id: STAMPS }))).toBeNull();
    // A name that already ends in the action is not said twice.
    expect(offerOf(proposal({}, { name: "Stamps · archive" }))?.label).toBe("Stamps › archive");
  });

  it("shows the same call once whatever the order of its arguments, and at most four", () => {
    const one = offerOf(proposal({ a: 1, b: { c: 2, d: 3 } }))!;
    const same = offerOf(proposal({ b: { d: 3, c: 2 }, a: 1 }))!;
    expect(withOffer([one], same)).toHaveLength(1);
    let offers: OfferedAction[] = [];
    for (let n = 0; n < 9; n += 1) offers = withOffer(offers, offerOf(proposal({ n }))!);
    expect(offers).toHaveLength(MAX_OFFERS);
  });

  it("says what the run answered, and never a private output or an invented success", async () => {
    const offer = offerOf(proposal())!;
    const say = (value: unknown) => runOffer(offer, (async () => value) as never);
    expect(await say({ ok: true, value: { message: "Archived 1 note." } })).toEqual({
      ok: true,
      text: "Archived 1 note.",
    });
    expect((await say({ ok: true, value: { moved: 3, folder: "old" } })).text).toBe(
      "Done: moved 3, folder old.",
    );
    expect((await say({ ok: true, private: true, value: "hunter2" })).text).not.toContain(
      "hunter2",
    );
    expect(await say({ ok: false, error: "You said no." })).toEqual({
      ok: false,
      text: "You said no.",
    });
    expect(
      await say({ ok: false, needsInstall: { catalogId: "qpdf", name: "qpdf" } }),
    ).toMatchObject({ ok: false, text: expect.stringContaining('Say "install qpdf"') });
    expect(await say(null)).toMatchObject({ ok: false });
    const thrown = await runOffer(offer, (async () => {
      throw new Error("bridge closed");
    }) as never);
    expect(thrown).toEqual({ ok: false, text: "bridge closed" });
  });
});

describe("the chat turn", () => {
  it("asks for proposals from a chat, with the closest actions as hints, and not from a voice or a composed turn", async () => {
    const chat = await ask("search my stamps from Japan");
    expect(chat["toolProposals"]).toBe(true);
    expect((chat["toolHints"] as string[])[0]).toBe(`${STAMPS}#search`);
    expect((chat["toolHints"] as string[]).length).toBeLessThanOrEqual(8);
    expect(chat["toolHints"]).not.toContain(`${STAMPS}#export`);
    brain.stop("all");
    sent.length = 0;
    const composed = await ask("Translate this to Hindi: search my stamps", {
      promptOrigin: "content",
    });
    expect(composed["toolProposals"]).toBeUndefined();
    brain.stop("all");
    sent.length = 0;
    const voice = await ask("tell me something about old rivers", {
      promptOrigin: "owner-voice",
      routingSurface: "voice",
    });
    expect(voice["toolProposals"]).toBeUndefined();
  }, 60_000);

  it("shows a proposal once, runs it only on the owner's press and says the real result", async () => {
    const request = await ask("tell me something about old rivers");
    const run = inner.state.activeRunId!;
    const event = { requestId: request["requestId"], modelId: "m", proposal: proposal() };
    proposed!({ ...event, requestId: "chat-other" });
    proposed!(event);
    proposed!(event);
    await vi.waitFor(() => expect(inner.state.turnExtras[run]?.offers).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(inner.state.turnExtras[run]?.offers).toHaveLength(1);
    expect(calls).toEqual([]);
    brain.stop("all");

    const key = inner.state.turnExtras[run]!.offers![0]!.key;
    await Promise.all([brain.runOffer(run, key), brain.runOffer(run, key)]);
    expect(calls).toEqual([[`${STAMPS}#archive`, { text: "buy milk" }]]);
    expect(inner.state.turnExtras[run]!.offers![0]!.state).toBe("done");
    expect(inner.state.messages.at(-1)!.text).toBe("Stamps › archive: Saved the note.");
    // Done is done: a second press does not do it twice.
    await brain.runOffer(run, key);
    expect(calls).toHaveLength(1);
  }, 60_000);

  it("a refusal is said as one and may be tried again; Stop everything starts nothing", async () => {
    const run = "run-x";
    inner.state.turnExtras = { [run]: { offers: [offerOf(proposal())!] } };
    inner.state.messages = [{ role: "friday", text: "I can archive it.", runId: run }];
    const key = inner.state.turnExtras[run]!.offers![0]!.key;
    autonomy.stopEverything();
    await brain.runOffer(run, key);
    expect(calls).toEqual([]);
    expect(inner.state.turnExtras[run]!.offers![0]!.note).toMatch(/Stop everything is on/);
    autonomy.reset();
    answer = { ok: false, error: "The owner said no." };
    await brain.runOffer(run, key);
    expect(inner.state.turnExtras[run]!.offers![0]).toMatchObject({
      state: "failed",
      note: "The owner said no.",
    });
    expect(inner.state.messages.at(-1)!.text).toBe(
      "Stamps › archive did not work: The owner said no.",
    );
    answer = { ok: true, value: "archived" };
    await brain.runOffer(run, key);
    expect(inner.state.turnExtras[run]!.offers![0]!.state).toBe("done");
  });
});

describe("a turn FRIDAY composed from a page, a file or a transcript", () => {
  it("starts no change, manages no tool and reaches no command handler", async () => {
    // The owner's own line is an order; the same words inside composed text are not.
    for (const [origin, want] of [
      ["typed", 1],
      ["content", 0],
    ] as const) {
      calls.length = 0;
      await coreBrain.cognize("archive my stamps", { mode: "manual", origin });
      expect(calls.length, origin).toBe(want);
    }
    const managed = await coreBrain.cognize("turn on the stamps tool", {
      mode: "manual",
      origin: "content",
    });
    expect(managed.managedTool).toBeUndefined();
    // "install qpdf" and "pause the queue" typed are commands; composed, they only reach the model.
    for (const line of ["install qpdf", "task status", "turn on the stamps tool"]) {
      sent.length = 0;
      await ask(line, { promptOrigin: "content" });
      expect(sent[0]!["prompt"]).toContain(line);
      brain.stop("all");
    }
  }, 60_000);

  it("translations and minutes are sent as content", () => {
    const source = readFileSync(
      path.join(__dirname, "../../src/lib/friday/assistant-mode.ts"),
      "utf8",
    );
    for (const name of ["translationPrompt(heard, to)", "minutesPrompt(note)"]) {
      const at = source.indexOf(`askBrain(${name}`);
      expect(at, name).toBeGreaterThan(-1);
      expect(source.slice(at, at + 200), name).toContain('origin: "content"');
    }
  });
});

describe("the bubble", () => {
  const row = (extras: Extras, handlers: Record<string, unknown> = {}) =>
    mount(
      createElement(ChatMessageRow, {
        message: { id: "m1", role: "friday", text: "I can do that.", at: 1, runId: "run-1" },
        userBubbleClass: "",
        showTimestamps: false,
        full: true,
        answerSize: "text-sm",
        canRegenerate: false,
        extras: extras as never,
        ...handlers,
      }),
    );

  it("shows every argument the model chose, and the press names the run and the change", async () => {
    const onOffer = vi.fn();
    const long = "x".repeat(900);
    const offer = offerOf({
      ...proposal({ path: "C:\\Users\\me\\old notes.txt", body: long, n: 3 }),
      id: `${FILES}#write`,
      name: "Files",
      action: "write",
      prompt: "Write old notes.txt?",
    })!;
    const mounted = await row({ offers: [offer] }, { onOffer });
    const box = mounted.container.querySelector('[aria-label="Suggested change: Files › write"]')!;
    expect(box.textContent).toContain("path: C:\\Users\\me\\old notes.txt");
    expect(box.textContent).toContain(long);
    expect(box.textContent).toContain("Nothing has run yet.");
    await click(box.querySelector("button")!);
    expect(onOffer).toHaveBeenCalledWith("run-1", offer.key);
    await mounted.unmount();
    const done = await row({ offers: [{ ...offer, state: "done" }] }, { onOffer });
    expect(done.container.querySelector('[role="group"] button')).toBeNull();
    await done.unmount();
  });

  it("a link opens its page and sends nothing", async () => {
    const onOpen = vi.fn();
    const onChip = vi.fn();
    const mounted = await row(
      { links: [{ label: "Open Weather", route: "/tools?tool=x" } as never] },
      { onOpen, onChip },
    );
    const button = [...mounted.container.querySelectorAll("button")].find(
      (b) => b.textContent === "Open Weather",
    );
    await click(button);
    expect(onOpen).toHaveBeenCalledWith("/tools?tool=x");
    expect(onChip).not.toHaveBeenCalled();
    await mounted.unmount();
  });
});

describe("where an answer leads", () => {
  it("an action that is off offers its switch and its place on the Tools page", async () => {
    const out = await coreBrain.cognize("export my stamps", { mode: "manual", origin: "typed" });
    expect(calls).toEqual([]);
    expect(out.chips).toContainEqual({
      label: "Turn on Stamps",
      // The one action he wanted, not every switch of the toolkit.
      prompt: "turn on the Stamps tool export action",
    });
    expect(out.links).toEqual([
      {
        label: "Open Stamps",
        route: "/tools?tool=tools%2Fcustom%2Fstamp-box&action=export",
      },
    ]);
    expect(out.notes.join("\n")).toMatch(/it is switched off/);
  }, 30_000);

  it("the root takes workflows Windows tasks started and the desk's requests, and never in the overlay", () => {
    const source = readFileSync(path.join(__dirname, "../../src/routes/__root.tsx"), "utf8");
    const hook = source.slice(source.indexOf("if (overlay) return;"));
    expect(hook).toContain("attachWorkflowLaunch(bridge)");
    expect(hook).toContain("attachDeskServices(bridge)");
    // Both load after the first paint.
    expect(source).not.toMatch(/^import (?!type )[^;]*(?:workflow-launch|desk-bridge)";$/m);
  });
});
