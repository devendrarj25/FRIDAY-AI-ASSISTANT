// @vitest-environment jsdom
/**
 * The Limits tab of the Models page, mounted on the real stores (registry, billing, preferences, live router) with only the
 * page context and the jump link stubbed and a fake desktop bridge. It pins what the owner asked for: the privacy
 * firewall is two read-only read-outs with links and no control; turning paid access on (or granting an hour of it)
 * asks first, every change is read back and a change that did not stick says so; the budget and voice paid rows are
 * read-only; Refresh now and Verify capabilities do the real work and show the result (a capability check runs only on
 * a free-verified model); the cost policy writes the one stored setting and reports a failed write; the usage reset
 * asks first; and the tab's warning dot follows paid access, the kill switch and the cap.
 */
import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, mount, mountInRouter, settle, type Mounted } from "./helpers/dom-mount";

const page = vi.hoisted(() => ({
  jump: vi.fn(),
  bridge: "desktop" as "desktop" | "browser",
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
    DropdownMenuItem: Pass,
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
    useModelsPage: () => {
      const state = useModels();
      return {
        state: { ...state, bridge: page.bridge },
        registry: useModelRegistry(),
        catalogueNote: "Catalogue status is not loaded yet.",
        catalogueChanges: ["added model x"],
        setCatalogueNote: page.setNote,
        setCatalogueChanges: page.setChanges,
        loadKnowledge: vi.fn(),
        knowledgeLines: [],
      };
    },
  };
});

import { billing } from "../../src/lib/friday/billing";
import { modelLive } from "../../src/lib/friday/model-live";
import { modelRegistry, type RegistryModel } from "../../src/lib/friday/model-registry";
import { preferences } from "../../src/lib/friday/preferences";
import { useBilling } from "../../src/lib/friday/use-billing";
import { BillingPanel } from "../../src/components/friday/models/BillingPanel";
import { CostPolicy } from "../../src/components/friday/models/CostPolicy";
import { FreeTierDecisions } from "../../src/components/friday/models/FreeTierDecisions";
import { PrivacyFirewall } from "../../src/components/friday/models/PrivacyFirewall";
import { UsageSpend } from "../../src/components/friday/models/UsageSpend";
import { CatalogueStatus } from "../../src/components/friday/models/blocks/CatalogueStatus";
import {
  budgetStore,
  useLimitsWarning,
} from "../../src/components/friday/models/limits/use-budget";
import { knowledgeStore } from "../../src/components/friday/models/limits/knowledge-store";

type Emitter = { emit(patch: Record<string, unknown>): void };
const patch = (p: Record<string, unknown>) => (modelRegistry as unknown as Emitter).emit(p);
const patchBilling = (p: Record<string, unknown>) => (billing as unknown as Emitter).emit(p);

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
    available: true,
    eligible: true,
    visibility: "show",
    ...over,
  }) as unknown as RegistryModel;

const MODELS = [
  row("gemini:flash"),
  row("openai:gpt", { access: "paid", visibility: "hide", reason: "paid-off" }),
  row("groq:llama", {
    accessRecord: { verification: "VERIFIED", evidence: { source: "owner_declared" } },
  }),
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
  policy: "free-preferred",
  showAll: false,
});

const BILL_OFF = {
  paidAccess: false,
  autoPaidUsage: false,
  killSwitch: false,
  grantScope: "off",
  grantUntil: 0,
};
const record = (b: Record<string, unknown>) => ({
  billing: b,
  policy: b["paidAccess"] ? "allow-paid" : "free-preferred",
  requestedPolicy: "free-preferred",
  summary: "summary",
});

