/**
 * The privacy firewall in recall: a row that must stay on this PC (SENSITIVE, marked local-only, or words the firewall
 * classes SENSITIVE) never reaches a recall that a cloud model will read: not in its lines, not in its used ids, not in
 * its withheld list. A local model may have it. FTS cannot smuggle one back in.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  recallMemory,
  recallMemoryNow,
  staysLocal,
} from "../../src/lib/friday/brain/memory-recall";
import { memory } from "../../src/lib/friday/self/memory-engine";
import { stubStoreMode, teach } from "./helpers/recall-fixture";
import { vi } from "vitest";

// A secret-looking value is built from parts so no scanner sees a literal one in this file.
const decoyKey = ["sk", "live", "0123456789abcdefABCDEF"].join("-");

function corpus() {
  memory.resetForTests();
  teach("Clinic visit", "the owner's blood pressure reading discussed with the doctor");
  teach("Home network", "the owner keeps the router notes in the blue folder", {
    tags: ["local-only"],
  });
  teach("Access", `the owner pasted ${decoyKey} into the notes for the router`);
  teach("Router notes", "the router is in the hall and restarts nightly");
  const find = (title: string) => memory.getSnapshot().items.find((item) => item.title === title);
  // The vault seals a SENSITIVE row's words on a real desktop; here the engine row carries the mark, which is all the
  // recall firewall reads.
  find("Clinic visit")!.sensitivity = "sensitive";
  return find;
}

describe("recall and the privacy firewall", () => {
  let find: ReturnType<typeof corpus>;
  beforeEach(() => {
    find = corpus();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("classes the three kinds of private row, and not an ordinary one", () => {
    expect(staysLocal(find("Clinic visit")!)).toBe(true);
    expect(staysLocal(find("Home network")!)).toBe(true);
    expect(staysLocal(find("Access")!)).toBe(true);
    expect(staysLocal(find("Router notes")!)).toBe(false);
  });

  it("a cloud turn never receives a private row, its words or its id", () => {
    const result = recallMemoryNow({
      prompt: "router notes blood pressure doctor folder",
      forCloud: true,
      k: 8,
      record: false,
    });
    const text = JSON.stringify({
      lines: result.lines,
      used: result.used,
      withheld: result.withheld,
      hits: result.hits.map((hit) => hit.item.id),
    });
    for (const title of ["Clinic visit", "Home network", "Access"]) {
      expect(text).not.toContain(find(title)!.id);
      expect(text).not.toContain(find(title)!.text);
    }
    expect(text).not.toContain(decoyKey);
    expect(result.lines.join("\n")).toContain("Router notes");
    expect(result.cloudBlocked).toBeGreaterThan(0);
  });

  it("a local turn may have them", () => {
    const result = recallMemoryNow({
      prompt: "router notes blood pressure doctor folder",
      forCloud: false,
      k: 8,
      record: false,
    });
    const titles = result.hits.map((hit) => hit.item.title);
    expect(titles).toEqual(
      expect.arrayContaining(["Clinic visit", "Home network", "Router notes"]),
    );
    expect(result.cloudBlocked).toBe(0);
  });

  it("FTS cannot bring a private row back into a cloud recall", async () => {
    stubStoreMode("dual");
    const clinic = find("Clinic visit")!;
    const result = await recallMemory({
      prompt: "router notes",
      forCloud: true,
      ftsSearch: async () => [clinic, find("Access")!],
      vectorHits: [{ title: clinic.title, snippet: clinic.text, score: 0.9, id: clinic.id }],
      record: false,
    });
    expect(JSON.stringify(result.used)).not.toContain(clinic.id);
    expect(result.lines.join("\n")).not.toContain(clinic.text);
    expect(result.lines.join("\n")).not.toContain(decoyKey);
    expect(result.hits.map((hit) => hit.item.title)).toContain("Router notes");
  });

  it("a cloud recall does not count a blocked row as used", () => {
    const before = find("Clinic visit")!.uses;
    recallMemoryNow({ prompt: "blood pressure doctor", forCloud: true });
    expect(find("Clinic visit")!.uses).toBe(before);
    expect(memory.lastRetrieval().ids).not.toContain(find("Clinic visit")!.id);
  });

  it("a recall that does not say where the turn goes is treated as a cloud turn", () => {
    const result = recallMemoryNow({
      prompt: "router notes blood pressure doctor folder",
      k: 8,
      record: false,
    });
    const text = JSON.stringify({ lines: result.lines, hits: result.hits.map((h) => h.item.id) });
    for (const title of ["Clinic visit", "Home network", "Access"]) {
      expect(text).not.toContain(find(title)!.id);
      expect(text).not.toContain(find(title)!.text);
    }
    expect(result.cloudBlocked).toBeGreaterThan(0);
    expect(result.lines.join("\n")).toContain("Router notes");
  });

  it("the async recall defaults the same way, and an explicit local caller keeps the rows", async () => {
    stubStoreMode("dual");
    const request = { prompt: "router notes blood pressure doctor folder", k: 8, record: false };
    const cloud = await recallMemory(request);
    expect(cloud.hits.map((hit) => hit.item.title)).not.toContain("Home network");
    expect(cloud.cloudBlocked).toBeGreaterThan(0);
    const local = await recallMemory({ ...request, forCloud: false });
    expect(local.hits.map((hit) => hit.item.title)).toContain("Home network");
    expect(local.cloudBlocked).toBe(0);
  });
});
