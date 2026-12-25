/**
 * The grammar of tool management (src/lib/friday/brain/tool-commands.ts): one table of English, Hinglish and Hindi
 * phrases for every command, and the lines that must never become a change: questions, refusals and ordinary talk.
 */
import { describe, expect, it } from "vitest";
import { parseToolCommand, type ToolCommand } from "../../src/lib/friday/brain/tool-commands";
import { TOOL_NAME_WORDS } from "../../src/lib/friday/brain/core-brain";

type Row = [phrases: string[], want: Partial<ToolCommand> & { kind: ToolCommand["kind"] }];

const TABLE: Row[] = [
  // state, read only
  [
    [
      "why is the weather tool off",
      "why did the weather tool fail",
      "is the weather tool on",
      "is the weather tool working?",
      "are the weather tools broken",
      "weather tool off?",
      "weather tool kyun band hai",
      "weather tool kyu nahi chal raha",
      "weather tool on hai kya",
      "kya weather tool chalu hai",
      "वेदर टूल क्यों बंद है",
      "वेदर टूल चालू है",
    ],
    { kind: "why", target: "weather" },
  ],
  [
    [
      "check the weather tool",
      "what does the weather tool need",
      "status of the weather tool",
      "weather tool check karo",
      "weather tool ko kya chahiye",
      "वेदर टूल चेक करो",
    ],
    { kind: "check", target: "weather" },
  ],
  [
    ["test the weather tool", "verify my weather tool", "weather tool test karo", "वेदर टूल टेस्ट करो"],
    { kind: "test", target: "weather" },
  ],
  [
    [
      "fix the weather tool",
      "repair weather tool",
      "weather tool theek karo",
      "weather tool ko repair kar do",
      "वेदर टूल ठीक करो",
    ],
    { kind: "repair", target: "weather" },
  ],
  [
    ["fix my tools", "repair all tools", "sab tools theek kar do", "सारे टूल ठीक करो"],
    { kind: "repair-all" },
  ],
  [
    [
      "install missing tools",
      "install what my tools need",
      "missing tools install karo",
      "tools ke liye jo chahiye install karo",
    ],
    { kind: "install-missing" },
  ],
  [
    [
      "install what the weather tool needs",
      "install missing programs for the weather tool",
      "weather tool ke liye jo chahiye wo install karo",
    ],
    { kind: "install-missing", target: "weather" },
  ],
  [
    ["pin the weather tool", "weather tool pin karo", "वेदर टूल पिन करो"],
    { kind: "pin", target: "weather" },
  ],
  [
    ["unpin the weather tool", "weather tool ko unpin kar do", "वेदर टूल अनपिन करो"],
    { kind: "unpin", target: "weather" },
  ],
  // history
  [
    [
      "show tool history",
      "recently used tools",
      "which tools did you use",
      "kaun se tools use kiye",
    ],
    { kind: "history" },
  ],
  [
    ["what tools did you use today", "aaj kaun sa tool use kiya", "आज कौन से टूल इस्तेमाल किए"],
    { kind: "history", today: true },
  ],
  [["most used tools"], { kind: "history", most: true }],
  [
    [
      "weather tool history",
      "show the history of the weather tool",
      "what did the weather tool do",
    ],
    { kind: "history", target: "weather" },
  ],
  [
    [
      "which tool failed last",
      "which tools are failing",
      "kaunsa tool fail hua",
      "कौन सा टूल फेल हुआ",
    ],
    { kind: "failed" },
  ],
  [["which tools failed today", "aaj kaun se tools fail hue"], { kind: "failed", today: true }],
  [
    ["which tools did I not use", "unused tools dikhao", "kaun se tools use nahi kiye"],
    { kind: "unused" },
  ],
  // the owner's own tools
  [
    ["edit the csv tool", "csv tool edit karo", "सीएसवी टूल बदलो"],
    { kind: "edit", target: "csv", change: "" },
  ],
  [
    ["change my csv tool to Keep the Header", "edit the csv tool so that Keep the Header"],
    { kind: "edit", target: "csv", change: "Keep the Header" },
  ],
  [
    ["csv tool me tab support add karo"],
    { kind: "edit", target: "csv", change: "tab support add karo" },
  ],
  [
    ["rename the csv tool to CSV Fixer"],
    { kind: "edit", target: "csv", change: "rename it to CSV Fixer" },
  ],
  [
    ["show the code of the csv tool", "csv tool ka code dikhao", "सीएसवी टूल का कोड दिखाओ"],
    { kind: "show-code", target: "csv" },
  ],
  [
    ["show the versions of the csv tool", "csv tool ke versions dikhao"],
    { kind: "versions", target: "csv" },
  ],
  [
    [
      "roll back the csv tool",
      "restore my csv tool to the previous version",
      "undo the last change to the csv tool",
      "csv tool rollback karo",
      "csv tool ka purana version lao",
      "सीएसवी टूल वापस करो",
    ],
    { kind: "rollback", target: "csv" },
  ],
  [
    ["restore the csv tool to version 1.0.2"],
    { kind: "rollback", target: "csv", version: "1.0.2" },
  ],
  [
    ["export the csv tool", "csv tool export karo", "सीएसवी टूल एक्सपोर्ट करो"],
    { kind: "export", target: "csv" },
  ],
  [
    ["duplicate the csv tool", "csv tool ki copy banao", "सीएसवी टूल कॉपी करो"],
    { kind: "duplicate", target: "csv" },
  ],
  [["duplicate the csv tool as My CSV"], { kind: "duplicate", target: "csv", name: "My CSV" }],
  [
    ["update the csv tool", "csv tool update karo", "सीएसवी टूल अपडेट करो"],
    { kind: "update", target: "csv" },
  ],
  [["is there an update for the csv tool"], { kind: "update", target: "csv", checkOnly: true }],
  [
    [
      "is my new tool ready",
      "is my new tool ready yet?",
      "status of my new tool",
      "mera naya tool ban gaya kya",
      "मेरा नया टूल तैयार है",
    ],
    { kind: "forge-status" },
  ],
  // the page
  [["open the tools page", "tools page kholo", "टूल्स पेज खोलो"], { kind: "open", section: "tools" }],
  [["open tools activity"], { kind: "open", section: "activity" }],
  [
    ["open the weather tool", "weather tool kholo", "वेदर टूल खोलो"],
    { kind: "open", target: "weather" },
  ],
  // lists
  [
    [
      "what tools do you have",
      "how many tools do you have",
      "sare tools dikhao",
      "tumhare paas kaunse tools hai",
      "kitne tools hain",
      "कितने टूल हैं",
      "सारे टूल दिखाओ",
    ],
    { kind: "list", filter: "" },
  ],
  [
    ["band tools dikhao", "kitne tools band hain", "कौन से टूल बंद हैं"],
    { kind: "list", filter: "off" },
  ],
  [
    [
      "which tools are broken",
      "show broken tools",
      "which tools are not working",
      "kaun se tools kharab hain",
      "kaun se tools kaam nahi kar rahe",
      "कौन सा टूल खराब है",
    ],
    { kind: "list", filter: "broken" },
  ],
  [
    [
      "which tools need setup",
      "list tools that need setup",
      "which tools are missing",
      "kaun se tools missing hain",
    ],
    { kind: "list", filter: "setup" },
  ],
  // switches as they are really said
  [
    [
      "weather tool chalu karo",
      "weather tool on kar do",
      "वेदर टूल चालू कर दो",
      "can you turn on the weather tool",
    ],
    { kind: "enable", target: "weather" },
  ],
  [
    [
      "files tool band kar do",
      "files tool ko band kardo",
      "फाइल टूल बंद कर दो",
      "turn off the files tool for now",
      "kya tum files tool band kar sakti ho",
    ],
    { kind: "disable", target: "files" },
  ],
  [["सारे टूल बंद कर दो", "sab tools band kar do"], { kind: "disable-all" }],
  [
    ["csv tool hata do", "csv tool delete karo", "सीएसवी टूल हटा दो"],
    { kind: "remove", target: "csv" },
  ],
  // creating, with the owner's own letters
  [
    [
      "create a tool that Renames Photos",
      "can you make me a tool that Renames Photos",
      "make a tool to Renames Photos",
    ],
    { kind: "create", goal: "Renames Photos" },
  ],
  [["create a tool for tracking water intake"], { kind: "create", goal: "tracking water intake" }],
  [
    ["mere liye ek tool banao jo photos rename kare"],
    { kind: "create", goal: "photos rename kare" },
  ],
  [["pdf merge karne wala tool banao"], { kind: "create", goal: "pdf merge kare" }],
  [
    ["create a tool anyway that counts words"],
    { kind: "create", goal: "counts words", force: true },
  ],
  [["make a new tool", "tool banao", "नया टूल बनाओ"], { kind: "create-ask" }],
  [
    ["install a tool from github", "import a tool", "github se tool install karo"],
    { kind: "import" },
  ],
];

