/** What the owner says about his collections, in English, Hinglish and Hindi, as one command; ordinary talk stays talk. */
import { describe, expect, it } from "vitest";
import {
  parseCollectionCommand,
  placesIn,
  resolveCollection,
  targetIn,
  type CollectionCommand,
} from "../../src/lib/friday/brain/collection-commands";

const ITEMS = [
  { id: "gst", name: "GST and business papers" },
  { id: "home", name: "Home papers" },
  { id: "recipes", name: "Recipes" },
  { id: "friday-guide", name: "FRIDAY guide" },
];
const read = (line: string) =>
  parseCollectionCommand(line, ITEMS, [{ id: "travel", name: "Travel" }]);

const CASES: [string, CollectionCommand][] = [
  ["What collections do I have?", { op: "list" }],
  ["show my collections", { op: "list" }],
  ["mere collections dikhao", { op: "list" }],
  ["मेरे कलेक्शन दिखाओ", { op: "list" }],
  ["kitne collections hain", { op: "list" }],
  ["what is a collection?", { op: "help" }],
  ["collections kya hote hain", { op: "help" }],
  ["कलेक्शन क्या होता है?", { op: "help" }],
  ["how do I create a collection", { op: "help" }],
  ["show the ready-made collections", { op: "starters" }],
  ["create a collection called Site photos", { op: "create", name: "Site photos", sources: [] }],
  [
    "make a private collection named Insurance with D:\\Papers\\Insurance and https://example.com/policy",
    {
      op: "create",
      name: "Insurance",
      sources: ["D:\\Papers\\Insurance", "https://example.com/policy"],
      private: true,
    },
  ],
  ["Site photos naam ka collection banao", { op: "create", name: "Site photos", sources: [] }],
  ["साइट फोटो नाम का कलेक्शन बनाओ", { op: "create", name: "साइट फोटो", sources: [] }],
  [
    "add D:\\Bills\\oct.pdf to my home papers collection",
    { op: "add", id: "home", what: ["D:\\Bills\\oct.pdf"] },
  ],
  [
    'add "C:\\My Files\\Bills 2025" to the GST collection',
    { op: "add", id: "gst", what: ["C:\\My Files\\Bills 2025"] },
  ],
  ["D:\\Bills ko home papers collection me daalo", { op: "add", id: "home", what: ["D:\\Bills"] }],
  [
    "put https://example.com/a?b=1 in the recipes collection",
    { op: "add", id: "recipes", what: ["https://example.com/a?b=1"] },
  ],
  ["recipes collection me rajma.txt add karo", { op: "add", id: "recipes", what: ["rajma.txt"] }],
  [
    "remove rajma.txt from the recipes collection",
    { op: "drop", id: "recipes", what: ["rajma.txt"] },
  ],
  ["recipes collection se rajma.txt hatao", { op: "drop", id: "recipes", what: ["rajma.txt"] }],
  ["what is in the home papers collection?", { op: "show", id: "home" }],
  ["Home papers collection me kya hai", { op: "show", id: "home" }],
  ["होम पेपर्स कलेक्शन में क्या है?", { op: "show", id: "home" }],
  ["the recipes collection", { op: "show", id: "recipes" }],
  [
    "ask my GST collection which invoices are from last month?",
    { op: "ask", id: "gst", question: "which invoices are from last month?" },
  ],
  [
    "GST collection se batao last invoice kitne ka tha",
    { op: "ask", id: "gst", question: "last invoice kitne ka tha" },
  ],
  [
    "how much was the last bill in the home papers collection?",
    { op: "ask", id: "home", question: "how much was the last bill ?" },
  ],
  ["search the recipes collection for paneer", { op: "ask", id: "recipes", question: "paneer" }],
  [
    "what does my home papers collection say about rent",
    { op: "ask", id: "home", question: "what does say about rent" },
  ],
  ["give the GST collection to chat", { op: "give", id: "gst", to: { kind: "chat", name: "" } }],
  ["GST collection chat ko do", { op: "give", id: "gst", to: { kind: "chat", name: "" } }],
  [
    "use the recipes collection in chat",
    { op: "give", id: "recipes", to: { kind: "chat", name: "" } },
  ],
  [
    "give the GST collection to the Research agent",
    { op: "give", id: "gst", to: { kind: "agent", name: "Research" } },
  ],
  [
    "GST collection Labour app project ko de do",
    { op: "give", id: "gst", to: { kind: "project", name: "Labour app" } },
  ],
  [
    "take the GST collection back from chat",
    { op: "take", id: "gst", to: { kind: "chat", name: "" } },
  ],
  ["GST collection chat se hatao", { op: "take", id: "gst", to: { kind: "chat", name: "" } }],
  [
    "don't use the GST collection in chat",
    { op: "take", id: "gst", to: { kind: "chat", name: "" } },
  ],
  ["make the recipes collection private", { op: "mark", id: "recipes", private: true }],
  ["recipes collection ko private karo", { op: "mark", id: "recipes", private: true }],
  ["mark the home papers collection as not private", { op: "mark", id: "home", private: false }],
  ["refresh the GST collection", { op: "refresh", id: "gst" }],
  ["read the home papers collection again", { op: "refresh", id: "home" }],
  ["refresh all my collections", { op: "refresh-all" }],
  ["rename the recipes collection to Kitchen", { op: "rename", id: "recipes", name: "Kitchen" }],
  ["recipes collection ka naam Kitchen rakho", { op: "rename", id: "recipes", name: "Kitchen" }],
  ["find files for the GST collection", { op: "find", id: "gst" }],
  ["GST collection ke liye files dhundo", { op: "find", id: "gst" }],
  ["delete the recipes collection", { op: "remove", id: "recipes" }],
  ["recipes collection hatao", { op: "remove", id: "recipes" }],
  ["होम पेपर्स कलेक्शन हटाओ", { op: "remove", id: "home" }],
  ["bring the travel collection back", { op: "restore", name: "travel" }],
  ["travel collection wapas lao", { op: "restore", name: "travel" }],
  ["open the GST collection", { op: "open", id: "gst" }],
  [
    "search my collections for the washing machine warranty",
    { op: "ask-all", question: "washing machine warranty" },
  ],
  ["mere collections me rent agreement dhundo", { op: "ask-all", question: "rent agreement" }],
  ["मेरे कलेक्शन में बिजली का बिल ढूंढो", { op: "ask-all", question: "बिजली का बिल" }],
  ["Library: what collections do I have", { op: "list" }],
  ["ask my tender collection what the EMD is", { op: "unknown", name: "tender" }],
];

