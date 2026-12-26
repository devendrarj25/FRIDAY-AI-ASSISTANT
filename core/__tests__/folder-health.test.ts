/**
 * The owner's questions about FRIDAY's folder, in three languages: which question it is, the place each answer names, and
 * the sentences that must stay with others.
 */
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import { folderTopic, PLACES } from "../../src/lib/friday/brain/folder-questions";
import { selfTopic } from "../../src/lib/friday/brain/self-questions";
import { ALL_NAV_ITEMS, SETTINGS_NAV } from "../../src/lib/friday/navigation";
import {
  describeFolderHealth,
  describeRepair,
  describeUpdateChanges,
  describeWhereToPut,
  describeWhose,
  thingAsked,
  type FolderReport,
} from "../../src/lib/friday/folder-health";

const contract = createRequire(import.meta.url)("../../electron/friday-contract.cjs") as {
  classOf: (rel: string) => { path: string; kind: string; make: boolean; by?: string };
  isHers: (rel: string) => boolean;
};

describe("which question it is", () => {
  it.each([
    ["what files are missing from your folder?", "folder-health"],
    ["are there duplicates in your folder", "folder-health"],
    ["tumhare folder me kaunsi file missing hai", "folder-health"],
    ["apna folder check karo", "folder-health"],
    ["galat jagah rakhi files dikhao", "folder-health"],
    ["कौन सी फ़ाइल गायब है", "folder-health"],
    ["which files are yours and which are mine?", "whose-is"],
    ["is this plugin built in or did I install it?", "whose-is"],
    ["kaunsi files meri hain aur kaunsi tumhari", "whose-is"],
    ["skills/custom kiska hai", "whose-is"],
    ["मेरी फ़ाइलें कौन सी हैं", "whose-is"],
    ["maine kya kya install kiya hai", "what-i-added"],
    ["what have I added myself", "what-i-added"],
    ["मैंने क्या क्या जोड़ा है", "what-i-added"],
    ["what did the last update change?", "update-changes"],
    ["update ke baad kya badla", "update-changes"],
    ["kya sab files update hui", "update-changes"],
    ["अपडेट के बाद क्या बदला", "update-changes"],
    ["tidy up your folder", "folder-tidy"],
    ["folder saaf karo", "folder-tidy"],
    ["अपना फ़ोल्डर साफ़ करो", "folder-tidy"],
    ["undo the tidying", "folder-undo"],
    ["safai wapas karo", "folder-undo"],
    ["mera folder saaf karo", "folder-tidy"],
    ["mere folder ko saaf kar do", "folder-tidy"],
    ["can you tidy up your folder for me", "folder-tidy"],
    ["मेरा फ़ोल्डर साफ़ कर दो", "folder-tidy"],
    ["pichli safai wapas karo", "folder-undo"],
    ["undo the tidy up of your folder please", "folder-undo"],
    ["सफ़ाई वापस कर दो", "folder-undo"],
    ["ye file kiska hai", "whose-is"],
    ["update me kya badla", "update-changes"],
    ["repair your files", "folder-repair"],
    ["apna folder theek karo", "folder-repair"],
    ["अपनी फ़ाइलें ठीक करो", "folder-repair"],
    ["where are my chats", "where-mine"],
    ["mere models kahan hai", "where-mine"],
    ["मेरी चैट कहाँ है", "where-mine"],
    ["where do I put a skill", "where-to-put"],
    ["naya font kahan rakhu", "where-to-put"],
    // What was answered before stays where it was.
    ["tumhara folder kahan hai", "atlas"],
    ["तुम्हारा फ़ोल्डर कहाँ है", "atlas"],
    ["which version are you", "atlas"],
    ["tumhare folder me kya kya hai", "root-map"],
    ["तुम्हारे फ़ोल्डर में क्या है", "root-map"],
    ["apni problem theek karo", "fix-self"],
  ])("%s", (line, topic) => expect(selfTopic(line)).toBe(topic));

  it("everyday talk and work on his own folders is none of them", () => {
    for (const line of [
      "is there an update",
      "clean my downloads folder",
      "downloads folder saaf karo",
      "tidy up my desktop",
      "whose number is this",
      "what did i put in the fridge",
      "where are my keys",
      "where is my file",
      "find duplicate files in my documents",
      "what is missing in my diet",
      "repair my car files",
      "delete duplicates from list.csv",
      "where do I put the sofa",
      "kaunsa phone mera hai",
    ])
      expect(folderTopic(line), line).toBeNull();
  });

  it("what he forbids, asks about or says of something else moves nothing", () => {
    for (const line of [
      "अपना फ़ोल्डर साफ़ मत करो",
      "apna folder saaf mat karo",
      "don't tidy your folder",
      "don't undo the tidying",
      "how do I undo the tidying",
      "undo the cleanup of my code",
      "undo clean up the text",
      "ghar ki safai wapas karo",
      "undo my last message",
      "clean code likho",
      "band ka gaana chalao",
      "clean your file with a cloth",
      "arrange your files by date in the example",
      "fix your file handling code",
      "fix the broken file upload code",
      "fix the broken files in my project",
      "windows update me kya badla",
      "विंडोज़ अपडेट में क्या बदला",
    ])
      expect(folderTopic(line), line).toBeNull();
  });

  it("finds what is asked about", () => {
    expect(thingAsked('whose is "C:\\My FRIDAY\\config\\a b.json"')).toBe(
      "C:\\My FRIDAY\\config\\a b.json",
    );
    expect(thingAsked("skills/custom kiska hai")).toBe("skills/custom");
    expect(thingAsked("whose is the state folder")).toBe("state");
    expect(thingAsked("whose is this file")).toBe("");
  });
});