describe("every tool command in English, Hinglish and Hindi", () => {
  for (const [phrases, want] of TABLE) {
    it(`${want.kind}: ${phrases[0]}`, () => {
      for (const phrase of phrases) {
        expect(parseToolCommand(phrase), phrase).toEqual(want);
        // The Brain asks the manager only for a line with the word tool in it, so every phrase must carry one.
        expect(TOOL_NAME_WORDS.test(phrase), phrase).toBe(true);
      }
    });
  }
});

const CHANGES = new Set<string>([
  "enable",
  "disable",
  "enable-all",
  "disable-all",
  "enable-category",
  "disable-category",
  "remove",
  "edit",
  "rollback",
  "update",
  "duplicate",
  "create",
  "repair",
  "repair-all",
  "install-missing",
]);

describe("a question or a refusal never changes a tool", () => {
  const names = ["weather", "clipboard", "network doctor", "मौसम"];
  it("whatever the question is", () => {
    for (const name of names)
      for (const line of [
        `why is the ${name} tool off`,
        `why was the ${name} tool turned off`,
        `is the ${name} tool off`,
        `is the ${name} tool on`,
        `was the ${name} tool removed`,
        `did you turn off the ${name} tool`,
        `did you delete the ${name} tool`,
        `should I turn off the ${name} tool`,
        `how do I turn on the ${name} tool`,
        `when did the ${name} tool go off`,
        `what happens if I remove the ${name} tool`,
        `if the ${name} tool is off, what stops working`,
        `${name} tool off?`,
        `${name} tool on?`,
        `${name} tool kyun band hai`,
        `${name} tool kyu off hai`,
        `kya ${name} tool band hai`,
        `${name} tool band hai kya`,
        `${name} tool kaise chalu karo`,
        `${name} टूल क्यों बंद है`,
        `क्या ${name} टूल चालू है`,
        `${name} टूल कैसे चालू करें`,
      ]) {
        const command = parseToolCommand(line);
        expect(CHANGES.has(command?.kind ?? ""), `${line} → ${command?.kind}`).toBe(false);
      }
  });

  it("nor does a refusal", () => {
    for (const line of [
      "don't turn off the shell tool",
      "do not remove the shell tool",
      "never turn on the shell tool",
      "shell tool band mat karo",
      "shell tool mat hatao",
      "शेल टूल बंद मत करो",
    ])
      expect(CHANGES.has(parseToolCommand(line)?.kind ?? ""), line).toBe(false);
  });

  it("'will you …' is a request, never a question about abilities; 'can you …' is both", () => {
    expect(parseToolCommand("will you remember my birthday")).toBeNull();
    expect(parseToolCommand("can you remember my birthday")).toMatchObject({ kind: "can-do" });
    expect(parseToolCommand("will you turn off the weather tool")).toEqual({
      kind: "disable",
      target: "weather",
    });
  });

  it("nor does ordinary talk about tools", () => {
    for (const line of [
      "why are tools important",
      "what is the best tool for the job",
      "which tool should I use",
      "my tools are in the garage",
      "I need to fix my garden tools",
      "the tool is broken",
      "undo the last tool change",
      "stop all tools",
      "update all tools",
    ])
      expect(CHANGES.has(parseToolCommand(line)?.kind ?? ""), line).toBe(false);
  });
});