describe("collections in the owner's words", () => {
  it.each(CASES)("%s", (line, wanted) => {
    expect(read(line)).toEqual(wanted);
  });

  it.each([
    "tell me about garbage collection in java",
    "how is tax collection done in India",
    "I sold my stamp collection yesterday",
    "make a collection of ten short jokes",
    "write a poem about a museum collection",
    "what was the box office collection of that film",
  ])("leaves ordinary talk alone: %s", (line) => {
    expect(read(line)).toBeNull();
  });

  it("finds a collection by the words only its name has, and never guesses between two", () => {
    expect(resolveCollection("business", ITEMS)?.id).toBe("gst");
    expect(resolveCollection("papers", ITEMS)).toBeNull();
    expect(resolveCollection("the", ITEMS)).toBeNull();
  });

  it("reads places with spaces in quotes, several at once, and whom it is for", () => {
    expect(placesIn('"C:\\My Files\\a.pdf" and D:\\b.txt, https://x.in/y.').places).toEqual([
      "C:\\My Files\\a.pdf",
      "D:\\b.txt",
      "https://x.in/y",
    ]);
    expect(targetIn("to the Morning brief workflow")).toEqual({
      kind: "workflow",
      name: "Morning brief",
    });
    expect(targetIn("to my mother")).toBeNull();
  });
});
