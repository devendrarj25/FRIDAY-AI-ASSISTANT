/**
 * The owner's spending cap, from the price table to the refusal: what a call costs, what is counted, when the next paid
 * call is refused and in which words, and how the main process and the kernel are joined. Unknown is never 0. The clock
 * is given, no network and no real key.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { plainFailure } from "../../src/lib/friday/brain/failure-text";
import { capAmount, spentLines } from "../../src/lib/friday/models-limits";

const require = createRequire(import.meta.url);
const router = require("../../electron/model-router.cjs");
const usage = require("../../electron/model-usage.cjs");
const access = require("../../electron/model-access.cjs");
const firewall = require("../../electron/billing-firewall.cjs");
const { createVoiceCloud } = require("../../electron/voice-cloud.cjs");
const main = readFileSync(new URL("../../electron/main.cjs", import.meta.url), "utf8");

const NOON = new Date(2026, 5, 15, 12).getTime();
const NEXT_DAY = new Date(2026, 5, 16, 0, 1).getTime();
const NEXT_MONTH = new Date(2026, 6, 1, 0, 1).getTime();
const open = { paidAccess: true, autoPaidUsage: true };
const paid = (id: string, extra = {}) => {
  const [providerId, modelName] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
  return {
    id,
    type: "cloud",
    access: "paid",
    meta: { kind: "cloud", providerId, modelName },
    ...extra,
  };
};
const guard = (model: unknown, budget: unknown) =>
  firewall.guardProviderRequest({ model, billing: open, explicitPaid: true, budget, now: NOON });

describe("what a call costs", () => {
  it("comes from the official table, per million tokens", () => {
    const price = access.usdPerMillion(paid("openai:gpt-6.2-sol"), NOON);
    expect(price).toEqual({ input: 2, output: 10 });
    expect(usage.costUsd(price, { promptTokens: 500_000, completionTokens: 100_000 })).toBe(2);
    expect(access.usdPerMillion({ id: "groq:openai/gpt-oss-120b" }, NOON)).toEqual({
      input: 0.33,
      output: 0.71,
    });
    expect(access.usdPerMillion(paid("anthropic:claude-haiku-4-5-20251001"), NOON)).toEqual({
      input: 1,
      output: 5,
    });
  });

  it("turns a catalogue's price per token into the same unit", () => {
    const row = paid("openrouter:some/model", {
      catalogue: { pricing: { prompt: "0.000002", completion: "0.000008", request: "0" } },
    });
    const price = access.usdPerMillion(row, NOON);
    expect(price.input).toBeCloseTo(2, 9);
    expect(price.output).toBeCloseTo(8, 9);
  });

  it("is unknown, never 0, when nobody publishes it or a fee stands beside the tokens", () => {
    const unknown = [
      paid("mistral:mistral-large-latest"),
      paid("openai:gpt-image-9"),
      paid("groq:whisper-large-v3"),
      paid("openrouter:x/y", {
        catalogue: { pricing: { prompt: "0.1", completion: "0.1", request: "0.01" } },
      }),
      paid("openai:gpt-6.2-sol", {
        meta: { providerId: "openai", modelName: "gpt-6.2-sol", customEndpoint: true },
      }),
    ];
    for (const model of unknown) expect(access.usdPerMillion(model, NOON), model.id).toBeNull();
    expect(usage.costUsd(null, { promptTokens: 1000 })).toBeNull();
  });
});

describe("the count", () => {
  it("adds up over the day and the month of this PC and starts again with each", () => {
    let budget: unknown = { perDayUsd: 1, perMonthUsd: 5 };
    for (const usd of [0.4, 0.3]) {
      budget = router.recordSpend(budget, { usd, at: NOON, modelId: "openai:a" }).budget;
    }
    expect(router.budgetDecision(budget, 0, NOON)).toMatchObject({
      spentDayUsd: 0.7,
      spentMonthUsd: 0.7,
      allows: true,
    });
    expect(router.budgetDecision(budget, 0, NEXT_DAY)).toMatchObject({
      spentDayUsd: 0,
      spentMonthUsd: 0.7,
    });
    expect(router.budgetDecision(budget, 0, NEXT_MONTH)).toMatchObject({ spentMonthUsd: 0 });
  });

  it("keeps a call without a price apart instead of adding 0 dollars", () => {
    const { ok, budget } = router.recordSpend({}, { usd: null, at: NOON, modelId: "mistral:x" });
    expect(ok).toBe(true);
    expect(router.budgetDecision(budget, 0, NOON)).toMatchObject({
      spentDayUsd: 0,
      unpricedMonth: 1,
    });
    expect(router.recordSpend({}, { usd: NaN, at: NOON, modelId: "a" }).ok).toBe(false);
    const lines = spentLines(router.budgetDecision(budget, 0, NOON));
    expect(lines.join(" ")).toContain("Not in this sum: 1 paid call");
  });

  it("counts without a cap too, and a count alone is no cap", () => {
    const { budget } = router.recordSpend(null, { usd: 3, at: NOON, modelId: "openai:a" });
    expect(router.budgetDecision(budget, 0, NOON)).toMatchObject({
      configured: false,
      allows: true,
      spentDayUsd: 3,
    });
  });
});

describe("the refusal", () => {
  const spent = (perDayUsd: number | null, usd: number, perMonthUsd: number | null = null) =>
    router.recordSpend({ perDayUsd, perMonthUsd }, { usd, at: NOON, modelId: "openai:a" }).budget;

  it("stops a paid call at the cap of the day or the month, and says which and how much", () => {
    const model = paid("openai:gpt-6.2-sol");
    const day = guard(model, router.budgetDecision(spent(1, 1.02), 0, NOON));
    expect(day).toMatchObject({ allowed: false, blockKind: "budget" });
    expect(day.reason).toContain("the daily cap of $1.00 is reached ($1.02 spent)");
    const month = guard(model, router.budgetDecision(spent(null, 5, 5), 0, NOON));
    expect(month.reason).toContain("the monthly cap of $5.00 is reached");
    expect(guard(model, router.budgetDecision(spent(1, 0.5), 0, NOON)).allowed).toBe(true);
    // The day is over: the same record lets the next call out.
    expect(guard(model, router.budgetDecision(spent(1, 1.02), 0, NEXT_DAY)).allowed).toBe(true);
  });

  it("stops a call that could pass the cap before it is sent, and a cap of 0 stops every one", () => {
    const near = router.budgetDecision(spent(1, 0.98), 0.05, NOON);
    expect(guard(paid("openai:gpt-6.2-sol"), near).reason).toContain("could pass the daily cap");
    expect(router.budgetDecision({ perDayUsd: 0 }, 0, NOON).allows).toBe(false);
  });

  it("refuses a model without a readable price only while a cap is set", () => {
    const model = paid("mistral:mistral-large-latest");
    const capped = guard(model, router.budgetDecision({ perDayUsd: 10 }, 0, NOON));
    expect(capped).toMatchObject({ allowed: false, blockKind: "budget" });
    expect(capped.reason).toContain("cannot read what this costs");
    expect(guard(model, router.budgetDecision(null, 0, NOON)).allowed).toBe(true);
  });

  it("never stops a local or a free model", () => {
    const reached = router.budgetDecision(spent(1, 9), 0, NOON);
    const local = { id: "ollama:qwen", type: "local", provider: "ollama", meta: { kind: "local" } };
    const free = { id: "x:free", type: "cloud", access: "free" };
    for (const model of [local, free]) expect(guard(model, reached).allowed).toBe(true);
  });

  it("reads as plain words in chat, with the next step", () => {
    const reached = guard(paid("openai:gpt-6.2-sol"), router.budgetDecision(spent(1, 1), 0, NOON));
    expect(plainFailure(firewall.describeBlock(reached, { id: "openai:a" }))).toMatch(
      /spending cap for paid models is reached.*Models > Limits/,
    );
    const unknown = guard(paid("mistral:x"), router.budgetDecision({ perMonthUsd: 1 }, 0, NOON));
    expect(plainFailure(firewall.describeBlock(unknown, { id: "mistral:x" }))).toMatch(
      /no price FRIDAY can read/,
    );
  });

  it("closes paid speech with the cap's own reason, not with 'paid access is off'", () => {
    const reason = firewall.budgetBlock(router.budgetDecision({ perDayUsd: 2 }, 0, NOON), null);
    const prefs = () => ({ cloudVoice: { cloudEnabled: true, allowedProviders: ["sarvam"] } });
    const gate = (paidReason: () => string) =>
      createVoiceCloud({ prefs, getSecret: () => "k", paidUnlocked: () => false, paidReason }).gate(
        "sarvam",
        "speaker",
      );
    expect(gate(() => reason).error).toContain("a spending cap is set");
    expect(gate(() => "paid AI access is off").error).toContain("paid access is off");
  });
});

describe("what he types", () => {
  it("is an amount, none, or refused", () => {
    expect(["2", " $0.50 ", "", "0"].map(capAmount)).toEqual([2, 0.5, null, 0]);
    expect(["two", "-1", "1e9", "1,5"].map(capAmount)).toEqual(Array(4).fill(undefined));
  });
});

describe("the main process", () => {
  const body = (name: string) => {
    const start = main.indexOf(`function ${name}(`);
    return main.slice(start, main.indexOf("\n}\n", start));
  };

  it("collects what the kernel counted before it judges a paid call, and holds the guess for it", () => {
    const authorise = body("authoriseProviderRequest");
    expect(authorise.indexOf("await collectKernelUses()")).toBeGreaterThan(0);
    expect(authorise.indexOf("await collectKernelUses()")).toBeLessThan(
      authorise.indexOf("guardProviderRequest("),
    );
    expect(authorise).toContain("budget: costs ? budgetVerdict(guess) : null");
    expect(authorise).toContain("release: () => spendHolds.delete(hold)");
    expect(body("budgetVerdict")).toContain("spendHolds.values()");
  });

  it("hears of every kernel call, counts it once and gives the kernel the verdict and the prices", () => {
    expect(main).toContain('message.type === "billing.used") void collectKernelUses()');
    expect(body("collectKernelUses")).toContain("row?.seq > kernelUseAck.ack");
    expect(body("pushBillingToKernel")).toContain("budget: kernelBudget()");
    expect(body("syncKernelModels")).toContain("usdPerMillion: modelAccess.usdPerMillion(");
  });

  /** The block of main.cjs that keeps the count, run with a stand-in kernel and settings in memory. */
  const book = (pages: { run: string; uses: object[] }[]) => {
    const from = main.indexOf("/** What calls on their way may still cost");
    const to = main.indexOf("/**\n * Billing safety — authoritative", from);
    expect(from).toBeGreaterThan(0);
    const asked: object[] = [];
    let settings: Record<string, unknown> = {};
    const sent: string[] = [];
    const run = new Function(
      "deps",
      `const { modelRouter, modelUsage, modelAccess, billingFirewall, billingPolicy, readSettings, writeSettingsAsync,
        send, pushBillingToKernel, kernelRequest, log, billingState } = deps;
       let kernelReady = true; let routableCache = { at: 1, models: [] };
       ${main.slice(from, to)}
       return { modelBudget, budgetVerdict, collectKernelUses, setModelBudget, kernelBudget, paidSpeechUnlocked, spendHolds };`,
    )({
      modelRouter: router,
      modelUsage: usage,
      modelAccess: access,
      billingFirewall: firewall,
      billingPolicy: { paidUnlocked: () => ({ allowed: true, reason: "paid access is on" }) },
      billingState: () => open,
      readSettings: () => settings,
      writeSettingsAsync: (next: Record<string, unknown>) => (settings = next),
      send: (channel: string) => sent.push(channel),
      pushBillingToKernel: async () => undefined,
      kernelRequest: async (_method: string, params: object) => {
        asked.push({ ...params });
        return pages.shift() ?? { run: "b", uses: [] };
      },
      log: () => undefined,
    });
    return { ...run, asked, sent, settings: () => settings };
  };
  const use = (seq: number, modelId: string, promptTokens: number, completionTokens: number) => ({
    seq,
    modelId,
    promptTokens,
    completionTokens,
    at: Date.now(),
  });

  it("counts every row once, also when it is sent again and when the kernel started anew", async () => {
    const row = use(1, "openai:gpt-6.2-sol", 100_000, 10_000); // 0.20 + 0.10
    const main_ = book([
      { run: "a", uses: [row] },
      { run: "a", uses: [row, use(2, "mistral:x", 10, 10)] },
      { run: "b", uses: [row] },
    ]);
    main_.setModelBudget({ perDayUsd: 0.5 });
    for (let i = 0; i < 3; i += 1) await main_.collectKernelUses();
    expect(main_.modelBudget()).toMatchObject({ unpricedDay: 1, allows: false });
    expect(main_.modelBudget().spentDayUsd).toBeCloseTo(0.6, 6);
    expect(main_.asked).toEqual([
      { run: "", ack: 0 },
      { run: "a", ack: 1 },
      { run: "a", ack: 2 },
    ]);
    expect(main_.sent).toContain("models:budget-changed");
    expect(main_.kernelBudget()).toMatchObject({ configured: true, allows: false });
    // The cap goes up: what was spent stays spent.
    main_.setModelBudget({ perDayUsd: 1 });
    expect(main_.modelBudget().spentDayUsd).toBeCloseTo(0.6, 6);
    expect(main_.kernelBudget().leftUsd).toBeCloseTo(0.4, 6);
  });

  it("holds the guess of a call on its way, closes paid speech under a cap and refuses an amount that is none", () => {
    const main_ = book([]);
    expect(main_.paidSpeechUnlocked().allowed).toBe(true);
    main_.setModelBudget({ perDayUsd: 1, perMonthUsd: null });
    expect(main_.paidSpeechUnlocked()).toMatchObject({ allowed: false });
    main_.spendHolds.set(1, 0.7);
    expect(main_.budgetVerdict(0.2).allows).toBe(true);
    expect(main_.budgetVerdict(0.4).allows).toBe(false);
    expect(() => main_.setModelBudget({ perDayUsd: -1 })).toThrow("0 or more");
    expect(() => main_.setModelBudget({ perMonthUsd: "x" })).toThrow("0 or more");
    expect(main_.modelBudget().perDayUsd).toBe(1);
  });

  it("counts health checks, pictures and a paid live talk as well", () => {
    expect(main.match(/countDirectCall\(auth, spec\.id, PROBE_USAGE\)/g)).toHaveLength(2);
    expect(main).toContain("if (picture.ok) countDirectCall(auth, model.id)");
    expect(main).toContain("paid: paidSpeechUnlocked()");
    expect(main).toContain("if (gate.free === false) recordModelSpend(");
  });
});