type Fake = Record<string, ReturnType<typeof vi.fn>>;
const fake = (extra: Fake = {}): Fake => {
  const api: Fake = {
    billingPolicy: vi.fn(async () => record(BILL_OFF)),
    setBillingPolicy: vi.fn(async (v: Record<string, unknown>) => record({ ...BILL_OFF, ...v })),
    setPaidKillSwitch: vi.fn(async (on: boolean) => record({ ...BILL_OFF, killSwitch: on })),
    grantPaidUsage: vi.fn(async (scope: string) =>
      record({
        ...BILL_OFF,
        grantScope: scope,
        grantUntil: scope === "session" ? Date.now() + 3_600_000 : 0,
      }),
    ),
    modelBudget: vi.fn(async () => ({ allows: true, reason: "within it", configured: false })),
    knowledgeStatus: vi.fn(async () => [
      {
        id: "gemini",
        source: "https://x",
        sourceName: "Gemini pricing",
        basis: "official page",
        checkedAt: 1,
        ageMs: 86_400_000,
        state: "cached",
      },
    ]),
    catalogueRefresh: vi.fn(async () => ({ knowledge: { applied: ["gemini"] } })),
    catalogueStatus: vi.fn(async () => ({ summary: "3 models", changes: ["added model x"] })),
    verifyCapabilities: vi.fn(async () => ({ ok: true })),
    setModelUsagePolicy: vi.fn(async (policy: string) => ({ policy })),
    modelLiveStatus: vi.fn(async () => ({
      at: 1_000,
      models: [],
      totals: { requests: 7, tokens: 900, todayTokens: 0 },
      decisions: [],
    })),
    resetModelUsage: vi.fn(async () => ({ ok: true })),
    ...extra,
  };
  (window as unknown as { friday?: unknown }).friday = api;
  return api;
};

let view: (Mounted & { path?: () => string }) | null = null;
let refresh: ReturnType<typeof vi.spyOn>;
const show = async (element: ReturnType<typeof createElement>, router = false) => {
  view = router ? await mountInRouter(element) : await mount(element);
  await settle(8);
  return view.container;
};
const q = (root: ParentNode, selector: string) => root.querySelector<HTMLElement>(selector);
const byLabel = (root: ParentNode, label: string) => q(root, `[aria-label="${label}"]`);
const buttonText = (root: ParentNode, text: string) =>
  [...root.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.trim() === text) ??
  null;
const dialogButton = (text: string) =>
  [...document.body.querySelectorAll<HTMLElement>("[role=alertdialog] button")].find(
    (b) => b.textContent === text,
  ) ?? null;
const switchOf = (root: ParentNode, label: string) =>
  [...root.querySelectorAll("label")]
    .find((l) => l.textContent?.includes(label))
    ?.querySelector<HTMLElement>("[role=switch]") ?? null;

beforeEach(async () => {
  window.scrollTo = () => undefined;
  page.bridge = "desktop";
  page.jump.mockReset();
  page.setNote.mockReset();
  page.setChanges.mockReset();
  refresh = vi.spyOn(modelRegistry, "refresh").mockResolvedValue(undefined);
  knowledgeStore.reset();
  budgetStore.reset();
  patch(base());
  patchBilling({ billing: BILL_OFF, bridge: "preview" });
  preferences.setVoice({ privacyMode: false });
  fake();
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  refresh.mockRestore();
  vi.restoreAllMocks();
  delete (window as unknown as { friday?: unknown }).friday;
  preferences.setVoice({ privacyMode: false });
  patch({ ...base(), models: [], at: 0 });
});

describe("Privacy firewall", () => {
  it("is two read-only read-outs with no control, and says what is never sent to the cloud", async () => {
    const root = await show(createElement(PrivacyFirewall), true);
    expect(root.textContent).toContain(
      "SENSITIVE content never goes to a cloud model, search or connector.",
    );
    const rows = [...root.querySelectorAll<HTMLElement>("[data-privacy-row]")].map(
      (r) => r.dataset["privacyRow"],
    );
    expect(rows).toEqual(["Chat", "Voice"]);
    expect(
      root.querySelectorAll("input, select, [role=switch], [role=checkbox], [role=radio]"),
    ).toHaveLength(0);
    expect(root.textContent).toContain("Nothing on this page can switch privacy off.");
    expect(root.textContent).toContain("Models on this PC stay available");
  });

  it("follows the quality target for chat and the voice preference for voice, and names what it refuses", async () => {
    const root = await show(createElement(PrivacyFirewall), true);
    expect(q(root, "[data-privacy-row='Chat']")?.textContent).toContain("Standard");
    expect(q(root, "[data-privacy-refused]")?.textContent).toContain(
      "no cloud model is refused by privacy",
    );
    patch({ qualityTarget: "private" });
    await act(async () => preferences.setVoice({ privacyMode: true }));
    await settle(3);
    expect(q(root, "[data-privacy-row='Chat']")?.textContent).toContain("Private");
    expect(q(root, "[data-privacy-row='Voice']")?.textContent).toContain("Privacy mode on");
    expect(q(root, "[data-privacy-refused]")?.textContent).toMatch(
      /Refused right now:\s*2 cloud models/,
    );
  });

  it("opens the Settings page that owns each setting", async () => {
    const root = await show(createElement(PrivacyFirewall), true);
    await click(byLabel(root, "Open Settings > AI settings for chat privacy"));
    await settle(4);
    expect((view as { path: () => string }).path()).toBe("/settings");
  });
});

