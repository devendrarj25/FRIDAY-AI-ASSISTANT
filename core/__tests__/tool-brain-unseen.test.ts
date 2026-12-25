/**
 * The brain's side of the toolkits under pressure: paths with spaces, words somebody else said, a pasted page, two
 * tools named at once, Stop everything while a tool is being written, a catalogue that cannot be read, and the times
 * the owner says in three scripts. The sentences themselves are in core/fixtures/tool-routing/unseen.json.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { attachDeskServices } from "../../src/lib/friday/desk-bridge";
import { dueFromText, parseRecurrence } from "../../src/lib/friday/speech-parse";
import {
  forgeTool,
  listToolPacks,
  type ToolForgeHost,
  type ToolPackManifest,
} from "../../src/lib/friday/brain/tool-forge";
import {
  manageTools,
  managedFrom,
  parseToolCommand,
  type ToolManagerHost,
} from "../../src/lib/friday/brain/tool-manager";
import { orderShape, requestSteps } from "../../src/lib/friday/brain/tool-phrases";
import {
  argsFor,
  chooseActions,
  hintsFor,
  proposeAction,
  rankActions,
  resetToolIndex,
  routeTools,
  writeNumbers,
} from "../../src/lib/friday/brain/tool-router";
import { autonomy } from "../../src/lib/friday/self/autonomy";

let packs: ToolPackManifest[] = [];
const g = globalThis as unknown as { window?: unknown };
const before = g.window;

beforeAll(async () => {
  const runtime = createRequire(import.meta.url)("../../electron/tools.cjs") as {
    list: (roots: { appRoot: string; workspaceRoot: null }) => { tools: unknown[] };
  };
  const listed = runtime.list({ appRoot: path.resolve(__dirname, "../.."), workspaceRoot: null });
  g.window = { friday: { listToolPacks: async () => listed } };
  packs = await listToolPacks();
  resetToolIndex();
}, 60_000);

afterAll(() => {
  if (before === undefined) delete g.window;
  else g.window = before;
});

const order = (line: string) => {
  const found = proposeAction(line, packs);
  return found
    ? { id: `${found.entry.tool.id}#${found.entry.action!.name}`, args: found.args }
    : null;
};

describe("a file is the file the owner named", () => {
  it("keeps the spaces of a Windows path, so an order never lands on another folder", () => {
    for (const [line, file] of [
      ["delete C:\\My Files\\old.txt", "C:\\My Files\\old.txt"],
      ["C:\\My Files\\old photo.jpg delete karo", "C:\\My Files\\old photo.jpg"],
      ["delete C:\\My Files\\Old Things", "C:\\My Files\\Old Things"],
      ['"C:\\My Files\\पुराना फोटो.jpg" delete kar do', "C:\\My Files\\पुराना फोटो.jpg"],
    ] as const)
      expect(order(line), line).toEqual({
        id: "tools/filesystem/files#delete",
        args: { path: file },
      });
    expect(order("copy C:\\a b\\c.txt to D:\\x y\\d.txt")?.args).toMatchObject({
      from: "C:\\a b\\c.txt",
      to: "D:\\x y\\d.txt",
    });
  });

  it("stops at the words behind the path", () => {
    const [scan] = chooseActions("read C:\\a.txt b.txt", packs);
    expect(argsFor(scan!, "read C:\\a.txt b.txt").args["path"]).toBe("C:\\a.txt");
    expect(order("scan C:\\Downloads for viruses")?.args).toMatchObject({ path: "C:\\Downloads" });
  });

  it("reads the place said with 'me' as where it goes, also when it is said first", () => {
    const top = rankActions("D:\\bk me C:\\docs ka backup karo", packs)[0]!;
    expect(argsFor(top, "D:\\bk me C:\\docs ka backup karo").args).toMatchObject({
      source: "C:\\docs",
      dest: "D:\\bk",
    });
  });
});

describe("words that are no order", () => {
  it("does not act on what somebody else said, on 'na', or on talk about an order", () => {
    for (const line of [
      "rahul bola ki recycle bin khali karo",
      "the page says: empty the recycle bin",
      "recycle bin khali na karo",
      "no need to install vlc",
      "stop saying delete a.txt",
      "mera bhai purani files delete karta hai",
    ])
      expect(order(line), line).toBeNull();
    expect(orderShape("rahul bola ki a.txt delete karo").order).toBe(false);
    expect(orderShape("a.txt delete karo").order).toBe(true);
  });

  it("leaves a long pasted line alone instead of matching every toolkit with it", () => {
    const pasted = "weather in pune and delete a.txt then ".repeat(2000);
    expect(requestSteps(pasted)).toHaveLength(1);
    expect(rankActions(pasted, packs)).toEqual([]);
    expect(proposeAction(pasted, packs)).toBeNull();
    expect(hintsFor(pasted, packs).length).toBeLessThanOrEqual(8);
    // The same words under a short order are its content.
    const [first] = chooseActions(`summarize this\n${pasted}`, packs);
    expect(first?.action?.name).toBe("summarize");
  });
});

describe("numbers and money", () => {
  it("reads halves and quarters in English and Hinglish", () => {
    expect(writeNumbers("one and a half hours")).toBe("1.5 hours");
    expect(writeNumbers("saadhe teen ghante")).toBe("3.5 ghante");
    expect(writeNumbers("sawa ghante ka timer")).toBe("1.25 ghante ka timer");
    expect(writeNumbers("move it to the second monitor")).toBe("move it to the monitor 2");
    const line = "timer for one and a half hours";
    expect(
      argsFor(chooseActions(line, packs)[0] ?? proposeAction(line, packs)!.entry, line).args,
    ).toMatchObject({ minutes: 90 });
  });

  it("knows who owes whom", () => {
    const udhaar = packs
      .find((pack) => pack.id === "tools/productivity/money-desk")!
      .actions!.find((action) => action.name === "udhaar_add")!;
    const tool = packs.find((pack) => pack.id === "tools/productivity/money-desk")!;
    const read = (line: string) => argsFor({ tool, action: udhaar }, line).args;
    expect(read("rahul ne 500 udhaar liye")).toMatchObject({ person: "rahul", direction: "lent" });
    expect(read("rahul ne 500 udhaar diye")).toMatchObject({ direction: "borrowed" });
    expect(read("rahul se 500 udhaar liya")).toMatchObject({ direction: "borrowed" });
    expect(read("rahul borrowed 500 from me")).toMatchObject({ direction: "lent", amount: 500 });
  });
});

describe("what the words stand for", () => {
  const read = (id: string, name: string, line: string) => {
    const tool = packs.find((pack) => pack.id === id)!;
    const action = tool.actions!.find((item) => item.name === name)!;
    return argsFor({ tool, action }, line).args;
  };

  it("reads a sum in words as the calculator takes it, and no sum out of talk", () => {
    const sum = (line: string) => read("tools/math/math-units", "evaluate", line)["expression"];
    for (const [line, expression] of [
      ["what is the square root of 144", "sqrt(144)"],
      ["12 plus 5 times 3", "12 + 5 * 3"],
      ["100 divided by 8", "100 / 8"],
      ["what is 7 squared", "7 ^ 2"],
      ["what is 20% off 1500", "1500 - 20%"],
      ["1200 ka 18% gst kitna hoga", "18% of 1200"],
      ["8 ko 7 se guna karo", "8 * 7"],
      ["25 का वर्गमूल कितना है", "sqrt(25)"],
    ])
      expect(sum(line!), line).toBe(expression);
    for (const talk of ["I am available 24/7", "9/11 was a sad day", "call 98765-43210", "5-1"])
      expect(chooseActions(talk, packs)[0]?.action?.name, talk).not.toBe("evaluate");
  });

  it("reads the one condition of a filter, and asks when it is not one it knows", () => {
    const where = (line: string) => read("tools/documents/spreadsheets", "filter", line)["where"];
    expect(where("filter a.csv where city is Pune")).toEqual({
      column: "city",
      op: "eq",
      value: "Pune",
    });
    expect(where("show the rows of a.csv where amount is more than 500")).toEqual({
      column: "amount",
      op: "gt",
      value: "500",
    });
    expect(where("a.csv me jahan amount 500 se kam hai wo rows dikhao")).toEqual({
      column: "amount",
      op: "lt",
      value: "500",
    });
    expect(where('filter a.csv where city is not "Navi Mumbai"')).toMatchObject({
      op: "ne",
      value: "Navi Mumbai",
    });
    for (const line of [
      "filter a.csv where amount >= 500",
      "filter a.csv where city is Pune and amount > 5",
      "filter a.csv",
    ])
      expect(where(line), line).toBeUndefined();
  });

  it("puts a file into the folder that was said, and never makes a folder out of a vague word", () => {
    const to = (line: string) => order(line)?.args["to"];
    expect(to("copy notes.txt to the data folder")).toBe("data/notes.txt");
    expect(to("copy notes.txt to backup/old.txt")).toBe("backup/old.txt");
    expect(to("copy notes.txt to D:\\stuff")).toBe("D:\\stuff");
    for (const line of [
      "copy notes.txt to the other folder",
      "copy notes.txt to clipboard",
      "move notes.txt to trash",
    ])
      expect(to(line), line).toBeUndefined();
    for (const line of ["delete the old folder", "delete this folder", "delete the folder"])
      expect(order(line)?.args["path"], line).toBeUndefined();
  });

  it("notes money he spent, not the years or the attention", () => {
    expect(order("I spent 450 on groceries")).toMatchObject({
      id: "tools/productivity/money-desk#add_expense",
    });
    for (const talk of ["I spent 3 years in Delhi", "I spent the night awake", "I paid attention"])
      expect(order(talk), talk).toBeNull();
  });

  it("keeps the word friday inside a text and drops it where it calls her", () => {
    const counter = {
      name: "count_vowels",
      summary: "Count the vowels",
      risk: "safe",
      effectiveRisk: "safe",
      default: "on",
      enabled: true,
      keywords: ["vowels"],
      params: { type: "object", required: ["text"], properties: { text: { type: "string" } } },
    } as unknown as NonNullable<ToolPackManifest["actions"]>[number];
    const tool = { ...packs[0]!, id: "tools/custom/vowels", name: "Vowels", actions: [counter] };
    const text = (line: string) => argsFor({ tool, action: counter }, line).args["text"];
    expect(text("count the vowels in friday assistant")).toBe("friday assistant");
    expect(text("friday, count the vowels in banana")).toBe("banana");
  });

  it("reads the file first when the action wants its text", async () => {
    const calls: { id: string; input: Record<string, unknown> }[] = [];
    const desk = (g.window as { friday: Record<string, unknown> }).friday;
    desk["invokeToolPack"] = async (id: string, input: Record<string, unknown>) => {
      calls.push({ id, input });
      if (id !== "tools/filesystem/files")
        return { ok: true, value: { emails: ["a@example.com"] } };
      return input["path"] === "gone.txt"
        ? { ok: false, error: "gone.txt was not found." }
        : { ok: true, value: { ok: true, text: "write to a@example.com" } };
    };
    try {
      const runs = await routeTools("extract emails from notes.txt");
      expect(runs.map((run) => run.ok)).toEqual([true, true]);
      expect(calls).toEqual([
        {
          id: "tools/filesystem/files",
          input: { action: "read", path: "notes.txt", maxChars: 2_000_000 },
        },
        {
          id: "tools/text/text-toolkit",
          input: { action: "extract", kind: "emails", text: "write to a@example.com" },
        },
      ]);
      // A file that cannot be read ends it: nothing is made up from its name.
      calls.length = 0;
      expect((await routeTools("extract emails from gone.txt")).map((run) => run.ok)).toEqual([
        false,
      ]);
      expect(calls).toHaveLength(1);
    } finally {
      delete desk["invokeToolPack"];
    }
  });
});

describe("a tool FRIDAY wrote", () => {
  const manifest = {
    name: "GST Adder",
    summary: "Add GST to an amount",
    keywords: ["gst"],
    actions: {
      add_gst: {
        summary: "Add GST to an amount",
        risk: "safe",
        keywords: ["gst"],
        phrases: [
          "add gst to {amount}",
          "{amount} par gst lagao",
          "gst",
          "send {password} away now",
        ],
        params: {
          type: "object",
          required: ["amount"],
          properties: { amount: { type: "number" } },
        },
        example: { amount: 100 },
      },
    },
  };
  const text = `\`\`\`json\n${JSON.stringify(manifest)}\n\`\`\`\n\`\`\`js\nasync function run(i) { return { ok: true, value: i.amount * 1.18 }; }\nmodule.exports = { run };\n\`\`\``;
  const host = (seen: string[], stop?: string) => {
    const at = (name: string) => {
      seen.push(name);
      if (name === stop) autonomy.update({ halted: true });
    };
    let pack: Record<string, unknown> = {};
    const h = {
      complete: async () => (at("write code"), { ok: true, text }),
      verify: async () => (at("sandbox"), { ok: true, ms: 1 }),
      write: async (value: Record<string, unknown>) => {
        at("install");
        pack = value;
        return { ok: true, id: `tools/custom/${String(value["id"])}` };
      },
      verifyInstalled: async () => ({ ok: true }),
      submit: async (action: { apply: () => Promise<{ ok: boolean; detail: string }> }) => {
        at("ask");
        const done = await action.apply();
        return { stage: done.ok ? "completed" : "failed", error: done.detail };
      },
    } as unknown as ToolForgeHost;
    return { h, pack: () => pack };
  };

  afterEach(() => {
    autonomy.update({ halted: false });
  });

  it("keeps the sentences it is asked with, and the next turn runs it", async () => {
    const seen: string[] = [];
    const { h, pack } = host(seen);
    const run = await forgeTool({ goal: "adds gst to a price" }, { host: h });
    expect(run.stage).toBe("done");
    const actions = pack()["actions"] as Record<string, { phrases?: string[] }>;
    // One bare word and a slot the action does not have are left out.
    expect(actions["add_gst"]!.phrases).toEqual(["add gst to {amount}", "{amount} par gst lagao"]);

    const listed = (g.window as { friday: { listToolPacks: () => Promise<{ tools: unknown[] }> } })
      .friday;
    const shipped = await listed.listToolPacks();
    const row = {
      id: run.toolId,
      name: pack()["name"],
      summary: pack()["summary"],
      description: "",
      category: "custom",
      risk: "safe",
      enabled: true,
      keywords: pack()["keywords"],
      actions: Object.entries(actions).map(([name, action]) => ({
        name,
        ...action,
        enabled: true,
        effectiveRisk: "safe",
        default: "on",
      })),
    };
    const old = listed.listToolPacks;
    listed.listToolPacks = async () => ({ ...shipped, tools: [...shipped.tools, row] });
    try {
      const all = await listToolPacks();
      for (const [line, amount] of [
        ["add gst to 500", 500],
        ["750 par gst lagao", 750],
        ["what is 1200 with gst", 1200],
      ] as const) {
        const [pick] = chooseActions(line, all);
        expect(pick?.tool.id, line).toBe(run.toolId);
        expect(argsFor(pick!, line).args, line).toEqual({ amount });
      }
      for (const talk of ["gst kya hota hai", "the gst rate is high"])
        expect(chooseActions(talk, all), talk).toEqual([]);
    } finally {
      listed.listToolPacks = old;
      resetToolIndex();
    }
  });

  it("is not finished and not installed once Stop everything is on", async () => {
    for (const [stop, last] of [
      ["write code", "write code"],
      ["sandbox", "sandbox"],
      ["ask", "ask"],
    ] as const) {
      const seen: string[] = [];
      const run = await forgeTool({ goal: "adds gst to a price" }, { host: host(seen, stop).h });
      expect(run.stage, stop).toBe("failed");
      expect(run.error, stop).toMatch(/Stop everything is on/);
      expect(seen.at(-1), stop).toBe(last);
      expect(seen, stop).not.toContain("install");
      autonomy.update({ halted: false });
    }
  });
});

describe("managing tools in plain words", () => {
  it("reads the verb around the name, two names, and leaves 'everything except' alone", () => {
    expect(parseToolCommand("turn the shell tool off")).toEqual({
      kind: "disable",
      target: "shell",
    });
    expect(parseToolCommand("मौसम वाला टूल चालू करो")).toEqual({
      kind: "enable",
      target: "mausam",
    });
    expect(parseToolCommand("turn on the weather tool and the shell tool")).toEqual({
      kind: "enable",
      target: "weather and shell",
      plural: true,
    });
    for (const line of [
      "turn off everything except the weather tool",
      "turn off the weather tool, then turn on the shell tool",
    ])
      expect(parseToolCommand(line), line).toBeNull();
    expect(parseToolCommand("what went wrong with the weather tool")).toMatchObject({
      kind: "why",
      target: "weather",
    });
    for (const line of ["why did that tool fail", "ye tool kyun fail hua", "वो टूल क्यों फेल हुआ"])
      expect(parseToolCommand(line), line).toEqual({ kind: "failed" });
    expect(parseToolCommand("saare kharab tools theek karo")).toEqual({ kind: "repair-all" });
    expect(parseToolCommand("make a copy of the gst tool")).toEqual({
      kind: "duplicate",
      target: "gst",
    });
    expect(parseToolCommand("mujhe ek tool chahiye jo pdf ko chhota kare")).toMatchObject({
      kind: "create",
    });
    expect(parseToolCommand("i want a tool box for my bike")).toBeNull();
  });

  const managed = () => packs.map(managedFrom);

  it("switches every tool that was named, or none of them", async () => {
    const changed: string[] = [];
    const host = {
      list: async () => managed(),
      setEnabled: async (changes: { id: string; enabled: boolean }[]) => {
        changed.push(...changes.map((change) => change.id));
        return { ok: true, results: changes.map((change) => ({ ...change, ok: true })) };
      },
    } as unknown as ToolManagerHost;
    const both = await manageTools("turn off the weather and timers tools", host);
    expect(both?.text).toMatch(/Weather and Timers/);
    expect(changed).toEqual(
      expect.arrayContaining(["tools/knowledge/weather", "tools/time/timers"]),
    );
    changed.length = 0;
    const half = await manageTools("turn off the weather and zorblax tools", host);
    expect(half).toMatchObject({ ok: false });
    expect(half!.text).toMatch(/zorblax/);
    expect(changed).toEqual([]);
  });

  it("says that the list could not be read, never that there are no tools", async () => {
    const host = {
      list: async () => {
        throw new Error("the window is closing");
      },
    } as unknown as ToolManagerHost;
    for (const line of ["what tools do you have", "turn on the weather tool"]) {
      const answer = await manageTools(line, host);
      expect(answer, line).toMatchObject({ ok: false });
      expect(answer!.text, line).toMatch(/could not read the list of tools/);
    }
  });
});

describe("the times the owner says", () => {
  // Friday 25 December 2026, 15:30.
  const now = new Date(2026, 11, 25, 15, 30).getTime();
  const at = (day: number, hour: number, minute = 0, month = 11, year = 2026) =>
    new Date(year, month, day, hour, minute).getTime();

  it("are the same moment in English, Hinglish and Hindi", () => {
    for (const [line, due] of [
      ["somwar ko 10 baje", at(28, 10)],
      ["सोमवार को 10 बजे", at(28, 10)],
      ["कल सुबह 9 बजे", at(26, 9)],
      ["आज शाम 5 बजे", at(25, 17)],
      ["2 ghante baad", at(25, 17, 30)],
      ["2 घंटे बाद", at(25, 17, 30)],
      ["dedh ghante baad", at(25, 17)],
      ["in 3 days", at(28, 9)],
      ["3 din baad", at(28, 9)],
      ["next week", at(1, 9, 0, 0, 2027)],
      ["sadhe 5 baje", at(25, 17, 30)],
      ["साढ़े पांच बजे", at(25, 17, 30)],
      ["half past 6 pm", at(25, 18, 30)],
      ["quarter past 5", at(25, 17, 15)],
      ["quarter to 6 pm", at(25, 17, 45)],
      ["tomorrow at noon", at(26, 12)],
      ["friday 5pm", at(25, 17)],
      ["next friday 5pm", at(1, 17, 0, 0, 2027)],
      ["friday 10 am", at(1, 10, 0, 0, 2027)],
      ["2027-01-05 10:00", at(5, 10, 0, 0, 2027)],
      ["5/1/2027", at(5, 9, 0, 0, 2027)],
    ] as const)
      expect(dueFromText(line, now), line).toBe(due);
    expect(dueFromText("2027-02-30", now)).toBeNull();
  });

  it("repeat on the day that was named", () => {
    for (const line of ["har somwar 9 baje", "हर सोमवार 9 बजे"])
      expect(parseRecurrence(line), line).toEqual({
        every: "week",
        weekdays: [1],
        hour: 9,
        minute: 0,
      });
  });
});

describe("the desk", () => {
  it("answers every request it took, also after one that could not be delivered", async () => {
    const answered: string[] = [];
    let waiting = [
      { id: "a", service: "tasks", op: "list", args: [] },
      { id: "b", service: "tasks", op: "boom", args: [] },
      { id: "c", service: "tasks", op: "list", args: [] },
    ];
    let finished: () => void;
    const all = new Promise<void>((resolve) => (finished = resolve));
    const off = attachDeskServices(
      {
        takeDeskRequests: async () => {
          const requests = waiting;
          waiting = [];
          return { ok: true, requests };
        },
        answerDeskRequest: async (id, answer) => {
          answered.push(`${id} ${answer.ok}`);
          if (id === "c") finished();
          if (id === "a") throw new Error("the channel closed");
        },
      },
      async () => async (_service, op) => {
        if (op === "boom") throw new Error("broken");
        return { ok: true };
      },
    );
    await Promise.race([all, new Promise((resolve) => setTimeout(resolve, 2000))]);
    off();
    expect(answered).toEqual(["a true", "b false", "c true"]);
  });
});
