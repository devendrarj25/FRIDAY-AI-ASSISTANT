// @vitest-environment jsdom
/**
 * The Cloud tab of the Models page, mounted on the real stores (registry, billing, engine) with only the page context and
 * the jump link stubbed and a fake desktop bridge. It pins what the owner asked for: provider cards say Connected and
 * Verified separately and never show a key; Refresh free list and Test my free models do the real work (privacy first,
 * proven-free models only, no paid call) and show progress and results on screen; the allowlist selects, shows "Allowed -
 * waiting for paid access" with its reason, and saves through the one handler; Connect reports every failure inline and
 * clears the key field; and loading, empty, error with Retry and offline states are told as they are.
 */
import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, mount, settle, type Mounted } from "./helpers/dom-mount";

const page = vi.hoisted(() => ({
  jump: vi.fn(),
  edit: vi.fn(),
  bridge: "desktop" as "desktop" | "browser",
  providerState: {} as Record<string, unknown>,
  setNote: vi.fn(),
  setChanges: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/components/ui/dropdown-menu", () => {
  const Pass = ({ children }: { children?: ReactNode }) => createElement("div", null, children);
  return {
    DropdownMenu: Pass,
    DropdownMenuTrigger: Pass,
    DropdownMenuContent: Pass,
    DropdownMenuSub: Pass,
    DropdownMenuSubTrigger: Pass,
    DropdownMenuSubContent: Pass,
    DropdownMenuLabel: Pass,
    DropdownMenuSeparator: () => createElement("hr"),
    DropdownMenuItem: ({ children, onSelect }: { children?: ReactNode; onSelect?: () => void }) =>
      createElement("button", { type: "button", onClick: () => onSelect?.() }, children),
    DropdownMenuCheckboxItem: Pass,
  };
});
vi.mock("../../src/components/friday/models/use-models-jump", () => ({
  useModelsJump: () => page.jump,
}));
vi.mock("../../src/components/friday/models/use-models-page", async () => {
  const { useModelRegistry } = await import("../../src/lib/friday/use-model-registry");
  const { useModels } = await import("../../src/lib/friday/use-models");
  return {
    modelsPageClock: Date.UTC(2026, 11, 1),
    useModelsPage: () => {
      const state = useModels();
      return {
        state: {
          ...state,
          bridge: page.bridge,
          providerState: { ...state.providerState, ...page.providerState },
        },
        registry: useModelRegistry(),
        catalogueNote: "Catalogue status is not loaded yet.",
        catalogueChanges: [],
        setCatalogueNote: page.setNote,
        setCatalogueChanges: page.setChanges,
        loadKnowledge: vi.fn(),
        knowledgeLines: [],
      };
    },
  };
});

import { modelRegistry, type RegistryModel } from "../../src/lib/friday/model-registry";
import { billing } from "../../src/lib/friday/billing";
import { models as engine } from "../../src/lib/friday/models-engine";
import { allowlistStore } from "../../src/components/friday/models/cloud/allowlist-store";
import { connectIntent } from "../../src/components/friday/models/cloud/connect-intent";
import { knowledgeStore } from "../../src/components/friday/models/limits/knowledge-store";
import { ProviderGroup } from "../../src/components/friday/models/blocks/ProviderGroup";
import { CloudModelsSummary } from "../../src/components/friday/models/CloudModelsSummary";
import { CloudSelection } from "../../src/components/friday/models/CloudSelection";
import { ConnectPanel } from "../../src/components/friday/models/ConnectPanel";
import { FreeModels } from "../../src/components/friday/models/blocks/FreeModels";

type Emitter = { emit(patch: Record<string, unknown>): void };
const patch = (p: Record<string, unknown>) => (modelRegistry as unknown as Emitter).emit(p);

const row = (id: string, over: Record<string, unknown> = {}): RegistryModel =>
  ({
    id,
    label: id,
    provider: id.split(":")[0],
    providerId: id.split(":")[0],
    providerName: id.split(":")[0],
    modelName: id.split(":")[1],
    choiceLabel: id.split(":")[1],
    type: "cloud",
    access: "free",
    role: "chat",
    contextK: 8,
    available: true,
    eligible: true,
    health: "ok",
    healthCategory: null,
    coolingDown: false,
    cooldownUntil: 0,
    latencyMs: null,
    priority: 10,
    supportsStreaming: true,
    supportsTools: false,
    supportsVision: false,
    resident: false,
    sizeGb: 0,
    visibility: "show",
    ...over,
  }) as unknown as RegistryModel;

const MODELS = [
  row("gemini:flash"),
  row("gemini:pro", { priority: 5 }),
  row("openai:gpt", {
    access: "paid",
    visibility: "hide",
    reason: "paid-off",
    disabledReason: "Paid access is off.",
  }),
  row("mystery:x", { access: "unknown", visibility: "hide", reason: "cost-unknown" }),
];

const base = () => ({
  at: Date.now(),
  loading: false,
  error: null,
  models: MODELS,
  selected: [],
  routeMode: "auto",
  strategy: "auto",
  manualFallback: "auto",
  qualityTarget: "balanced",
  showAll: false,
});

type Fake = Record<string, ReturnType<typeof vi.fn>>;
const fake = (extra: Fake = {}): Fake => {
  const api: Fake = {
    modelAllowlist: vi.fn(async () => ({ saved: false, ids: [], paidEnabled: false })),
    setModelAllowlist: vi.fn(async (v: { ids: string[]; paidEnabled: boolean }) => ({
      cleared: v.ids.length === 0,
      ids: v.ids,
      paidEnabled: v.paidEnabled,
    })),
    knowledgeStatus: vi.fn(async () => []),
    catalogueRefresh: vi.fn(async () => ({ knowledge: { applied: ["gemini"] } })),
    catalogueStatus: vi.fn(async () => ({ summary: "2 models", changes: ["added x"] })),
    testModelProvider: vi.fn(async () => ({ ok: true, category: "ok", detail: "", latencyMs: 42 })),
    billingPolicy: vi.fn(async () => ({
      billing: {
        paidAccess: false,
        autoPaidUsage: false,
        killSwitch: false,
        grantScope: "off",
        grantUntil: 0,
      },
      policy: "free-preferred",
      requestedPolicy: "free-preferred",
      summary: "free only",
    })),
    ...extra,
  };
  (window as unknown as { friday?: unknown }).friday = api;
  return api;
};

let view: Mounted | null = null;
let refresh: ReturnType<typeof vi.spyOn>;
const show = async (element: ReturnType<typeof createElement>) => {
  view = await mount(element);
  await settle(6);
  return view.container;
};
const q = (root: ParentNode, selector: string) => root.querySelector<HTMLElement>(selector);
const byLabel = (root: ParentNode, label: string) => q(root, `[aria-label="${label}"]`);
const buttonText = (root: ParentNode, text: string) =>
  [...root.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.trim() === text) ??
  null;
const typeInto = async (el: HTMLElement | null, value: string) => {
  await act(async () => {
    const input = el as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

beforeEach(() => {
  page.bridge = "desktop";
  page.providerState = {};
  page.jump.mockReset();
  page.edit.mockReset();
  page.setNote.mockReset();
  page.setChanges.mockReset();
  refresh = vi.spyOn(modelRegistry, "refresh").mockResolvedValue(undefined);
  allowlistStore.reset();
  knowledgeStore.reset();
  connectIntent.reset();
  patch(base());
  fake();
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  refresh.mockRestore();
  vi.restoreAllMocks();
  delete (window as unknown as { friday?: unknown }).friday;
  patch({ ...base(), models: [], at: 0 });
});

describe("The one provider list", () => {
  it("says FRIDAY works fully on this PC when no provider is connected, and Connect opens the form with that provider", async () => {
    const root = await show(createElement(ProviderGroup, { group: "cloud" }));
    expect(root.textContent).toContain(
      "No cloud provider is connected. FRIDAY works fully on this PC.",
    );
    await click(byLabel(root, "Connect OpenAI"));
    expect(connectIntent.getSnapshot().provider).toBe("openai");
    expect(page.jump).toHaveBeenCalledWith({ section: "cloud", open: "connect" });
  });

  it("draws one card per connected provider with Connected and Verified as separate chips, and never the key", async () => {
    page.providerState = {
      gemini: {
        apiKey: "stored",
        online: true,
        checking: false,
        models: 2,
        latencyMs: 80,
        error: null,
      },
    };
    patch({
      models: [
        row("gemini:flash", { accessRecord: { verification: "VERIFIED", evidence: {} } }),
        row("gemini:pro"),
        MODELS[2],
      ],
    });
    const root = await show(createElement(ProviderGroup, { group: "cloud" }));
    const cards = root.querySelectorAll("[data-cloud-card]");
    expect(cards).toHaveLength(1);
    // Connected ones come first, and a provider stands once.
    expect(root.querySelector("ul > li")).toBe(cards[0]);
    expect(byLabel(root, "Connect Google Gemini")).toBeNull();
    const text = cards[0]!.textContent ?? "";
    expect(text).toContain("Connected");
    expect(text).toContain("Verified");
    expect(text).not.toMatch(/sk-|AIza/);
    expect(buttonText(cards[0] as HTMLElement, "Test")).not.toBeNull();
    expect(root.textContent).toContain("A stored key never authorises spending.");
  });

  it("does not claim Verified for a key that was accepted but never probed", async () => {
    page.providerState = {
      gemini: {
        apiKey: "stored",
        online: true,
        checking: false,
        models: 2,
        latencyMs: 80,
        error: null,
      },
    };
    const root = await show(createElement(ProviderGroup, { group: "cloud" }));
    expect(root.textContent).toContain("Not verified yet");
  });

  it("Test runs the provider check and Disconnect asks first, then removes the key", async () => {
    page.providerState = {
      gemini: {
        apiKey: "stored",
        online: true,
        checking: false,
        models: 2,
        latencyMs: 80,
        error: null,
      },
    };
    const test = vi.spyOn(engine, "testProvider").mockImplementation(() => undefined);
    const disconnect = vi.spyOn(engine, "disconnectProvider").mockImplementation(() => undefined);
    const root = await show(createElement(ProviderGroup, { group: "cloud" }));
    await click(buttonText(root, "Test"));
    expect(test).toHaveBeenCalledWith("gemini");
    await click(buttonText(root, "Disconnect"));
    expect(disconnect).not.toHaveBeenCalled();
    const confirm = [
      ...document.body.querySelectorAll<HTMLElement>("[role=alertdialog] button"),
    ].find((b) => b.textContent === "Disconnect");
    expect(confirm).toBeDefined();
    await click(confirm);
    expect(disconnect).toHaveBeenCalledWith("gemini");
  });

  it("shows a key that was not accepted with the provider's words and a way to replace it", async () => {
    page.providerState = {
      gemini: {
        apiKey: "stored",
        online: false,
        checking: false,
        models: 0,
        latencyMs: null,
        error: "API key not valid",
      },
    };
    const root = await show(createElement(ProviderGroup, { group: "cloud" }));
    expect(root.textContent).toContain("API key not valid");
    expect(root.textContent).toContain("Not accepted");
    await click(buttonText(root, "Replace key"));
    expect(page.jump).toHaveBeenCalledWith({ section: "cloud", open: "connect" });
  });

  it("tells a model-list error with Retry, and the preview mode", async () => {
    patch({ error: "network down" });
    const root = await show(createElement(ProviderGroup, { group: "cloud" }));
    expect(root.textContent).toContain("network down");
    await click(buttonText(root, "Retry"));
    expect(refresh).toHaveBeenCalledWith(true);
    page.bridge = "browser";
    patch({ error: null });
    await settle(2);
    // The page banner says "Preview mode" once; the keys block does not repeat it.
    expect(root.textContent).not.toContain("Preview mode");
    expect(root.textContent).not.toContain("network down");
  });
});

describe("Providers without a connector", () => {
  it("stand folded with their page and no Connect that would fail", async () => {
    const root = await show(createElement(ProviderGroup, { group: "cloud" }));
    expect(root.querySelector("[data-no-connector] ul")).toBeNull();
    const fold = q(root, "[data-no-connector] button");
    await click(fold);
    const list = q(root, "[data-no-connector] ul")!;
    expect(list.querySelectorAll("li").length).toBeGreaterThan(0);
    expect(list.querySelector("button")).toBeNull();
    expect(list.textContent).toContain("Not wired yet");
  });
});

describe("Free models now", () => {
  it("lists only proven-free models and says why a connected provider offers none", async () => {
    page.providerState = {
      gemini: { apiKey: "stored", online: true },
      mystery: { apiKey: "stored", online: true },
    };
    const root = await show(createElement(FreeModels));
    const ids = [...root.querySelectorAll<HTMLElement>("[data-free-group]")].map(
      (el) => el.dataset["freeGroup"],
    );
    expect(ids).toEqual(["gemini"]);
    expect(root.textContent).not.toContain("gpt");
    expect(root.querySelector("[data-no-free]")).toBeNull();
    page.providerState = { openai: { apiKey: "stored", online: true } };
    patch({ at: Date.now() + 1 });
    await settle(2);
    expect(root.querySelector("[data-no-free='openai']")?.textContent).toContain(
      "none with free proof",
    );
  });

  it("Refresh free list re-reads the pricing pages and shows the result on screen", async () => {
    const api = fake();
    const root = await show(createElement(FreeModels));
    await click(buttonText(root, "Refresh free list"));
    await settle(6);
    expect(api["catalogueRefresh"]).toHaveBeenCalledTimes(1);
    expect(q(root, "[data-refresh-phase='done']")?.textContent).toContain(
      "Pricing re-read for gemini",
    );
    expect(page.setNote).toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledWith(true);
  });

  it("Refresh free list reports a failure instead of staying silent", async () => {
    fake({
      catalogueRefresh: vi.fn(async () => {
        throw new Error("offline");
      }),
    });
    const root = await show(createElement(FreeModels));
    await click(buttonText(root, "Refresh free list"));
    await settle(6);
    expect(q(root, "[data-refresh-phase='error']")?.textContent).toContain(
      "Refresh failed: offline",
    );
  });

  it("Test my free models probes only the proven-free models that can answer, one chat probe each", async () => {
    const api = fake();
    const root = await show(createElement(FreeModels));
    await click(buttonText(root, "Test my free models"));
    await settle(10);
    const calls = api["testModelProvider"]!.mock.calls;
    expect(calls.map((c) => c[2])).toEqual([
      { chat: true, modelId: "flash" },
      { chat: true, modelId: "pro" },
    ]);
    expect(calls.every((c) => c[0] === "gemini")).toBe(true);
    expect(JSON.stringify(calls)).not.toMatch(/openai|mystery/);
    expect(q(root, "[data-test-phase='done']")?.textContent).toContain(
      "2 of 2 free models answered",
    );
    expect(byLabel(root, "Free model test results")!.querySelectorAll("li")).toHaveLength(2);
  });

  it("refuses to test on the Private target before any call, and says so", async () => {
    const api = fake();
    patch({ qualityTarget: "private" });
    const root = await show(createElement(FreeModels));
    await click(buttonText(root, "Test my free models"));
    await settle(4);
    expect(api["testModelProvider"]).not.toHaveBeenCalled();
    expect(q(root, "[data-test-phase='refused']")?.textContent).toContain("Private quality target");
  });

  it("says when there is nothing to test and offers the sign-up links", async () => {
    const api = fake();
    patch({ models: [MODELS[2]] });
    const root = await show(createElement(FreeModels));
    await click(buttonText(root, "Test my free models"));
    await settle(4);
    expect(api["testModelProvider"]).not.toHaveBeenCalled();
    expect(root.textContent).toContain("No proven-free cloud model yet.");
    expect(byLabel(root, "Where to get a free key")!.querySelectorAll("a").length).toBeGreaterThan(
      0,
    );
    expect(
      [...root.querySelectorAll("a")].every((a) => a.getAttribute("rel") === "noreferrer"),
    ).toBe(true);
  });

  it("points the answering choice to the Chat tab instead of repeating a picker", async () => {
    const root = await show(createElement(FreeModels));
    await click(buttonText(root, "Choose the answering model in the Chat tab"));
    expect(page.jump).toHaveBeenCalledWith({ section: "chat", open: "usable" });
    expect(buttonText(root, "Use")).toBeNull();
  });
});

describe("Cloud models you allow", () => {
  it("summarises the saved list from the router's rows and Edit allowlist goes to the list", async () => {
    fake({
      modelAllowlist: vi.fn(async () => ({
        saved: true,
        ids: ["gemini:flash", "openai:gpt"],
        paidEnabled: false,
      })),
    });
    const root = await show(createElement(CloudModelsSummary, { onEdit: page.edit }));
    expect(q(root, "[data-allow-line]")?.textContent).toBe(
      "2 of 4 allowed / 1 usable now / 1 wait for paid access",
    );
    await click(buttonText(root, "Edit allowlist"));
    expect(page.edit).toHaveBeenCalledTimes(1);
    expect(root.textContent).toContain("SENSITIVE content never goes to a cloud model");
    await click(buttonText(root, "See the Privacy firewall."));
    expect(page.jump).toHaveBeenCalledWith({ section: "limits", open: "privacy" });
  });

  it("tells an unreadable allowlist with Retry, and the preview mode", async () => {
    const modelAllowlist = vi
      .fn()
      .mockRejectedValueOnce(new Error("store locked"))
      .mockResolvedValue({ saved: false, ids: [], paidEnabled: false });
    fake({ modelAllowlist });
    const root = await show(createElement(CloudModelsSummary, { onEdit: page.edit }));
    expect(root.textContent).toContain("store locked");
    await click(buttonText(root, "Retry"));
    await settle(4);
    expect(modelAllowlist).toHaveBeenCalledTimes(2);
    expect(root.textContent).not.toContain("store locked");
  });

  it("is offline without the desktop bridge", async () => {
    delete (window as unknown as { friday?: unknown }).friday;
    const root = await show(createElement(CloudModelsSummary, { onEdit: page.edit }));
    expect(root.textContent).toContain("Preview mode");
  });
});

describe("Cloud models allowlist", () => {
  const list = (root: ParentNode) => byLabel(root, "Cloud models you can allow")!;
  const box = (root: ParentNode, name: string) => byLabel(root, `Include ${name}`);
  const on = (el: HTMLElement | null) => el?.getAttribute("aria-checked") === "true";

  it("selects all free, saves through the one handler and never sets a paid flag itself", async () => {
    const api = fake();
    const root = await show(createElement(CloudSelection, { models: MODELS }));
    await click(buttonText(root, "Select all free"));
    expect(on(box(root, "flash"))).toBe(true);
    expect(on(box(root, "pro"))).toBe(true);
    expect(on(box(root, "gpt"))).toBe(false);
    await click(buttonText(root, "Save selection"));
    await settle(4);
    expect(api["setModelAllowlist"]).toHaveBeenCalledWith({
      ids: ["gemini:flash", "gemini:pro"],
      paidEnabled: false,
    });
    expect(q(root, "[data-allow-status]")?.textContent).toContain(
      "Saved. Only the selected models are ever used.",
    );
    expect(refresh).toHaveBeenCalledWith(true);
    expect(list(root).querySelectorAll("li").length).toBe(4);
  });

  it("refuses paid models until Confirm paid, then includes them", async () => {
    const root = await show(createElement(CloudSelection, { models: MODELS }));
    await click(buttonText(root, "Select all paid"));
    expect(q(root, "[data-allow-status]")?.textContent).toContain(
      "Paid models stay off until you confirm",
    );
    expect(on(box(root, "gpt"))).toBe(false);
    await click(byLabel(root, "Confirm paid models"));
    expect(byLabel(root, "Confirm paid models")?.getAttribute("aria-pressed")).toBe("true");
    await click(buttonText(root, "Select both"));
    expect(on(box(root, "gpt"))).toBe(true);
    expect(on(box(root, "flash"))).toBe(true);
  });

  it("shows an allowed paid model as waiting for paid access, with the reason and no way around it", async () => {
    const root = await show(createElement(CloudSelection, { models: MODELS }));
    await click(box(root, "gpt"));
    const item = box(root, "gpt")!.closest("li")!;
    expect(item.textContent).toContain("Allowed - waiting for paid access");
    expect(item.textContent).toContain("Paid access is off");
    const free = box(root, "flash")!.closest("li")!;
    expect(free.textContent).not.toContain("waiting for paid access");
    const notChosen = box(root, "x")!.closest("li")!;
    expect(notChosen.textContent).toContain("Not selected");
    expect(notChosen.textContent).not.toContain("Allowed - waiting");
  });

  it("reports a save that failed and keeps the choice so nothing is lost", async () => {
    fake({
      setModelAllowlist: vi.fn(async () => {
        throw new Error("disk full");
      }),
    });
    const root = await show(createElement(CloudSelection, { models: MODELS }));
    await click(box(root, "flash"));
    await click(buttonText(root, "Save selection"));
    await settle(4);
    expect(q(root, "[data-allow-status]")?.textContent).toContain("Not saved: disk full");
    expect(on(box(root, "flash"))).toBe(true);
    await click(buttonText(root, "Discard changes"));
    expect(on(box(root, "flash"))).toBe(false);
  });

  it("filters by search and shows an empty state when nothing matches or nothing is known", async () => {
    const root = await show(createElement(CloudSelection, { models: MODELS }));
    await typeInto(byLabel(root, "Search cloud models"), "pro");
    expect(list(root).querySelectorAll("li")).toHaveLength(1);
    await typeInto(byLabel(root, "Search cloud models"), "zzz");
    expect(root.textContent).toContain("No cloud model matches.");
    await view!.unmount();
    view = await mount(createElement(CloudSelection, { models: [] }));
    await settle(4);
    expect(view.container.textContent).toContain("No cloud models detected yet.");
  });
});

describe("Connect a cloud provider", () => {
  it("draws the provider list from the registry, with a write-only key field", async () => {
    const root = await show(createElement(ConnectPanel, { state: engine.getSnapshot() }));
    const select = q(root, "#connect-provider") as HTMLSelectElement;
    expect(select.options.length).toBeGreaterThan(5);
    const key = q(root, "#connect-key") as HTMLInputElement;
    expect(key.type).toBe("password");
    expect(key.placeholder).toBe("sk-...");
    expect(key.value).toBe("");
    expect(root.textContent).toContain("never shown");
  });

  it("reports a missing key inline, without calling the engine", async () => {
    const connect = vi.spyOn(engine, "connectProvider");
    const root = await show(createElement(ConnectPanel, { state: engine.getSnapshot() }));
    await click(buttonText(root, "Connect"));
    expect(connect).not.toHaveBeenCalled();
    expect(q(root, "[data-connect-status]")?.textContent).toContain("did not connect");
  });

  it("clears the key field on Connect and reports the provider's refusal inline", async () => {
    const connect = vi
      .spyOn(engine, "connectProvider")
      .mockResolvedValue({ ok: false, models: 0, error: "401 invalid key" });
    const root = await show(createElement(ConnectPanel, { state: engine.getSnapshot() }));
    const key = q(root, "#connect-key") as HTMLInputElement;
    await typeInto(key, "sk-secret-value");
    await click(buttonText(root, "Connect"));
    await settle(4);
    expect(connect.mock.calls[0]![1]).toBe("sk-secret-value");
    expect(key.value).toBe("");
    const status = q(root, "[data-connect-status]")!;
    expect(status.textContent).toContain("did not connect: 401 invalid key");
    expect(status.querySelector("[role=alert]")).not.toBeNull();
    expect(root.textContent).not.toContain("sk-secret-value");
  });

  it("reports a successful connect with the model count and refreshes the list", async () => {
    vi.spyOn(engine, "connectProvider").mockResolvedValue({ ok: true, models: 3, error: null });
    const root = await show(createElement(ConnectPanel, { state: engine.getSnapshot() }));
    await typeInto(q(root, "#connect-key"), "sk-abc");
    await click(buttonText(root, "Connect"));
    await settle(4);
    expect(q(root, "[data-connect-status]")?.textContent).toMatch(/connected: 3 models found/);
    expect(refresh).toHaveBeenCalledWith(true);
  });

  it("preselects the provider a card asked for, and Test needs a stored key", async () => {
    const root = await show(createElement(ConnectPanel, { state: engine.getSnapshot() }));
    expect((buttonText(root, "Test") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => connectIntent.ask("gemini"));
    await settle(2);
    expect((q(root, "#connect-provider") as HTMLSelectElement).value).toBe("gemini");
  });

  it("saves the models-to-use choice through the billing handler and says so", async () => {
    const tier = vi.spyOn(billing, "setProviderTier").mockResolvedValue(undefined);
    const root = await show(
      createElement(ConnectPanel, { state: { ...engine.getSnapshot(), bridge: "desktop" } }),
    );
    const select = q(root, "#connect-tier") as HTMLSelectElement;
    await act(async () => {
      select.value = "free";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle(3);
    expect(tier).toHaveBeenCalledWith(expect.any(String), "free");
    expect(q(root, "[data-connect-status]")?.textContent).toContain("free models only");
    expect(root.textContent).toContain("A stored key is not permission to spend.");
  });
});