describe("Billing safety", () => {
  it("starts with paid access off, no warning, and the key rule in words", async () => {
    const root = await show(createElement(BillingPanel), true);
    expect(switchOf(root, "Paid AI access")?.getAttribute("aria-checked")).toBe("false");
    expect(q(root, "[data-paid-warning]")).toBeNull();
    expect(root.textContent).toContain("A stored key is not permission to spend.");
    expect(q(root, "[data-voice-paid]")?.textContent).toContain("Off");
  });

  it("asks before turning paid access on, writes through the billing handler, and shows the warning", async () => {
    const api = fake();
    const root = await show(createElement(BillingPanel), true);
    await click(switchOf(root, "Paid AI access"));
    expect(api["setBillingPolicy"]).not.toHaveBeenCalled();
    await click(dialogButton("Keep it off"));
    expect(api["setBillingPolicy"]).not.toHaveBeenCalled();
    await click(switchOf(root, "Paid AI access"));
    await click(dialogButton("Turn paid access on"));
    await settle(4);
    expect(api["setBillingPolicy"]).toHaveBeenCalledWith({ paidAccess: true });
    expect(q(root, "[data-paid-warning]")?.textContent).toContain("can bill your account");
    expect(q(root, "[data-billing-status]")?.textContent).toContain("Paid AI access is on");
  });

  it("turning paid access off needs no question", async () => {
    patchBilling({ billing: { ...BILL_OFF, paidAccess: true } });
    const api = fake({
      billingPolicy: vi.fn(async () => record({ ...BILL_OFF, paidAccess: true })),
    });
    const root = await show(createElement(BillingPanel), true);
    await click(switchOf(root, "Paid AI access"));
    await settle(4);
    expect(api["setBillingPolicy"]).toHaveBeenCalledWith({ paidAccess: false });
    expect(q(root, "[data-paid-warning]")).toBeNull();
  });

  it("reads the change back and says so when it did not stick", async () => {
    fake({ setBillingPolicy: vi.fn(async () => record(BILL_OFF)) });
    const root = await show(createElement(BillingPanel), true);
    await click(switchOf(root, "Paid AI access"));
    await click(dialogButton("Turn paid access on"));
    await settle(4);
    expect(q(root, "[data-billing-status] [role=alert]")?.textContent).toContain(
      "Paid AI access did not change.",
    );
  });

  it("reports a failing write instead of staying silent", async () => {
    fake({
      setPaidKillSwitch: vi.fn(async () => {
        throw new Error("locked");
      }),
    });
    const root = await show(createElement(BillingPanel), true);
    await click(switchOf(root, "Emergency kill switch"));
    await settle(4);
    expect(q(root, "[data-billing-status] [role=alert]")?.textContent).toContain(
      "The kill switch did not change. locked",
    );
  });

  it("the kill switch locks paid access, and a 1-hour grant asks first and can be revoked", async () => {
    const api = fake();
    const root = await show(createElement(BillingPanel), true);
    await click(buttonText(root, "Allow paid for 1 hour"));
    expect(api["grantPaidUsage"]).not.toHaveBeenCalled();
    await click(dialogButton("Allow for 1 hour"));
    await settle(4);
    expect(api["grantPaidUsage"]).toHaveBeenCalledWith("session");
    expect(q(root, "[data-billing-facts]")?.textContent).toContain("1-hour grant ends at");
    await click(buttonText(root, "Revoke grant"));
    await settle(4);
    expect(api["grantPaidUsage"]).toHaveBeenLastCalledWith("off");
    expect(q(root, "[data-billing-facts]")?.textContent).toContain("No grant is active.");
  });

  it("shows the budget verdict and the voice paid use as read-only rows, with a link to Settings > Voice", async () => {
    fake({
      modelBudget: vi.fn(async () => ({
        allows: false,
        reason: "monthly cap spent",
        configured: true,
      })),
    });
    const root = await show(createElement(BillingPanel), true);
    expect(q(root, "[data-budget-line]")?.textContent).toContain("Cap reached");
    expect(q(root, "[data-budget-line]")?.textContent).not.toMatch(/\$\s?\d/);
    expect(q(root, "[data-voice-paid]")?.querySelector("[role=switch], input")).toBeNull();
    await click(buttonText(root, "Open Settings > Voice"));
    await settle(4);
    expect((view as { path: () => string }).path()).toBe("/settings");
  });

  it("sets a cap per day and month, shows what was counted live, and refuses what is no amount", async () => {
    let tell: ((budget: Record<string, unknown>) => void) | null = null;
    const stored: Record<string, unknown> = {
      allows: true,
      reason: "no budget cap is set",
      configured: false,
      perDayUsd: null,
      perMonthUsd: null,
      spentDayUsd: 0.25,
      spentMonthUsd: 3,
      unpricedMonth: 2,
    };
    const setModelBudget = vi.fn(async (caps: Record<string, unknown>) =>
      Object.assign(stored, caps, { configured: true }),
    );
    fake({
      modelBudget: vi.fn(async () => ({ ...stored })),
      setModelBudget,
      onModelBudgetChanged: vi.fn((cb) => {
        tell = cb;
        return () => undefined;
      }),
    });
    const root = await show(createElement(BillingPanel), true);
    const card = () => q(root, "[data-spending-cap]")!;
    expect(card().textContent).toContain("Spent today: $0.25. This month: $3.00.");
    expect(card().textContent).toContain("Not in this sum: 2 paid calls");
    const type = async (at: number, value: string) => {
      const input = card().querySelectorAll("input")[at]!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    const save = () => buttonText(card(), "Save cap") as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    await type(0, "two");
    expect(card().querySelector("[role=alert]")?.textContent).toContain("Write an amount");
    expect(save().disabled).toBe(true);
    await type(0, "2");
    await click(save());
    await settle(4);
    expect(setModelBudget).toHaveBeenCalledWith({ perDayUsd: 2, perMonthUsd: null });
    expect(card().querySelector("[role=status]")?.textContent).toContain("The cap is saved");
    expect(q(root, "[data-budget-line]")?.textContent).toContain("Within cap");
    // A call was counted while the page is open: the words move without a press.
    await act(async () =>
      tell!({
        ...stored,
        allows: false,
        reason: "the daily cap of $2.00 is reached ($2.01 spent)",
        spentDayUsd: 2.01,
      }),
    );
    expect(card().textContent).toContain("Spent today: $2.01");
    expect(q(root, "[data-budget-line]")?.textContent).toContain("Cap reached");
  });

  it("says why a cap was not saved", async () => {
    fake({
      setModelBudget: vi.fn(async () => {
        throw new Error("the disk is full");
      }),
    });
    const root = await show(createElement(BillingPanel), true);
    const input = q(root, "[data-spending-cap] input") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "1");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(buttonText(root, "Save cap"));
    await settle(4);
    expect(q(root, "[data-spending-cap] [role=alert]")?.textContent).toContain("the disk is full");
  });

  it("tells an unreadable budget with Retry, and is offline without the app", async () => {
    const modelBudget = vi
      .fn()
      .mockRejectedValueOnce(new Error("no router"))
      .mockResolvedValue({ allows: true, reason: "ok", configured: false });
    fake({ modelBudget });
    const root = await show(createElement(BillingPanel), true);
    expect(q(root, "[data-budget-line]")?.textContent).toContain(
      "The budget could not be read: no router",
    );
    await click(q(root, "[data-budget-line] button"));
    await settle(4);
    expect(q(root, "[data-budget-line]")?.textContent).toContain("No cap set");
    expect((switchOf(root, "Paid AI access") as HTMLButtonElement).disabled).toBe(false);
    await view!.unmount();
    delete (window as unknown as { friday?: unknown }).friday;
    patchBilling({ bridge: "preview" });
    view = await mountInRouter(createElement(BillingPanel));
    await settle(6);
    expect((switchOf(view.container, "Paid AI access") as HTMLButtonElement).disabled).toBe(true);
    expect(view.container.textContent).toContain("Preview mode");
  });
});

