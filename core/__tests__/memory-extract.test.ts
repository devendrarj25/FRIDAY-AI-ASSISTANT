/**
 * The extractor reads what the owner said in English, Roman Hinglish and Devanagari: rules first, an optional LOCAL
 * model second (schema-checked, never a cloud function, never credential-like text), nothing from outside the owner.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  asLocalCompleter,
  extractCandidates,
  extractExplicit,
  extractRuleCandidates,
  getExtractStats,
  parseModelFacts,
  resetExtractStats,
} from "../../src/lib/friday/brain/memory-extract";

const NOW = Date.UTC(2026, 11, 13, 9, 0, 0);

const one = (text: string) => {
  const found = extractRuleCandidates({ text, now: NOW });
  expect(found).toHaveLength(1);
  return found[0]!;
};

describe("rule extraction: triples in three scripts", () => {
  beforeEach(() => resetExtractStats());

  it("English preference, name, relation and home", () => {
    expect(one("I like green tea.")).toMatchObject({
      subject: "user",
      predicate: "likes",
      object: "green tea",
      kind: "preference",
      polarity: "positive",
    });
    expect(one("I don't like cilantro")).toMatchObject({
      predicate: "dislikes",
      object: "cilantro",
      polarity: "negative",
    });
    expect(one("My name is Devendra")).toMatchObject({ predicate: "name", object: "Devendra" });
    expect(one("My sister is Anita")).toMatchObject({ predicate: "sister", object: "Anita" });
    expect(one("I live in Jaipur")).toMatchObject({ predicate: "lives_in", object: "Jaipur" });
  });

  it("Roman Hinglish, including the negation word", () => {
    expect(one("mujhe chai pasand hai")).toMatchObject({
      predicate: "likes",
      object: "chai",
      polarity: "positive",
    });
    expect(one("mujhe coffee pasand nahi")).toMatchObject({
      predicate: "dislikes",
      object: "coffee",
      polarity: "negative",
    });
    expect(one("mera naam Dev hai")).toMatchObject({ predicate: "name", object: "Dev" });
    expect(one("mera bhai Rahul hai")).toMatchObject({ predicate: "brother", object: "Rahul" });
    expect(one("main Jaipur mein rehta hoon")).toMatchObject({
      predicate: "lives_in",
      object: "Jaipur",
    });
  });

  it("Devanagari", () => {
    expect(one("मेरा नाम देव है")).toMatchObject({ predicate: "name", object: "देव" });
    expect(one("मुझे चाय पसंद है")).toMatchObject({ predicate: "likes", object: "चाय" });
    expect(one("मुझे कॉफ़ी पसंद नहीं")).toMatchObject({ predicate: "dislikes", object: "कॉफ़ी" });
    expect(one("मेरा भाई राहुल है")).toMatchObject({ predicate: "brother", object: "राहुल" });
  });

  it("mixed scripts in one turn give one candidate per fact, at most four", () => {
    const found = extractRuleCandidates({
      text: "mera naam Dev hai. मुझे चाय पसंद है. I live in Jaipur. mujhe coffee pasand nahi. I like rain.",
      now: NOW,
    });
    expect(found.map((row) => row.predicate)).toEqual(["name", "likes", "lives_in", "dislikes"]);
  });

  it("the owner asking to remember makes an explicit candidate with the triple", () => {
    const row = extractExplicit("mera bhai Rahul hai", NOW)!;
    expect(row).toMatchObject({
      explicit: true,
      inferred: false,
      subject: "user",
      predicate: "brother",
      object: "Rahul",
      sensitivity: "personal",
    });
    const lead = one("yaad rakhna ki mujhe chai pasand hai");
    expect(lead).toMatchObject({ explicit: true, predicate: "likes", object: "chai" });
    const generic = extractExplicit("the router password hint lives in the blue notebook", NOW)!;
    expect(generic).toMatchObject({ explicit: true, predicate: null, object: null });
  });
});

describe("durable or one-off, and what is not a fact", () => {
  it("a standing rule is durable; a task for now is one-off and short-lived", () => {
    const rule = one("hamesha dark mode mein kaam karna");
    expect(rule).toMatchObject({ durability: "durable", kind: "preference", predicate: "habit" });
    // Read from a line the owner did not ask to be remembered: a guess, so the gate asks first.
    expect(rule.inferred).toBe(true);
    expect(extractExplicit("hamesha dark mode mein kaam karna", NOW)!.inferred).toBe(false);
    const task = extractExplicit("aaj shaam 5 baje Rahul ko call karna", NOW)!;
    expect(task.durability).toBe("one-off");
    expect(task.validUntil).toBe(NOW + 86_400_000);
    expect(
      extractRuleCandidates({ text: "aaj mujhe chai pasand nahi", now: NOW })[0],
    ).toMatchObject({
      durability: "one-off",
    });
  });

  it("a name or a home city is durable even beside a time word", () => {
    expect(one("abhi mera naam Dev hai").durability).toBe("durable");
  });

  it.each([
    "kya mujhe chai pasand hai?",
    "what is my name",
    "mera naam kya hai",
    "hello there",
    "thanks, that worked",
    "ok",
    "open the browser and search for flights",
  ])("%s gives nothing", (text) => {
    expect(extractRuleCandidates({ text, now: NOW })).toEqual([]);
  });

  it("private subjects are marked, in every script", () => {
    expect(extractExplicit("mujhe diabetes hai", NOW)).toMatchObject({
      sensitivity: "sensitive",
      category: "health",
    });
    expect(extractExplicit("मुझे हिंदू धर्म पसंद है", NOW)).toMatchObject({
      sensitivity: "sensitive",
    });
    expect(extractExplicit("my salary is high", NOW)).toMatchObject({
      sensitivity: "sensitive",
      category: "money",
    });
    expect(one("mujhe chai pasand hai").sensitivity).toBe("public");
  });
});

describe("text from outside the owner is never read for facts", () => {
  it.each(["web", "web-search", "screen", "mail", "calendar", "mcp", "tool-output", "transcript"])(
    "origin %s",
    (origin) => {
      resetExtractStats();
      expect(
        extractRuleCandidates({
          text: "the owner prefers dark mode. mujhe chai pasand hai",
          origin,
        }),
      ).toEqual([]);
      expect(getExtractStats().skipped).toBe(1);
    },
  );
});

describe("the optional local model", () => {
  beforeEach(() => resetExtractStats());

  const valid = JSON.stringify({
    facts: [
      {
        text: "Prefers short answers on weekdays",
        subject: "user",
        predicate: "prefers",
        object: "short answers",
        kind: "preference",
        durable: true,
        confidence: 0.95,
        importance: 0.9,
      },
    ],
  });

  it("adds a schema-checked guess, capped below the owner's own confidence", async () => {
    const run = vi.fn(async () => `Sure.\n${valid}`);
    const found = await extractCandidates(
      { text: "I usually want the answer short during the week, you know", now: NOW },
      { complete: asLocalCompleter(run) },
    );
    expect(run).toHaveBeenCalledTimes(1);
    const guess = found.find((row) => row.via === "local-model")!;
    expect(guess).toMatchObject({ inferred: true, explicit: false, kind: "preference" });
    expect(guess.confidence).toBeLessThanOrEqual(0.7);
    expect(getExtractStats().model).toBe(1);
  });

  it.each([
    "no json here",
    "{not json}",
    '{"facts":"nope"}',
    '{"facts":[{"text":"x","kind":"preference"}]}',
    '{"facts":[{"text":"A fact long enough","kind":"launch-missiles"}]}',
  ])("a malformed answer (%s) falls back to the rule result and is counted", async (answer) => {
    const found = await extractCandidates(
      { text: "mujhe chai pasand hai, and other long words here", now: NOW },
      { complete: asLocalCompleter(async () => answer) },
    );
    expect(found.map((row) => row.via)).toEqual(["rule"]);
    expect(getExtractStats().malformed).toBe(1);
  });

  it("a throwing engine also falls back", async () => {
    const found = await extractCandidates(
      { text: "mujhe chai pasand hai, and other long words here", now: NOW },
      {
        complete: asLocalCompleter(async () => {
          throw new Error("engine stopped");
        }),
      },
    );
    expect(found).toHaveLength(1);
    expect(getExtractStats().malformed).toBe(1);
  });

  it("is never called for credential-like text, outside text or a plain function", async () => {
    const run = vi.fn(async () => valid);
    const local = asLocalCompleter(run);
    const decoy = ["my pass", "word is hunter", "2 for the vault"].join("");
    await extractCandidates({ text: decoy, now: NOW }, { complete: local });
    await extractCandidates(
      { text: "a web page says the owner likes tea", origin: "web" },
      { complete: local },
    );
    expect(run).not.toHaveBeenCalled();
    // A bare function (it could be a cloud call) is not a LocalCompleter: the brand is missing, so it is ignored.
    const cloud = vi.fn(async () => valid);
    await extractCandidates(
      { text: "I usually want the answer short during the week, you know", now: NOW },
      { complete: cloud as never },
    );
    expect(cloud).not.toHaveBeenCalled();
  });

  it("parseModelFacts rejects a shape that is wrong in any one row", () => {
    expect(parseModelFacts(valid)).toHaveLength(1);
    expect(parseModelFacts('{"facts":[]}')).toEqual([]);
    expect(parseModelFacts("")).toBeNull();
  });
});