describe("the places she names", () => {
  it("are rows of the one table, a folder to put things in is his, and the page exists", () => {
    const pages = new Set([...ALL_NAV_ITEMS, SETTINGS_NAV].map((item) => item.label));
    for (const place of PLACES) {
      for (const at of [...place.at, ...(place.put ? [place.put] : [])]) {
        expect(contract.classOf(at).path, `${place.said}: ${at}`).toBe(at);
        expect(contract.isHers(at), at).toBe(false);
      }
      expect(pages.has(place.page), place.page).toBe(true);
    }
  });
});

describe("the answers", () => {
  const g = globalThis as { window?: unknown };
  const before = g.window;
  afterEach(() => {
    g.window = before;
  });
  const none = {
    checked: 1300,
    his: 0,
    missing: 0,
    changed: 0,
    misplaced: 0,
    stale: 0,
    duplicate: 0,
    stray: 0,
    unknown: 0,
  };
  const report = (more: Partial<FolderReport> = {}): FolderReport => ({
    ok: true,
    at: Date.now(),
    version: "1.3.5.8",
    how: "files",
    counts: none,
    rows: [],
    ...more,
  });
  const desktop = (answers: Record<string, unknown>) => {
    const asked: string[] = [];
    g.window = {
      friday: {
        isDesktop: true,
        selfFolder: async (op: string) => {
          asked.push(op);
          return answers[op] ?? null;
        },
      },
    };
    return asked;
  };

  it("guess nothing outside the desktop app", async () => {
    g.window = undefined;
    expect(await describeFolderHealth("is anything missing in your folder")).toMatch(/not guess/);
    expect(await describeWhose("skills/custom kiska hai")).toMatch(/andaza nahi/);
  });

  it("name both owners of a folder that holds both", async () => {
    desktop({
      whose: {
        ok: true,
        inside: true,
        path: "skills",
        both: { hers: ["skills/core/"], his: ["skills/custom/"] },
      },
    });
    const said = await describeWhose("skills/ kiska hai");
    expect(said).toMatch(/dono[\s\S]*Meri: skills\/core\/[\s\S]*Tumhari: skills\/custom\//);
  });

  it("say it in his language, and offer the next step only when there is one", async () => {
    desktop({ look: report() });
    expect(await describeFolderHealth("is anything missing in your folder")).toBe(
      "All 1300 files of my program are there, as version 1.3.5.8 brought them.\nNothing is misplaced, left over or there twice.",
    );
    expect(await describeFolderHealth("कौन सी फ़ाइल गायब है")).toMatch(/1300 फ़ाइलें मौजूद हैं/);
    desktop({
      look: report({
        ok: false,
        counts: { ...none, missing: 1 },
        rows: [
          {
            path: "kernel/main.py",
            where: "app",
            kind: "program",
            state: "missing",
            why: "",
            fix: "repair",
          },
        ],
      }),
    });
    const said = await describeFolderHealth("tumhari koi file gayab hai");
    expect(said).toMatch(/gayab \(1\): App\/resources\/kernel\/main\.py/);
    expect(said).toContain("Apni files theek karo");
    expect(said).not.toContain("folder saaf karo");
  });

  it("tell what an update brought, and that nothing of his was touched", async () => {
    desktop({
      look: report({
        update: {
          from: "1.3.5.7",
          to: "1.3.5.8",
          at: Date.now(),
          added: [{ id: "skills/core/a", name: "Alpha" }],
          updated: [],
          removed: [],
        },
      }),
    });
    const said = await describeUpdateChanges("what did the last update change");
    expect(said).toMatch(/version 1\.3\.5\.7 to 1\.3\.5\.8[\s\S]*New 1: Alpha[\s\S]*Updated 0/);
    expect(said).toContain("were not touched");
    // The CMD update of the folder is newer than the installed app: it is told first, with what is still to do.
    desktop({
      look: report({
        folderUpdate: {
          at: Date.now(),
          from: "1.3.5.7",
          to: "1.3.5.8",
          files: { added: 3, changed: 2, removed: 1 },
          added: ["new-one"],
          updated: [],
          removed: [],
          edits: 0,
          replacedEdits: [],
        },
      }),
    });
    const folder = await describeUpdateChanges("what did the last update change");
    expect(folder).toMatch(
      /1\.3\.5\.7 → 1\.3\.5\.8\): 3 files new, 2 replaced[\s\S]*New 1: new-one/,
    );
    expect(folder).toContain("once the EXE is built");
    expect(folder).not.toContain("kept no record");
  });

  it("repair nothing without a proven copy, and nothing at all when all is well", async () => {
    const asked = desktop({ look: report() });
    expect(await describeRepair("repair your files")).toContain("nothing to repair");
    expect(asked).not.toContain("repair");
  });

  it("send a new thing to its page and name his own folder", async () => {
    desktop({
      map: {
        ok: true,
        root: "D:\\मेरा FRIDAY",
        rows: [{ path: "skills/custom/", about: "skills" }],
      },
    });
    expect(await describeWhereToPut("where do I put a skill")).toContain(
      "D:\\मेरा FRIDAY\\skills\\custom",
    );
    expect(await describeWhereToPut("where do I put my documents")).toContain("page Library");
  });
});