describe("Free proof and catalogue", () => {
  it("Refresh now re-reads the pricing pages and shows the result and the changes", async () => {
    const api = fake();
    const root = await show(createElement(CatalogueStatus));
    expect(byLabel(root, "Pricing evidence")!.querySelectorAll("li")).toHaveLength(1);
    expect(root.textContent).toContain("Cached");
    await click(buttonText(root, "Refresh now"));
    await settle(8);
    expect(api["catalogueRefresh"]).toHaveBeenCalledTimes(1);
    expect(root.textContent).toContain("Pricing re-read for gemini");
    expect(page.setNote).toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledWith(true);
    expect(byLabel(root, "Catalogue changes")?.textContent).toContain("added model x");
  });

  it("checks capabilities only on a free-verified model that can answer, by its real id", async () => {
    const api = fake();
    const root = await show(createElement(CatalogueStatus));
    const select = byLabel(root, "Model to check") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["gemini:flash", "groq:llama"]);
    await click(buttonText(root, "Verify capabilities"));
    await settle(4);
    expect(api["verifyCapabilities"]).toHaveBeenCalledWith("gemini:flash");
    expect(api["verifyCapabilities"]).not.toHaveBeenCalledWith("");
    expect(q(root, "[data-verify-status]")?.textContent).toContain("answered the capability check");
  });

  it("shows the refusal when the check is refused, and disables the button when no model qualifies", async () => {
    fake({
      verifyCapabilities: vi.fn(async () => ({
        ok: false,
        refused: true,
        reason: "Capability checks run only on a free-verified model.",
      })),
    });
    const root = await show(createElement(CatalogueStatus));
    await click(buttonText(root, "Verify capabilities"));
    await settle(4);
    expect(q(root, "[data-verify-status] [role=alert]")?.textContent).toContain("free-verified");
    patch({ models: [MODELS[1]] });
    await settle(2);
    expect((buttonText(root, "Verify capabilities") as HTMLButtonElement).disabled).toBe(true);
  });

  it("tells an unreadable evidence list with Retry, and offline", async () => {
    const knowledgeStatus = vi
      .fn()
      .mockRejectedValueOnce(new Error("cache locked"))
      .mockResolvedValue([]);
    fake({ knowledgeStatus });
    const root = await show(createElement(CatalogueStatus));
    expect(root.textContent).toContain("cache locked");
    await click(buttonText(root, "Retry"));
    await settle(4);
    expect(root.textContent).toContain("No pricing source has been read yet.");
    await view!.unmount();
    knowledgeStore.reset();
    delete (window as unknown as { friday?: unknown }).friday;
    view = await mount(createElement(CatalogueStatus));
    await settle(4);
    // The page banner says "Preview mode" once; this block does not repeat it.
    expect(view.container.textContent).not.toContain("Preview mode");
    expect(view.container.textContent).toContain("Refresh now");
  });
});

