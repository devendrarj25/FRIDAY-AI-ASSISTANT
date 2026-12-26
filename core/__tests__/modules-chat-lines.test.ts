/**
 * What the owner says to a mini app: every example phrase of every action that only looks, in English, Hinglish and
 * Hindi, with real values in its blanks, reaches that module and that action among all shipped modules, and the values
 * arrive. A phrase that says no folder or file is answered with one question.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { argsOf, pickModules, question } from "../../src/lib/friday/brain/module-choice";
import type { ModulePackManifest } from "../../src/lib/friday/brain/module-forge";

const modules = createRequire(import.meta.url)("../../electron/modules.cjs") as {
  list: (roots: unknown) => { modules: ModulePackManifest[] };
};
const shipped = modules
  .list({ appRoot: path.resolve(__dirname, "../.."), workspaceRoot: null })
  .modules.map((item) => ({ ...item, enabled: true }));

/** One real value for each blank; a blank with fixed choices takes one of those. */
const VALUES: Record<string, string> = {
  about: "cement",
  by: "city",
  column: "city",
  cv: "cv.pdf",
  days: "30",
  due: "5 Jan",
  folder: "D:\\Shop",
  left: "old.csv",
  link: "https://example.com/job",
  minutes: "20",
  month: "November 2026",
  name: "Papers",
  number: "INV-0004",
  path: "file.csv",
  query: "petrol",
  right: "new.csv",
  site: "Sharma house",
  title: "week plan",
  value: "Pune",
  which: "passport",
  words: "solar",
};
/** The kind of file an app is about. */
const FILES: Record<string, string> = {
  "creator-studio": "talk.mp4",
  "document-desk": "scan.pdf",
  "data-workbench": "sales.csv",
  hisab: "statement.csv",
};
const own = (id: string) => id.split("/").pop()!;

describe.each(shipped.filter((item) => item.id !== "modules/repo-import"))("$title", (item) => {
  it("answers to each of its phrases with the action it belongs to", () => {
    const wrong: string[] = [];
    let lines = 0;
    // A phrase of the app itself may mean any of its looking actions.
    for (const phrase of item.phrases ?? []) {
      lines += 1;
      const line = phrase.replace(/\{(\w+)\}/g, (_all, name: string) =>
        name === "path" ? FILES[own(item.id)]! : VALUES[name]!,
      );
      const [pick] = pickModules(line, shipped);
      if (pick?.item.id !== item.id || pick.pick.action?.risk !== "safe")
        wrong.push(`${line} → ${pick?.item.id}#${pick?.pick.action?.name}`);
    }
    for (const action of item.actions ?? []) {
      const properties = (action.params?.properties ?? {}) as Record<string, { enum?: unknown[] }>;
      for (const phrase of action.phrases ?? []) {
        lines += 1;
        const blanks = [...phrase.matchAll(/\{(\w+)\}/g)].map((found) => found[1]!);
        const said = Object.fromEntries(
          blanks.map((name) => [
            name,
            String(
              properties[name]?.enum?.[0] ??
                (name === "path" ? FILES[own(item.id)] : undefined) ??
                VALUES[name],
            ),
          ]),
        );
        const line = phrase.replace(/\{(\w+)\}/g, (_all, name: string) => said[name]!);
        const [pick] = pickModules(line, shipped);
        const got = `${own(pick?.item.id ?? "-")}#${pick?.pick.action?.name}`;
        const args = pick ? argsOf(pick, []).args : {};
        const lost = blanks.filter(
          (name) => String(args[name] ?? "").toLowerCase() !== said[name]!.toLowerCase(),
        );
        if (action.risk !== "safe") {
          if (pick?.pick.action?.name === action.name) wrong.push(`${line} → started a change`);
        } else if (got !== `${own(item.id)}#${action.name}` || lost.length)
          wrong.push(`${line} → ${got} ${JSON.stringify(args)}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(lines).toBeGreaterThanOrEqual(9);
  });
});

it("a story, a refusal and a loose word start nothing", () => {
  for (const line of [
    "yesterday he asked me why D:\\Shop is so big",
    "do not give me a full report of the folder D:\\Shop",
    "mera hisab mat kholo",
    "मेरा हिसाब मत खोलो",
    "my backup singer is late today",
  ])
    expect(pickModules(line, shipped), line).toEqual([]);
});

it("a folder nobody named is asked for, never guessed", () => {
  for (const line of [
    "give me a full report of the folder",
    "folder studio se photos files dikhao",
    "find double files with the folder studio",
  ]) {
    const [pick] = pickModules(line, shipped);
    const { args, missing } = argsOf(pick!, []);
    expect(args["folder"], line).toBeUndefined();
    expect(question(pick!, missing), line).toContain("which folder");
  }
});