describe("Free-tier decisions", () => {
  it("lists what the owner declared, read-only, with one place to change it", async () => {
    const root = await show(createElement(FreeTierDecisions));
    expect(q(root, "[data-decision='groq']")?.textContent).toContain("Marked free by you (1)");
    expect(root.querySelector("input, select, [role=switch]")).toBeNull();
    await click(buttonText(root, "Change on the provider card"));
    expect(page.jump).toHaveBeenCalledWith({ section: "cloud", open: "providers" });
  });

  it("says 0 owner-declared when there are none and links to the provider list", async () => {
    patch({ models: [MODELS[0]] });
    const root = await show(createElement(FreeTierDecisions));
    expect(root.textContent).toContain("0 owner-declared free models.");
    await click(buttonText(root, "Open Cloud > All cloud providers"));
    expect(page.jump).toHaveBeenCalledWith({ section: "cloud", open: "providers" });
  });
});

describe("Cost policy", () => {
  it("offers the four stored policies, writes the choice and says it is the Settings > AI setting", async () => {
    const api = fake();
    const root = await show(createElement(CostPolicy));
    const tabs = [...root.querySelectorAll<HTMLElement>("[role=tab]")].map((t) =>
      t.textContent?.trim(),
    );
    expect(tabs).toEqual(["Free only", "Free first", "Paid", "Paid only"]);
    await click(buttonText(root, "Paid"));
    await settle(6);
    expect(api["setModelUsagePolicy"]).toHaveBeenCalledWith("allow-paid");
    expect(modelRegistry.getSnapshot().policy).toBe("allow-paid");
    expect(root.textContent).toContain("Same setting as Settings > AI");
  });

  it("says when a paid policy is not in force because paid access is off", async () => {
    patch({ policy: "allow-paid" });
    patchBilling({ policy: "free-preferred", bridge: "desktop" });
    const root = await show(createElement(CostPolicy));
    expect(q(root, "[data-policy-effect]")?.textContent).toContain("applies Free first");
  });

  it("reports a failed write and reads the stored value back", async () => {
    fake({
      setModelUsagePolicy: vi.fn(async () => {
        throw new Error("write refused");
      }),
    });
    const root = await show(createElement(CostPolicy));
    await click(buttonText(root, "Free only"));
    await settle(6);
    expect(root.querySelector("[role=alert]")?.textContent).toContain(
      "The cost policy was not saved: write refused",
    );
    expect(refresh).toHaveBeenCalledWith(true);
  });
});

describe("Usage and spend", () => {
  it("asks before it resets the counts, then resets through the one store and reads again", async () => {
    const api = fake();
    await modelLive.refresh();
    const root = await show(createElement(UsageSpend));
    expect(root.textContent).toContain("7 requests");
    await click(byLabel(root, "Reset all usage counts"));
    expect(api["resetModelUsage"]).not.toHaveBeenCalled();
    await click(dialogButton("Keep the counts"));
    expect(api["resetModelUsage"]).not.toHaveBeenCalled();
    await click(byLabel(root, "Reset all usage counts"));
    await click(dialogButton("Reset counts"));
    await settle(4);
    expect(api["resetModelUsage"]).toHaveBeenCalledTimes(1);
  });

  it("says a reset that failed", async () => {
    fake({
      resetModelUsage: vi.fn(async () => {
        throw new Error("db busy");
      }),
    });
    await modelLive.refresh();
    const root = await show(createElement(UsageSpend));
    await click(byLabel(root, "Reset all usage counts"));
    await click(dialogButton("Reset counts"));
    await settle(4);
    expect(root.querySelector("[role=alert]")?.textContent).toContain("db busy");
  });
});

describe("the Limits tab warning dot", () => {
  const Probe = () => createElement("p", { "data-dot": "" }, useLimitsWarning() ?? "none");
  const Bill = () => {
    useBilling();
    return createElement(Probe);
  };

  it("is clear when nothing needs attention", async () => {
    const root = await show(createElement(Bill));
    expect(q(root, "[data-dot]")?.textContent).toBe("none");
  });

  it("follows paid access, the kill switch and a reached budget cap", async () => {
    const root = await show(createElement(Bill));
    await act(async () => patchBilling({ billing: { ...BILL_OFF, paidAccess: true } }));
    expect(q(root, "[data-dot]")?.textContent).toBe("Paid access is on");
    await act(async () => patchBilling({ billing: { ...BILL_OFF, killSwitch: true } }));
    expect(q(root, "[data-dot]")?.textContent).toContain("kill switch");
    await act(async () => patchBilling({ billing: BILL_OFF }));
    expect(q(root, "[data-dot]")?.textContent).toBe("none");
    fake({
      modelBudget: vi.fn(async () => ({ allows: false, reason: "cap spent", configured: true })),
    });
    await act(async () => {
      budgetStore.reset();
      await budgetStore.load();
    });
    await settle(3);
    expect(q(root, "[data-dot]")?.textContent).toContain("cap");
  });
});
